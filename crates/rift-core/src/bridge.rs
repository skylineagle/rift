use std::sync::{Arc, Mutex};

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{broadcast, mpsc, watch, Mutex as AsyncMutex};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::drops::DropTally;
use crate::endpoint::link::{Confirmation, Context, Inbound, Link, WriteRequest};
use crate::endpoint::{self, Endpoint};
use crate::error::{Error, Result};
use crate::event::{ConnectionState, Event, Origin};
use crate::outlet::Outlet;
use crate::peers::PeerCounter;
use crate::profile::Profile;
use crate::side::{ConnectionId, Side, Target};
use crate::side_config::SideConfig;

const EVENT_CAPACITY: usize = 1024;
const CHANNEL_CAPACITY: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectionStatus {
    pub side: Side,
    pub connection: String,
    pub state: ConnectionState,
    pub peers: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BridgeStatus {
    pub profile: String,
    pub a: Vec<ConnectionStatus>,
    pub b: Vec<ConnectionStatus>,
}

struct OpenLink {
    writes: mpsc::Sender<WriteRequest>,
    peers: PeerCounter,
    tcp_server: bool,
    drops: DropTally,
}

#[derive(Clone)]
struct ConnectionIdentity {
    side: Side,
    name: Arc<Mutex<String>>,
}

impl ConnectionIdentity {
    fn new(id: ConnectionId) -> Self {
        Self {
            side: id.side,
            name: Arc::new(Mutex::new(id.name)),
        }
    }

    fn name(&self) -> String {
        self.name.lock().unwrap().clone()
    }

    fn id(&self) -> ConnectionId {
        ConnectionId::new(self.side, self.name())
    }

    fn rename(&self, name: String) {
        *self.name.lock().unwrap() = name;
    }
}

#[derive(Clone)]
struct ConnectionHandle {
    id: ConnectionIdentity,
    open: Arc<Mutex<Option<OpenLink>>>,
    state: watch::Receiver<ConnectionState>,
}

impl ConnectionHandle {
    fn deliver(&self, request: WriteRequest) -> std::result::Result<bool, String> {
        let mut open = self.open.lock().unwrap();
        let Some(link) = open.as_mut() else {
            request.unavailable("paused".to_string());
            return Ok(false);
        };
        if !link.peers.is_connected() {
            if link.tcp_server && matches!(*self.state.borrow(), ConnectionState::Listening) {
                request.unavailable("listening but has no connected clients".to_string());
            }
            return Ok(false);
        }
        if let Some(chunks) = link.drops.take_due() {
            request.report_dropped(None, chunks);
        }
        match link.writes.try_send(request) {
            Ok(()) => Ok(true),
            Err(TrySendError::Full(request)) => {
                link.drops.add(1);
                if let Some(chunks) = link.drops.take_due() {
                    request.report_dropped(None, chunks);
                }
                Ok(false)
            }
            Err(error) => Err(error.to_string()),
        }
    }

    fn status(&self) -> ConnectionStatus {
        ConnectionStatus {
            side: self.id.side,
            connection: self.id.name(),
            state: self.state.borrow().clone(),
            peers: self
                .open
                .lock()
                .unwrap()
                .as_ref()
                .map_or(0, |link| link.peers.count()),
        }
    }

    fn close(&self) {
        self.open.lock().unwrap().take();
    }
}

struct RunningEndpoint {
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

struct ConnectionControl {
    endpoint: Mutex<Endpoint>,
    handle: ConnectionHandle,
    reads: mpsc::Sender<Inbound>,
    states: mpsc::Sender<ConnectionState>,
    running: AsyncMutex<Option<RunningEndpoint>>,
    relay_stop: CancellationToken,
    relay: Mutex<Option<JoinHandle<()>>>,
}

impl ConnectionControl {
    fn open(&self, parent: &CancellationToken) -> RunningEndpoint {
        let (writes_sender, writes) = mpsc::channel(CHANNEL_CAPACITY);
        let peers = PeerCounter::default();
        let cancel = parent.child_token();
        *self.handle.open.lock().unwrap() = Some(OpenLink {
            writes: writes_sender,
            peers: peers.clone(),
            drops: DropTally::default(),
            tcp_server: matches!(*self.endpoint.lock().unwrap(), Endpoint::TcpServer(_)),
        });
        let link = Link {
            writes,
            context: Context {
                reads: self.reads.clone(),
                states: self.states.clone(),
                peers,
                cancel: cancel.clone(),
            },
        };
        RunningEndpoint {
            cancel,
            task: tokio::spawn(endpoint::run(self.endpoint.lock().unwrap().clone(), link)),
        }
    }

    async fn enable(&self, parent: &CancellationToken) {
        let mut running = self.running.lock().await;
        if running.is_none() {
            *running = Some(self.open(parent));
        }
    }

    async fn switch(&self, enabled: bool, parent: &CancellationToken) {
        if enabled {
            self.enable(parent).await;
        } else {
            self.disable().await;
        }
    }

    async fn shut_down(&self) {
        self.handle.close();
        if let Some(endpoint) = self.running.lock().await.take() {
            endpoint.cancel.cancel();
            let _ = endpoint.task.await;
        }
        self.relay_stop.cancel();
        let relay = self.relay.lock().unwrap().take();
        if let Some(relay) = relay {
            let _ = relay.await;
        }
    }

    async fn disable(&self) {
        let mut running = self.running.lock().await;
        self.handle.close();
        if let Some(endpoint) = running.take() {
            endpoint.cancel.cancel();
            let _ = endpoint.task.await;
        }
        let _ = self.states.send(ConnectionState::Disabled).await;
    }
}

struct CreatedConnection {
    control: ConnectionControl,
    channels: RelayChannels,
}

fn create_connection(
    id: ConnectionId,
    config: SideConfig,
    parent: &CancellationToken,
    stop: &CancellationToken,
) -> CreatedConnection {
    let (reads_sender, reads) = mpsc::channel(CHANNEL_CAPACITY);
    let (states_sender, states) = mpsc::channel(CHANNEL_CAPACITY);
    let initial = if config.enabled {
        ConnectionState::Disconnected { peer: None }
    } else {
        ConnectionState::Disabled
    };
    let (state_sender, state) = watch::channel(initial);
    let control = ConnectionControl {
        endpoint: Mutex::new(config.endpoint),
        handle: ConnectionHandle {
            id: ConnectionIdentity::new(id),
            open: Arc::new(Mutex::new(None)),
            state,
        },
        reads: reads_sender,
        states: states_sender,
        running: AsyncMutex::new(None),
        relay_stop: stop.clone(),
        relay: Mutex::new(None),
    };
    if config.enabled {
        *control.running.try_lock().unwrap() = Some(control.open(parent));
    } else {
        let _ = control.states.try_send(ConnectionState::Disabled);
    }
    CreatedConnection {
        control,
        channels: RelayChannels {
            states,
            reads,
            state_sender,
            stop: stop.clone(),
        },
    }
}

pub struct Bridge {
    profile: String,
    outlet: Arc<Outlet>,
    connections: Mutex<Vec<Arc<ConnectionControl>>>,
    sinks: Arc<Mutex<Vec<ConnectionHandle>>>,
    cancel: CancellationToken,
    relay_cancel: CancellationToken,
}

impl Bridge {
    pub fn start(profile: Profile) -> Self {
        Self::start_with_outlet(profile, Outlet::detached(EVENT_CAPACITY))
    }

    pub(crate) fn start_with_outlet(profile: Profile, outlet: Outlet) -> Self {
        let bridge = Self {
            profile: profile.name.clone(),
            outlet: Arc::new(outlet),
            connections: Mutex::new(Vec::new()),
            sinks: Arc::new(Mutex::new(Vec::new())),
            cancel: CancellationToken::new(),
            relay_cancel: CancellationToken::new(),
        };
        let configs = profile.a.iter().chain(&profile.b).cloned();
        for (id, config) in profile.connection_ids().into_iter().zip(configs) {
            bridge.register(id, config);
        }
        bridge
    }

    fn register(&self, id: ConnectionId, config: SideConfig) {
        let CreatedConnection { control, channels } =
            create_connection(id, config, &self.cancel, &self.relay_cancel.child_token());
        let control = Arc::new(control);
        self.sinks.lock().unwrap().push(control.handle.clone());
        let relay = tokio::spawn(relay_connection(
            self.profile.clone(),
            control.handle.id.clone(),
            channels,
            self.sinks.clone(),
            self.outlet.clone(),
        ));
        *control.relay.lock().unwrap() = Some(relay);
        self.connections.lock().unwrap().push(control);
    }

    fn controls(&self) -> Vec<Arc<ConnectionControl>> {
        self.connections.lock().unwrap().clone()
    }

    pub fn name(&self) -> &str {
        &self.profile
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.outlet.events.subscribe()
    }

    pub fn inject(&self, target: &Target, bytes: impl Into<Bytes>) -> Result<()> {
        let bytes: Bytes = bytes.into();
        let targeted: Vec<Arc<ConnectionControl>> = self
            .controls()
            .into_iter()
            .filter(|control| target.matches(&control.handle.id.id()))
            .collect();
        if targeted.is_empty() {
            return Err(Error::ConnectionNotFound(target.to_string()));
        }
        for control in targeted {
            let id = &control.handle.id.id();
            let request = WriteRequest::new(
                bytes.clone(),
                Event::data(
                    &self.profile,
                    &ConnectionId::any_on(id.side.opposite()),
                    id,
                    Origin::Injected,
                    &bytes,
                    true,
                ),
                self.outlet.clone(),
            );
            if let Err(message) = control.handle.deliver(request) {
                self.outlet.events.publish(Event::status(
                    &self.profile,
                    id,
                    ConnectionState::Error { message },
                ));
            }
        }
        Ok(())
    }

    pub fn status(&self) -> BridgeStatus {
        let controls = self.controls();
        let side_status = |side: Side| {
            controls
                .iter()
                .filter(|control| control.handle.id.side == side)
                .map(|control| control.handle.status())
                .collect()
        };
        BridgeStatus {
            profile: self.profile.clone(),
            a: side_status(Side::A),
            b: side_status(Side::B),
        }
    }

    pub async fn set_side_enabled(&self, side: Side, enabled: bool) {
        for control in self
            .controls()
            .iter()
            .filter(|control| control.handle.id.side == side)
        {
            control.switch(enabled, &self.cancel).await;
        }
    }

    pub async fn set_connection_enabled(&self, connection: &str, enabled: bool) -> Result<()> {
        self.connection(connection)?
            .switch(enabled, &self.cancel)
            .await;
        Ok(())
    }

    pub async fn configure_connection(&self, connection: &str, config: SideConfig) -> Result<()> {
        let control = self.connection(connection)?;
        control.disable().await;
        *control.endpoint.lock().unwrap() = config.endpoint;
        if config.enabled {
            control.enable(&self.cancel).await;
        }
        Ok(())
    }

    pub fn add_connection(&self, side: Side, config: SideConfig) -> Result<()> {
        let controls = self.controls();
        let index = controls
            .iter()
            .filter(|control| control.handle.id.side == side)
            .count();
        let name = config.effective_name(side, index);
        if controls
            .iter()
            .any(|control| control.handle.id.name() == name)
        {
            return Err(Error::InvalidProfile(format!(
                "{} already has a connection named `{name}`",
                self.profile
            )));
        }
        self.register(ConnectionId::new(side, name), config);
        Ok(())
    }

    pub async fn remove_connection(&self, name: &str) -> Result<()> {
        let control = {
            let mut connections = self.connections.lock().unwrap();
            let position = connections
                .iter()
                .position(|control| control.handle.id.name() == name)
                .ok_or_else(|| Error::ConnectionNotFound(name.to_string()))?;
            connections.remove(position)
        };
        self.sinks
            .lock()
            .unwrap()
            .retain(|handle| !Arc::ptr_eq(&handle.id.name, &control.handle.id.name));
        control.shut_down().await;
        Ok(())
    }

    pub fn rename_connection(&self, old_name: &str, new_name: &str) -> Result<()> {
        if old_name == new_name {
            return Ok(());
        }
        if self.connection(new_name).is_ok() {
            return Err(Error::InvalidProfile(format!(
                "{} already has a connection named `{new_name}`",
                self.profile
            )));
        }
        let control = self.connection(old_name)?;
        control.handle.id.rename(new_name.to_string());
        self.outlet.traffic.rename_connection(old_name, new_name);
        let state = control.handle.state.borrow().clone();
        self.outlet
            .events
            .publish(Event::status(&self.profile, &control.handle.id.id(), state));
        Ok(())
    }

    pub async fn stop(&self) {
        self.cancel.cancel();
        let controls = self.controls();
        for control in &controls {
            if let Some(endpoint) = control.running.lock().await.take() {
                let _ = endpoint.task.await;
            }
        }
        self.relay_cancel.cancel();
        for control in &controls {
            let relay = control.relay.lock().unwrap().take();
            if let Some(relay) = relay {
                let _ = relay.await;
            }
        }
    }

    fn connection(&self, name: &str) -> Result<Arc<ConnectionControl>> {
        self.controls()
            .into_iter()
            .find(|control| control.handle.id.name() == name)
            .ok_or_else(|| Error::ConnectionNotFound(name.to_string()))
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.cancel.cancel();
        self.relay_cancel.cancel();
    }
}

struct RelayChannels {
    states: mpsc::Receiver<ConnectionState>,
    reads: mpsc::Receiver<Inbound>,
    state_sender: watch::Sender<ConnectionState>,
    stop: CancellationToken,
}

async fn relay_connection(
    profile: String,
    identity: ConnectionIdentity,
    mut channels: RelayChannels,
    sinks: Arc<Mutex<Vec<ConnectionHandle>>>,
    outlet: Arc<Outlet>,
) {
    loop {
        tokio::select! {
            biased;
            Some(state) = channels.states.recv() => {
                let id = identity.id();
                channels.state_sender.send_replace(state.clone());
                outlet.events.publish(Event::status(&profile, &id, state));
            }
            Some(Inbound { bytes, confirmation, retried }) = channels.reads.recv() => {
                let id = identity.id();
                if !retried {
                    outlet.traffic.record_received(&id, bytes.len());
                    outlet.events.publish(Event::data(
                        &profile,
                        &id,
                        &ConnectionId::any_on(id.side.opposite()),
                        Origin::Received,
                        &bytes,
                        true,
                    ));
                }
                let confirmation = confirmation.map(Confirmation::new);
                let targets: Vec<ConnectionHandle> = sinks
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|handle| handle.id.side != id.side)
                    .cloned()
                    .collect();
                for sink in &targets {
                    let request = WriteRequest::new(
                        bytes.clone(),
                        Event::data(&profile, &id, &sink.id.id(), Origin::Forwarded, &bytes, true),
                        outlet.clone(),
                    ).confirming(confirmation.clone());
                    if let Err(message) = sink.deliver(request) {
                        outlet.events.publish(Event::status(&profile, &sink.id.id(), ConnectionState::Error { message }));
                    }
                }
            }
            _ = channels.stop.cancelled() => break,
        }
    }
}

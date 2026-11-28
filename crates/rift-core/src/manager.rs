use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

use crate::bridge::{Bridge, BridgeStatus};
use crate::error::{Error, Result};
use crate::event::Event;
use crate::logging::{LogRecord, Logger};
use crate::outlet::{EventChannels, Outlet};
use crate::profile::Profile;
use crate::side::{ConnectionId, Side, Target};
use crate::side_config::SideConfig;
use crate::traffic::{ProfileTraffic, TrafficRegistry};

const EVENT_CAPACITY: usize = 4096;

struct RunningProfile {
    bridge: Arc<Bridge>,
    profile: Profile,
    lifetime: CancellationToken,
}

impl RunningProfile {
    fn end(self) -> Self {
        self.lifetime.cancel();
        self
    }
}

pub struct Rift {
    bridges: Mutex<HashMap<String, RunningProfile>>,
    events: EventChannels,
    traffic: TrafficRegistry,
    logger: Logger,
}

impl Default for Rift {
    fn default() -> Self {
        Self::new()
    }
}

impl Rift {
    pub fn new() -> Self {
        Self::with_logger(Logger::disabled())
    }

    pub fn with_logger(logger: Logger) -> Self {
        Self {
            bridges: Mutex::new(HashMap::new()),
            events: EventChannels::new(EVENT_CAPACITY),
            traffic: TrafficRegistry::default(),
            logger,
        }
    }

    pub fn logger(&self) -> &Logger {
        &self.logger
    }

    pub fn start(&self, profile: Profile) -> Result<()> {
        profile.validate()?;
        let mut bridges = self.bridges.lock().unwrap();
        if bridges.contains_key(&profile.name) {
            return Err(Error::AlreadyRunning(profile.name));
        }
        self.logger
            .log(profile_record("profile.started", "started", &profile));
        let outlet = Outlet {
            events: self.events.clone(),
            traffic: self.traffic.counters(&profile.name),
            logger: Some(self.logger.clone()),
        };
        let bridge = Arc::new(Bridge::start_with_outlet(profile.clone(), outlet));
        bridges.insert(
            profile.name.clone(),
            RunningProfile {
                bridge,
                profile,
                lifetime: CancellationToken::new(),
            },
        );
        Ok(())
    }

    pub async fn stop(&self, name: &str) -> Result<()> {
        let running = self
            .bridges
            .lock()
            .unwrap()
            .remove(name)
            .map(RunningProfile::end);
        match running {
            Some(running) => {
                self.stop_running(running).await;
                Ok(())
            }
            None => Err(Error::NotRunning(name.to_string())),
        }
    }

    pub async fn stop_all(&self) {
        let stopping: Vec<RunningProfile> = self
            .bridges
            .lock()
            .unwrap()
            .drain()
            .map(|(_, running)| running.end())
            .collect();
        for running in stopping {
            self.stop_running(running).await;
        }
    }

    pub async fn set_side_enabled(&self, name: &str, side: Side, enabled: bool) -> Result<()> {
        let bridge = self.update_running(name, |profile| {
            for config in profile.connections_mut(side) {
                config.enabled = enabled;
            }
            for id in profile.connection_ids().iter().filter(|id| id.side == side) {
                self.logger.log(connection_record(profile, id));
            }
            Ok(())
        })?;
        bridge.set_side_enabled(side, enabled).await;
        Ok(())
    }

    pub async fn set_connection_enabled(
        &self,
        name: &str,
        connection: &str,
        enabled: bool,
    ) -> Result<()> {
        let bridge = self.update_running(name, |profile| {
            let config = profile
                .connection_mut(connection)
                .ok_or_else(|| Error::ConnectionNotFound(connection.to_string()))?;
            config.enabled = enabled;
            self.log_connection(profile, connection);
            Ok(())
        })?;
        bridge.set_connection_enabled(connection, enabled).await
    }

    pub async fn configure_connection(
        &self,
        name: &str,
        connection: &str,
        config: SideConfig,
    ) -> Result<()> {
        let bridge = self.update_running(name, |profile| {
            let slot = profile
                .connection_mut(connection)
                .ok_or_else(|| Error::ConnectionNotFound(connection.to_string()))?;
            *slot = config.clone();
            self.log_connection(profile, connection);
            Ok(())
        })?;
        bridge.configure_connection(connection, config).await
    }

    pub fn add_connection(&self, name: &str, side: Side, config: SideConfig) -> Result<()> {
        let mut bridges = self.bridges.lock().unwrap();
        let running = bridges
            .get_mut(name)
            .ok_or_else(|| Error::NotRunning(name.to_string()))?;
        let mut grown = running.profile.clone();
        grown.add_connection(side, config.clone())?;
        running.bridge.add_connection(side, config)?;
        running.profile = grown;
        Ok(())
    }

    pub async fn remove_connection(&self, name: &str, connection: &str) -> Result<()> {
        let bridge = self.update_running(name, |profile| profile.remove_connection(connection))?;
        bridge.remove_connection(connection).await
    }

    pub fn rename_connection(&self, name: &str, old_name: &str, new_name: &str) -> Result<()> {
        let new_name = new_name.trim();
        let mut bridges = self.bridges.lock().unwrap();
        let running = bridges
            .get_mut(name)
            .ok_or_else(|| Error::NotRunning(name.to_string()))?;
        let mut renamed = running.profile.clone();
        renamed.rename_connection(old_name, new_name)?;
        running.bridge.rename_connection(old_name, new_name)?;
        running.profile = renamed;
        Ok(())
    }

    fn log_connection(&self, profile: &Profile, connection: &str) {
        if let Some(id) = profile
            .connection_ids()
            .iter()
            .find(|id| id.name == connection)
        {
            self.logger.log(connection_record(profile, id));
        }
    }

    async fn stop_running(&self, running: RunningProfile) {
        running.bridge.stop().await;
        self.logger.log(profile_record(
            "profile.stopped",
            "stopped",
            &running.profile,
        ));
    }

    fn update_running(
        &self,
        name: &str,
        update: impl FnOnce(&mut Profile) -> Result<()>,
    ) -> Result<Arc<Bridge>> {
        let mut bridges = self.bridges.lock().unwrap();
        let running = bridges
            .get_mut(name)
            .ok_or_else(|| Error::NotRunning(name.to_string()))?;
        update(&mut running.profile)?;
        Ok(running.bridge.clone())
    }

    pub fn inject(&self, name: &str, target: Target, bytes: impl Into<Bytes>) -> Result<()> {
        self.inject_unless_cancelled(name, &CancellationToken::new(), target, bytes)
    }

    pub(crate) fn inject_unless_cancelled(
        &self,
        name: &str,
        cancellation: &CancellationToken,
        target: Target,
        bytes: impl Into<Bytes>,
    ) -> Result<()> {
        let bridges = self.bridges.lock().unwrap();
        let running = bridges
            .get(name)
            .filter(|_| !cancellation.is_cancelled())
            .ok_or_else(|| Error::NotRunning(name.to_string()))?;
        running.bridge.inject(&target, bytes)
    }

    pub(crate) fn lifetime_bound_token(&self, name: &str) -> Result<CancellationToken> {
        self.bridges
            .lock()
            .unwrap()
            .get(name)
            .map(|running| running.lifetime.child_token())
            .ok_or_else(|| Error::NotRunning(name.to_string()))
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    pub fn subscribe_lifecycle(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe_lifecycle()
    }

    pub fn traffic(&self) -> BTreeMap<String, ProfileTraffic> {
        self.traffic.snapshot()
    }

    pub fn traffic_registry(&self) -> TrafficRegistry {
        self.traffic.clone()
    }

    pub(crate) fn publish(&self, event: Event) {
        self.events.publish(event);
    }

    pub fn running(&self) -> Vec<String> {
        let mut names: Vec<String> = self.bridges.lock().unwrap().keys().cloned().collect();
        names.sort();
        names
    }

    pub fn status(&self) -> Vec<BridgeStatus> {
        let mut statuses: Vec<BridgeStatus> = self
            .bridges
            .lock()
            .unwrap()
            .values()
            .map(|running| running.bridge.status())
            .collect();
        statuses.sort_by(|left, right| left.profile.cmp(&right.profile));
        statuses
    }
}

fn profile_record(event: &str, action: &str, profile: &Profile) -> LogRecord {
    LogRecord::info(event, format!("{} {action}", profile.name))
        .profile(&profile.name)
        .field("a", redacted_endpoints(&profile.a))
        .field("b", redacted_endpoints(&profile.b))
        .field("a_enabled", any_enabled(&profile.a))
        .field("b_enabled", any_enabled(&profile.b))
}

fn redacted_endpoints(connections: &[SideConfig]) -> String {
    connections
        .iter()
        .map(|config| config.endpoint.redacted())
        .collect::<Vec<_>>()
        .join(", ")
}

fn any_enabled(connections: &[SideConfig]) -> bool {
    connections.iter().any(|config| config.enabled)
}

fn connection_record(profile: &Profile, id: &ConnectionId) -> LogRecord {
    let config = profile
        .connections(id.side)
        .iter()
        .enumerate()
        .find(|(index, config)| config.effective_name(id.side, *index) == id.name)
        .map(|(_, config)| config);
    let enabled = config.is_some_and(|config| config.enabled);
    let (event, action) = if enabled {
        ("side.enabled", "enabled")
    } else {
        ("side.disabled", "disabled")
    };
    let endpoint = config.map(|config| config.endpoint.redacted());
    LogRecord::info(event, format!("{} {} {action}", profile.name, id.name))
        .profile(&profile.name)
        .side(id.side)
        .field("connection", &id.name)
        .field("endpoint", endpoint)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::event::WorkflowState;
    use crate::logging::{FileSinkConfig, LoggingConfig};

    #[tokio::test]
    async fn lifecycle_stream_excludes_data_while_counters_track_it() {
        let rift = Rift::new();
        let mut events = rift.subscribe();
        let mut lifecycle = rift.subscribe_lifecycle();
        let profile: Profile = toml::from_str(
            r#"
name = "gps"
a = { kind = "tcp-server", bind = "127.0.0.1:0", enabled = false }
b = { kind = "tcp-server", bind = "127.0.0.1:0", enabled = false }
"#,
        )
        .unwrap();
        rift.start(profile).unwrap();
        rift.inject("gps", Target::A, &b"abc"[..]).unwrap();
        rift.publish(Event::workflow("gps", "poll", WorkflowState::Started));
        rift.stop_all().await;
        let all: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        let quiet: Vec<Event> = std::iter::from_fn(|| lifecycle.try_recv().ok()).collect();
        assert!(all.iter().any(|event| matches!(event, Event::Data { .. })));
        assert!(!quiet
            .iter()
            .any(|event| matches!(event, Event::Data { .. })));
        assert!(quiet
            .iter()
            .any(|event| matches!(event, Event::Status { .. })));
        assert!(quiet
            .iter()
            .any(|event| matches!(event, Event::Workflow { .. })));
        let traffic = rift.traffic()["gps"].a;
        assert_eq!(traffic.injected_bytes, 3);
        assert_eq!(traffic.undelivered_chunks, 1);
    }

    #[tokio::test]
    async fn a_token_from_an_earlier_run_never_reaches_a_restarted_profile() {
        let rift = Rift::new();
        let profile: Profile = toml::from_str(
            r#"
name = "gps"
a = { kind = "tcp-server", bind = "127.0.0.1:0", enabled = false }
b = { kind = "tcp-server", bind = "127.0.0.1:0", enabled = false }
"#,
        )
        .unwrap();
        rift.start(profile.clone()).unwrap();
        let stale = rift.lifetime_bound_token("gps").unwrap();
        rift.stop("gps").await.unwrap();
        rift.start(profile).unwrap();
        assert!(stale.is_cancelled());
        assert!(matches!(
            rift.inject_unless_cancelled("gps", &stale, Target::A, &b"abc"[..]),
            Err(Error::NotRunning(_))
        ));
        assert_eq!(rift.traffic()["gps"].a.injected_bytes, 0);
        rift.stop_all().await;
    }

    #[tokio::test]
    async fn lifecycle_logs_never_contain_endpoint_credentials() {
        let directory = tempfile::tempdir().unwrap();
        let logger = Logger::new(LoggingConfig {
            file: FileSinkConfig {
                enabled: true,
                directory: Some(directory.path().to_path_buf()),
                ..FileSinkConfig::default()
            },
            ..LoggingConfig::default()
        });
        let rift = Rift::with_logger(logger);
        let profile = Profile {
            name: "secrets".into(),
            a: vec!["amqp://user:hunter2@127.0.0.1:1?enabled=false"
                .parse()
                .unwrap()],
            b: vec![
                "ws://user:hunter2@127.0.0.1:1/feed?token=hunter2&enabled=false"
                    .parse()
                    .unwrap(),
            ],
            workflows: Vec::new(),
        };
        rift.start(profile).unwrap();
        rift.set_side_enabled("secrets", Side::A, false)
            .await
            .unwrap();
        rift.set_side_enabled("secrets", Side::B, false)
            .await
            .unwrap();
        rift.stop_all().await;
        rift.logger().flush();
        let written = fs::read_to_string(directory.path().join("rift.log")).unwrap();
        assert!(written.contains("amqp://127.0.0.1:1"));
        assert!(written.contains("ws://127.0.0.1:1/feed"));
        assert!(!written.contains("hunter2"), "{written}");
    }

    #[tokio::test]
    async fn logs_profile_and_side_lifecycle() {
        let directory = tempfile::tempdir().unwrap();
        let logger = Logger::new(LoggingConfig {
            file: FileSinkConfig {
                enabled: true,
                directory: Some(directory.path().to_path_buf()),
                ..FileSinkConfig::default()
            },
            ..LoggingConfig::default()
        });
        let rift = Rift::with_logger(logger);
        let profile: Profile = toml::from_str(
            r#"
name = "gps"
a = { kind = "tcp-server", bind = "127.0.0.1:0" }
b = { kind = "tcp-server", bind = "127.0.0.1:0", enabled = false }
"#,
        )
        .unwrap();
        rift.start(profile.clone()).unwrap();
        assert!(rift.start(profile).is_err());
        rift.set_side_enabled("gps", Side::B, true).await.unwrap();
        rift.set_side_enabled("gps", Side::A, false).await.unwrap();
        rift.stop_all().await;
        rift.logger().flush();
        let written = fs::read_to_string(directory.path().join("rift.log")).unwrap();
        for event in ["profile.started", "side.enabled", "side.disabled"] {
            assert_eq!(written.matches(event).count(), 1, "{event}");
        }
        let stopped = written
            .lines()
            .find(|line| line.contains("profile.stopped"))
            .unwrap();
        assert!(stopped.contains("\"a_enabled\":false"));
        assert!(stopped.contains("\"b_enabled\":true"));
    }
}

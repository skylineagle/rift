use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::event::Origin;
use crate::side::{ConnectionId, Side};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct SideTraffic {
    pub received_bytes: u64,
    pub received_chunks: u64,
    pub sent_bytes: u64,
    pub sent_chunks: u64,
    pub injected_bytes: u64,
    pub undelivered_chunks: u64,
}

impl SideTraffic {
    pub fn since(self, earlier: SideTraffic) -> SideTraffic {
        SideTraffic {
            received_bytes: self.received_bytes.saturating_sub(earlier.received_bytes),
            received_chunks: self.received_chunks.saturating_sub(earlier.received_chunks),
            sent_bytes: self.sent_bytes.saturating_sub(earlier.sent_bytes),
            sent_chunks: self.sent_chunks.saturating_sub(earlier.sent_chunks),
            injected_bytes: self.injected_bytes.saturating_sub(earlier.injected_bytes),
            undelivered_chunks: self
                .undelivered_chunks
                .saturating_sub(earlier.undelivered_chunks),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ProfileTraffic {
    pub a: SideTraffic,
    pub b: SideTraffic,
    pub connections: BTreeMap<String, SideTraffic>,
}

impl ProfileTraffic {
    pub fn since(&self, earlier: &ProfileTraffic) -> ProfileTraffic {
        ProfileTraffic {
            a: self.a.since(earlier.a),
            b: self.b.since(earlier.b),
            connections: self
                .connections
                .iter()
                .map(|(name, traffic)| {
                    let before = earlier.connections.get(name).copied().unwrap_or_default();
                    (name.clone(), traffic.since(before))
                })
                .collect(),
        }
    }
}

#[derive(Default)]
pub(crate) struct SideCounters {
    received_bytes: AtomicU64,
    received_chunks: AtomicU64,
    sent_bytes: AtomicU64,
    sent_chunks: AtomicU64,
    injected_bytes: AtomicU64,
    undelivered_chunks: AtomicU64,
}

impl SideCounters {
    pub fn record_received(&self, length: usize) {
        add(&self.received_bytes, length as u64);
        add(&self.received_chunks, 1);
    }

    pub fn record_delivered(&self, origin: Origin, length: usize) {
        self.record_injected(origin, length);
        add(&self.sent_bytes, length as u64);
        add(&self.sent_chunks, 1);
    }

    pub fn record_undelivered(&self, origin: Origin, length: usize) {
        self.record_injected(origin, length);
        add(&self.undelivered_chunks, 1);
    }

    fn record_injected(&self, origin: Origin, length: usize) {
        if origin == Origin::Injected {
            add(&self.injected_bytes, length as u64);
        }
    }

    fn snapshot(&self) -> SideTraffic {
        SideTraffic {
            received_bytes: read(&self.received_bytes),
            received_chunks: read(&self.received_chunks),
            sent_bytes: read(&self.sent_bytes),
            sent_chunks: read(&self.sent_chunks),
            injected_bytes: read(&self.injected_bytes),
            undelivered_chunks: read(&self.undelivered_chunks),
        }
    }
}

fn add(counter: &AtomicU64, amount: u64) {
    counter.fetch_add(amount, Ordering::Relaxed);
}

fn read(counter: &AtomicU64) -> u64 {
    counter.load(Ordering::Relaxed)
}

#[derive(Default)]
pub(crate) struct ProfileCounters {
    a: SideCounters,
    b: SideCounters,
    connections: Mutex<HashMap<String, Arc<SideCounters>>>,
}

impl ProfileCounters {
    pub fn side(&self, side: Side) -> &SideCounters {
        match side {
            Side::A => &self.a,
            Side::B => &self.b,
        }
    }

    fn connection(&self, name: &str) -> Arc<SideCounters> {
        let mut connections = self.connections.lock().unwrap();
        connections.entry(name.to_string()).or_default().clone()
    }

    pub fn rename_connection(&self, old_name: &str, new_name: &str) {
        let mut connections = self.connections.lock().unwrap();
        if let Some(counters) = connections.remove(old_name) {
            connections.insert(new_name.to_string(), counters);
        }
    }

    pub fn record_received(&self, connection: &ConnectionId, length: usize) {
        self.side(connection.side).record_received(length);
        self.connection(&connection.name).record_received(length);
    }

    pub fn record_delivered(&self, connection: &ConnectionId, origin: Origin, length: usize) {
        self.side(connection.side).record_delivered(origin, length);
        self.connection(&connection.name)
            .record_delivered(origin, length);
    }

    pub fn record_undelivered(&self, connection: &ConnectionId, origin: Origin, length: usize) {
        self.side(connection.side)
            .record_undelivered(origin, length);
        self.connection(&connection.name)
            .record_undelivered(origin, length);
    }

    fn snapshot(&self) -> ProfileTraffic {
        ProfileTraffic {
            a: self.a.snapshot(),
            b: self.b.snapshot(),
            connections: self
                .connections
                .lock()
                .unwrap()
                .iter()
                .map(|(name, counters)| (name.clone(), counters.snapshot()))
                .collect(),
        }
    }
}

#[derive(Clone, Default)]
pub struct TrafficRegistry {
    profiles: Arc<Mutex<HashMap<String, Arc<ProfileCounters>>>>,
}

impl TrafficRegistry {
    pub(crate) fn counters(&self, profile: &str) -> Arc<ProfileCounters> {
        let mut profiles = self.profiles.lock().unwrap();
        profiles.entry(profile.to_string()).or_default().clone()
    }

    pub fn snapshot(&self) -> BTreeMap<String, ProfileTraffic> {
        self.profiles
            .lock()
            .unwrap()
            .iter()
            .map(|(profile, counters)| (profile.clone(), counters.snapshot()))
            .collect()
    }
}

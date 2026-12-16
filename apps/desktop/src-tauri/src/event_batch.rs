use std::collections::{HashMap, VecDeque};

use chrono::{DateTime, Utc};
use rift_core::{Event, Origin, Side};
use serde::Serialize;

const MAX_ROWS: usize = 500;
const MAX_PAYLOAD_BYTES: usize = 1 << 20;
const MAX_CHUNK_BYTES: usize = 4 << 20;

#[derive(PartialEq, Eq, Hash)]
struct SkipKey {
    profile: String,
    source: Side,
    source_connection: String,
    target: Side,
    target_connection: String,
    origin: Origin,
    delivered: bool,
}

#[derive(Serialize)]
struct Skipped {
    profile: String,
    timestamp: DateTime<Utc>,
    source: Side,
    source_connection: String,
    target: Side,
    target_connection: String,
    origin: Origin,
    delivered: bool,
    chunks: u64,
    length: usize,
}

#[derive(Serialize)]
struct Row {
    event: Event,
    length: usize,
}

#[derive(Serialize)]
struct Header {
    rows: Vec<Row>,
    skipped: Vec<Skipped>,
    lagged: u64,
}

#[derive(Default)]
pub struct EventBatch {
    data: VecDeque<(u64, Event)>,
    others: Vec<(u64, Event)>,
    sequence: u64,
    payload_bytes: usize,
    skipped: HashMap<SkipKey, Skipped>,
    lagged: u64,
}

impl EventBatch {
    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
            && self.others.is_empty()
            && self.skipped.is_empty()
            && self.lagged == 0
    }

    pub fn lagged(&mut self, events: u64) {
        self.lagged += events;
    }

    pub fn push(&mut self, event: Event) {
        self.sequence += 1;
        let Event::Data { bytes, .. } = &event else {
            self.others.push((self.sequence, event));
            return;
        };
        self.payload_bytes += bytes.len();
        self.data.push_back((self.sequence, event));
        while self.is_over_limit() {
            self.skip_oldest_data();
        }
    }

    fn is_over_limit(&self) -> bool {
        self.data.len() > MAX_ROWS
            || self.payload_bytes > MAX_CHUNK_BYTES
            || (self.data.len() > 1 && self.payload_bytes > MAX_PAYLOAD_BYTES)
    }

    fn skip_oldest_data(&mut self) {
        let Some((
            _,
            Event::Data {
                profile,
                timestamp,
                source,
                source_connection,
                target,
                target_connection,
                origin,
                bytes,
                delivered,
                ..
            },
        )) = self.data.pop_front()
        else {
            return;
        };
        self.payload_bytes -= bytes.len();
        let key = SkipKey {
            profile: profile.clone(),
            source,
            source_connection: source_connection.clone(),
            target,
            target_connection: target_connection.clone(),
            origin,
            delivered,
        };
        let skipped = self.skipped.entry(key).or_insert(Skipped {
            profile,
            timestamp,
            source,
            source_connection,
            target,
            target_connection,
            origin,
            delivered,
            chunks: 0,
            length: 0,
        });
        skipped.timestamp = timestamp;
        skipped.chunks += 1;
        skipped.length += bytes.len();
    }

    pub fn encode(self) -> Vec<u8> {
        let mut payload = Vec::with_capacity(self.payload_bytes);
        let mut events: Vec<(u64, Event)> = self.others;
        events.extend(self.data);
        events.sort_by_key(|(sequence, _)| *sequence);
        let rows = events
            .into_iter()
            .map(|(_, mut event)| {
                let length = match &mut event {
                    Event::Data { bytes, .. } => {
                        payload.extend_from_slice(bytes);
                        let length = bytes.len();
                        *bytes = Vec::new();
                        length
                    }
                    _ => 0,
                };
                Row { event, length }
            })
            .collect();
        let header = Header {
            rows,
            skipped: self.skipped.into_values().collect(),
            lagged: self.lagged,
        };
        let header = serde_json::to_vec(&header).unwrap_or_default();
        let mut frame = Vec::with_capacity(4 + header.len() + payload.len());
        frame.extend_from_slice(&(header.len() as u32).to_le_bytes());
        frame.extend_from_slice(&header);
        frame.extend_from_slice(&payload);
        frame
    }
}

#[cfg(test)]
mod tests {
    use rift_core::ConnectionId;

    use super::*;

    fn data(size: usize) -> Event {
        Event::data(
            "p",
            &ConnectionId::new(Side::A, "a1"),
            &ConnectionId::any_on(Side::B),
            Origin::Received,
            &vec![7; size],
            true,
        )
    }

    #[test]
    fn over_the_row_cap_the_oldest_data_is_folded_into_skipped() {
        let mut batch = EventBatch::default();
        batch.push(Event::status(
            "p",
            &ConnectionId::new(Side::A, "a1"),
            rift_core::ConnectionState::Listening,
        ));
        for _ in 0..MAX_ROWS + 3 {
            batch.push(data(10));
        }
        assert_eq!(batch.data.len(), MAX_ROWS);
        assert!(matches!(batch.others[..], [(1, Event::Status { .. })]));
        let skipped: Vec<&Skipped> = batch.skipped.values().collect();
        assert_eq!((skipped[0].chunks, skipped[0].length), (3, 30));
    }

    #[test]
    fn frame_is_header_length_then_header_then_payloads() {
        let mut batch = EventBatch::default();
        batch.push(data(3));
        batch.push(data(2));
        let frame = batch.encode();
        let header_length = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: serde_json::Value =
            serde_json::from_slice(&frame[4..4 + header_length]).unwrap();
        assert_eq!(header["rows"][0]["length"], 3);
        assert_eq!(header["rows"][1]["length"], 2);
        assert_eq!(&frame[4 + header_length..], &[7, 7, 7, 7, 7]);
    }

    #[test]
    fn overload_stays_within_the_payload_cap_and_accounts_for_every_chunk() {
        let mut batch = EventBatch::default();
        for _ in 0..100 {
            batch.push(data(64 << 10));
        }
        let skipped = batch.skipped.values().next().unwrap();
        assert!(batch.payload_bytes <= MAX_PAYLOAD_BYTES);
        assert_eq!(skipped.chunks as usize + batch.data.len(), 100);
        assert_eq!(skipped.length + batch.payload_bytes, 100 * (64 << 10));
    }

    #[test]
    fn a_single_large_chunk_is_shown_up_to_the_chunk_cap() {
        let mut batch = EventBatch::default();
        batch.push(data(MAX_CHUNK_BYTES));
        assert_eq!(batch.data.len(), 1);
        batch.push(data(MAX_CHUNK_BYTES + 1));
        assert!(batch.data.is_empty());
        assert_eq!(batch.skipped.values().next().unwrap().chunks, 2);
    }
}

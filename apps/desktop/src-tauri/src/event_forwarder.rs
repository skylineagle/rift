use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rift_core::Event;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::broadcast::{error::RecvError, Receiver};

use crate::event_batch::EventBatch;

const FLUSH_INTERVAL: Duration = Duration::from_millis(50);
const ACKNOWLEDGE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Default)]
struct InFlight(Option<Instant>);

impl InFlight {
    fn start(&mut self, now: Instant) {
        self.0 = Some(now);
    }

    fn finish(&mut self) {
        self.0 = None;
    }

    fn is_blocking(&self, now: Instant) -> bool {
        self.0
            .is_some_and(|sent| now.duration_since(sent) < ACKNOWLEDGE_TIMEOUT)
    }
}

#[derive(Default)]
struct Delivery {
    channel: Option<Channel<InvokeResponseBody>>,
    in_flight: InFlight,
}

#[derive(Clone, Default)]
pub struct EventSink(Arc<Mutex<Delivery>>);

impl EventSink {
    pub fn attach(&self, channel: Channel<InvokeResponseBody>) {
        let mut delivery = self.0.lock().unwrap();
        delivery.channel = Some(channel);
        delivery.in_flight.finish();
    }

    pub fn acknowledge(&self) {
        self.0.lock().unwrap().in_flight.finish();
    }

    fn is_ready(&self) -> bool {
        let delivery = self.0.lock().unwrap();
        delivery.channel.is_some() && !delivery.in_flight.is_blocking(Instant::now())
    }

    fn send(&self, batch: EventBatch) {
        let frame = batch.encode();
        let mut delivery = self.0.lock().unwrap();
        delivery.in_flight.start(Instant::now());
        if let Some(channel) = delivery.channel.as_ref() {
            let _ = channel.send(InvokeResponseBody::Raw(frame));
        }
    }
}

pub fn forward_events(sink: EventSink, mut events: Receiver<Event>) {
    tauri::async_runtime::spawn(async move {
        let mut flush = tokio::time::interval(FLUSH_INTERVAL);
        let mut batch = EventBatch::default();
        loop {
            tokio::select! {
                received = events.recv() => match received {
                    Ok(event) => batch.push(event),
                    Err(RecvError::Lagged(missed)) => batch.lagged(missed),
                    Err(RecvError::Closed) => break,
                },
                _ = flush.tick() => {
                    if !batch.is_empty() && sink.is_ready() {
                        sink.send(std::mem::take(&mut batch));
                    }
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_blocks_the_next_one_until_acknowledged_or_timed_out() {
        let sent = Instant::now();
        let mut in_flight = InFlight::default();
        assert!(!in_flight.is_blocking(sent));
        in_flight.start(sent);
        assert!(in_flight.is_blocking(sent));
        assert!(!in_flight.is_blocking(sent + ACKNOWLEDGE_TIMEOUT));
        in_flight.finish();
        assert!(!in_flight.is_blocking(sent));
    }
}

use std::net::{TcpListener, UdpSocket as StdUdpSocket};
use std::sync::Arc;
use std::time::Duration;

use rift_core::{
    ConnectionState, Event, Origin, PayloadFormat, Profile, Rift, Side, Target, Workflow,
    WorkflowStep, Workflows,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::broadcast::Receiver;
use tokio::time::timeout;

const WAIT: Duration = Duration::from_secs(5);

fn free_tcp_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn free_udp_port() -> u16 {
    StdUdpSocket::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

async fn wait_for(events: &mut Receiver<Event>, matches: impl Fn(&Event) -> bool) -> Event {
    timeout(WAIT, async {
        loop {
            let event = events.recv().await.unwrap();
            if matches(&event) {
                return event;
            }
        }
    })
    .await
    .expect("timed out waiting for event")
}

async fn receive(socket: &UdpSocket) -> Vec<u8> {
    let mut buffer = [0u8; 64];
    let count = timeout(WAIT, socket.recv(&mut buffer))
        .await
        .unwrap()
        .unwrap();
    buffer[..count].to_vec()
}

async fn read_exact(stream: &mut TcpStream, length: usize) -> Vec<u8> {
    let mut buffer = vec![0u8; length];
    timeout(WAIT, stream.read_exact(&mut buffer))
        .await
        .unwrap()
        .unwrap();
    buffer
}

#[tokio::test]
async fn bridges_tcp_server_and_udp_server_both_ways() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let rift = Rift::new();
    let mut events = rift.subscribe();
    rift.start(Profile {
        name: "test".into(),
        a: vec![format!("tcp-server://127.0.0.1:{tcp_port}")
            .parse()
            .unwrap()],
        b: vec![format!("udp-server://127.0.0.1:{udp_port}")
            .parse()
            .unwrap()],
        workflows: Vec::new(),
    })
    .unwrap();

    for side in [Side::A, Side::B] {
        wait_for(&mut events, |event| {
            matches!(event, Event::Status { side: s, state: ConnectionState::Listening, .. } if *s == side)
        })
        .await;
    }

    let mut tcp_client = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;

    let udp_peer = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    udp_peer.connect(("127.0.0.1", udp_port)).await.unwrap();
    udp_peer.send(b"ping").await.unwrap();
    assert_eq!(read_exact(&mut tcp_client, 4).await, b"ping");
    let forwarded = wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                origin: Origin::Forwarded,
                ..
            }
        )
    })
    .await;
    assert!(matches!(
        forwarded,
        Event::Data {
            source: Side::B,
            target: Side::A,
            delivered: true,
            ..
        }
    ));

    tcp_client.write_all(b"pong").await.unwrap();
    assert_eq!(receive(&udp_peer).await, b"pong");

    rift.inject("test", Target::Both, b"xy".to_vec()).unwrap();
    assert_eq!(read_exact(&mut tcp_client, 2).await, b"xy");
    assert_eq!(receive(&udp_peer).await, b"xy");
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                origin: Origin::Injected,
                ..
            }
        )
    })
    .await;

    assert_eq!(rift.running(), vec!["test".to_string()]);
    rift.stop("test").await.unwrap();
    assert!(rift.running().is_empty());
}

#[tokio::test]
async fn logs_received_data_when_opposite_side_has_no_peers() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let rift = Rift::new();
    let mut events = rift.subscribe();
    rift.start(Profile {
        name: "lonely".into(),
        a: vec![format!("tcp-server://127.0.0.1:{tcp_port}")
            .parse()
            .unwrap()],
        b: vec![format!("udp-server://127.0.0.1:{udp_port}")
            .parse()
            .unwrap()],
        workflows: Vec::new(),
    })
    .unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Listening,
                ..
            }
        )
    })
    .await;

    let mut tcp_client = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    tcp_client.write_all(b"lost").await.unwrap();
    let received = wait_for(&mut events, |event| matches!(event, Event::Data { .. })).await;
    assert!(matches!(
        received,
        Event::Data {
            origin: Origin::Received,
            delivered: true,
            ..
        }
    ));
    rift.stop_all().await;
}

async fn start_pair(name: &str, a: String, b: String) -> (Rift, Receiver<Event>) {
    let rift = Rift::new();
    let events = rift.subscribe();
    rift.start(Profile {
        name: name.into(),
        a: vec![a.parse().unwrap()],
        b: vec![b.parse().unwrap()],
        workflows: Vec::new(),
    })
    .unwrap();
    (rift, events)
}

async fn wait_listening(events: &mut Receiver<Event>, side: Side) {
    wait_for(events, |event| {
        matches!(event, Event::Status { side: s, state: ConnectionState::Listening, .. } if *s == side)
    })
    .await;
}

#[tokio::test]
async fn tcp_server_rejects_clients_over_max_clients() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let (rift, mut events) = start_pair(
        "capped",
        format!("tcp-server://127.0.0.1:{tcp_port}?max_clients=1"),
        format!("udp-server://127.0.0.1:{udp_port}"),
    )
    .await;
    wait_listening(&mut events, Side::A).await;

    let _first = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;

    let mut second = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Error { .. },
                ..
            }
        )
    })
    .await;
    let mut buffer = [0u8; 1];
    let read = timeout(WAIT, second.read(&mut buffer)).await.unwrap();
    assert!(matches!(read, Ok(0) | Err(_)));
    rift.stop_all().await;
}

#[tokio::test]
async fn udp_server_reply_to_last_targets_latest_peer() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let (rift, mut events) = start_pair(
        "last",
        format!("tcp-server://127.0.0.1:{tcp_port}"),
        format!("udp-server://127.0.0.1:{udp_port}?reply_to=last"),
    )
    .await;
    wait_listening(&mut events, Side::B).await;

    let first = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    first.connect(("127.0.0.1", udp_port)).await.unwrap();
    let second = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    second.connect(("127.0.0.1", udp_port)).await.unwrap();
    first.send(b"one").await.unwrap();
    second.send(b"two").await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                source: Side::B,
                ..
            }
        )
    })
    .await;
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                source: Side::B,
                ..
            }
        )
    })
    .await;

    rift.inject("last", Target::B, b"hi".to_vec()).unwrap();
    assert_eq!(receive(&second).await, b"hi");
    let mut buffer = [0u8; 8];
    let silent = timeout(Duration::from_millis(300), first.recv(&mut buffer)).await;
    assert!(silent.is_err());
    rift.stop_all().await;
}

fn side_status(rift: &Rift, side: Side) -> ConnectionState {
    let status = rift.status().remove(0);
    match side {
        Side::A => status.a[0].state.clone(),
        Side::B => status.b[0].state.clone(),
    }
}

#[tokio::test]
async fn disabled_side_is_not_opened_and_incoming_data_is_received() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let (rift, mut events) = start_pair(
        "half",
        format!("tcp-server://127.0.0.1:{tcp_port}"),
        format!("udp-server://127.0.0.1:{udp_port}?enabled=false"),
    )
    .await;
    wait_listening(&mut events, Side::A).await;
    assert_eq!(side_status(&rift, Side::B), ConnectionState::Disabled);
    assert!(StdUdpSocket::bind(("127.0.0.1", udp_port)).is_ok());

    let mut tcp_client = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    tcp_client.write_all(b"nowhere").await.unwrap();
    let received = wait_for(&mut events, |event| matches!(event, Event::Data { .. })).await;
    assert!(matches!(
        received,
        Event::Data {
            source: Side::A,
            target: Side::B,
            origin: Origin::Received,
            delivered: true,
            ..
        }
    ));
    rift.inject("half", Target::B, b"x".to_vec()).unwrap();
    let injected = wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                origin: Origin::Injected,
                ..
            }
        )
    })
    .await;
    assert!(matches!(
        injected,
        Event::Data {
            delivered: false,
            ..
        }
    ));
    rift.stop_all().await;
}

#[tokio::test]
async fn toggling_a_side_at_runtime_leaves_the_other_untouched() {
    let tcp_port = free_tcp_port();
    let udp_port = free_udp_port();
    let (rift, mut events) = start_pair(
        "toggle",
        format!("tcp-server://127.0.0.1:{tcp_port}"),
        format!("udp-server://127.0.0.1:{udp_port}"),
    )
    .await;
    wait_listening(&mut events, Side::A).await;
    wait_listening(&mut events, Side::B).await;

    rift.set_side_enabled("toggle", Side::B, false)
        .await
        .unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::B,
                state: ConnectionState::Disabled,
                ..
            }
        )
    })
    .await;
    assert_eq!(side_status(&rift, Side::A), ConnectionState::Listening);
    assert!(StdUdpSocket::bind(("127.0.0.1", udp_port)).is_ok());
    assert!(TcpStream::connect(("127.0.0.1", tcp_port)).await.is_ok());

    rift.set_side_enabled("toggle", Side::B, true)
        .await
        .unwrap();
    wait_listening(&mut events, Side::B).await;
    assert_eq!(side_status(&rift, Side::B), ConnectionState::Listening);

    let mut tcp_client = TcpStream::connect(("127.0.0.1", tcp_port)).await.unwrap();
    let udp_peer = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    udp_peer
        .send_to(b"hello", ("127.0.0.1", udp_port))
        .await
        .unwrap();
    assert_eq!(read_exact(&mut tcp_client, 5).await, b"hello");

    assert!(rift
        .set_side_enabled("missing", Side::A, false)
        .await
        .is_err());
    rift.stop_all().await;
}

#[tokio::test]
async fn each_side_can_start_alone_and_reconfigure_without_disconnecting_its_peer() {
    let a_port = free_tcp_port();
    let b_port = free_udp_port();
    let next_b_port = free_udp_port();
    let (rift, mut events) = start_pair(
        "independent",
        format!("tcp-server://127.0.0.1:{a_port}?enabled=false"),
        format!("udp-server://127.0.0.1:{b_port}?enabled=false"),
    )
    .await;
    assert!(TcpListener::bind(("127.0.0.1", a_port)).is_ok());
    assert!(StdUdpSocket::bind(("127.0.0.1", b_port)).is_ok());

    rift.set_side_enabled("independent", Side::B, true)
        .await
        .unwrap();
    wait_listening(&mut events, Side::B).await;
    assert_eq!(side_status(&rift, Side::A), ConnectionState::Disabled);
    let udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    udp.send_to(b"alone", ("127.0.0.1", b_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                source: Side::B,
                origin: Origin::Received,
                delivered: true,
                ..
            }
        )
    })
    .await;
    rift.inject("independent", Target::B, b"reply".to_vec())
        .unwrap();
    assert_eq!(receive(&udp).await, b"reply");

    rift.set_side_enabled("independent", Side::A, true)
        .await
        .unwrap();
    wait_listening(&mut events, Side::A).await;
    let mut tcp = TcpStream::connect(("127.0.0.1", a_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;
    tcp.write_all(b"both").await.unwrap();
    assert_eq!(receive(&udp).await, b"both");

    rift.configure_connection(
        "independent",
        "b1",
        format!("udp-server://127.0.0.1:{next_b_port}")
            .parse()
            .unwrap(),
    )
    .await
    .unwrap();
    wait_listening(&mut events, Side::B).await;
    assert!(StdUdpSocket::bind(("127.0.0.1", b_port)).is_ok());
    udp.send_to(b"new", ("127.0.0.1", next_b_port))
        .await
        .unwrap();
    assert_eq!(read_exact(&mut tcp, 3).await, b"new");

    rift.set_side_enabled("independent", Side::B, false)
        .await
        .unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::B,
                state: ConnectionState::Disabled,
                ..
            }
        )
    })
    .await;
    tcp.write_all(b"a-alone").await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Data {
                source: Side::A,
                origin: Origin::Received,
                delivered: true,
                ..
            }
        )
    })
    .await;
    rift.inject("independent", Target::A, b"still-open".to_vec())
        .unwrap();
    assert_eq!(read_exact(&mut tcp, 10).await, b"still-open");
    rift.set_side_enabled("independent", Side::A, false)
        .await
        .unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Disabled,
                ..
            }
        )
    })
    .await;
    assert!(TcpListener::bind(("127.0.0.1", a_port)).is_ok());
    assert!(StdUdpSocket::bind(("127.0.0.1", next_b_port)).is_ok());
    rift.stop_all().await;
}

async fn assert_receive_only(events: &mut Receiver<Event>, side: Side, bytes: &[u8]) {
    let received = wait_for(events, |event| matches!(event, Event::Data { .. })).await;
    assert!(matches!(received, Event::Data {
        source, origin: Origin::Received, delivered: true, bytes: ref payload, ..
    } if source == side && payload == bytes));
    while let Ok(Ok(event)) = timeout(Duration::from_millis(100), events.recv()).await {
        assert!(
            !matches!(
                event,
                Event::Data { .. }
                    | Event::Status {
                        state: ConnectionState::Error { .. },
                        ..
                    }
            ),
            "unexpected event: {event:?}"
        );
    }
}

#[tokio::test]
async fn receives_without_errors_when_tcp_destination_has_no_clients() {
    let a_port = free_tcp_port();
    let b_port = free_tcp_port();
    let (rift, mut events) = start_pair(
        "no-clients",
        format!("tcp-server://127.0.0.1:{a_port}"),
        format!("tcp-server://127.0.0.1:{b_port}"),
    )
    .await;
    wait_listening(&mut events, Side::A).await;
    wait_listening(&mut events, Side::B).await;
    let mut client = TcpStream::connect(("127.0.0.1", a_port)).await.unwrap();
    client.write_all(b"received").await.unwrap();
    assert_receive_only(&mut events, Side::A, b"received").await;
    rift.stop_all().await;
}

#[tokio::test]
async fn receives_without_errors_when_destination_is_disabled_or_paused() {
    for initially_enabled in [false, true] {
        let a_port = free_tcp_port();
        let b_port = free_tcp_port();
        let (rift, mut events) = start_pair(
            "disabled",
            format!("tcp-server://127.0.0.1:{a_port}"),
            format!("tcp-server://127.0.0.1:{b_port}?enabled={initially_enabled}"),
        )
        .await;
        wait_listening(&mut events, Side::A).await;
        if initially_enabled {
            wait_listening(&mut events, Side::B).await;
            rift.set_side_enabled("disabled", Side::B, false)
                .await
                .unwrap();
        }
        let mut client = TcpStream::connect(("127.0.0.1", a_port)).await.unwrap();
        client.write_all(b"received").await.unwrap();
        assert_receive_only(&mut events, Side::A, b"received").await;
        rift.stop_all().await;
    }
}

#[tokio::test]
async fn successful_writes_log_one_receive_and_one_forward_in_each_direction() {
    let a_port = free_tcp_port();
    let b_port = free_tcp_port();
    let (rift, mut events) = start_pair(
        "both",
        format!("tcp-server://127.0.0.1:{a_port}"),
        format!("tcp-server://127.0.0.1:{b_port}"),
    )
    .await;
    wait_listening(&mut events, Side::A).await;
    wait_listening(&mut events, Side::B).await;
    let mut a = TcpStream::connect(("127.0.0.1", a_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;
    let mut b = TcpStream::connect(("127.0.0.1", b_port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::B,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;
    for side in [Side::A, Side::B] {
        let (source, destination) = if side == Side::A {
            (&mut a, &mut b)
        } else {
            (&mut b, &mut a)
        };
        source.write_all(b"ping").await.unwrap();
        assert_eq!(read_exact(destination, 4).await, b"ping");
        for origin in [Origin::Received, Origin::Forwarded] {
            let event = wait_for(&mut events, |event| matches!(event, Event::Data { .. })).await;
            assert!(
                matches!(event, Event::Data { source, target, origin: actual, delivered: true, ref bytes, .. }
                if source == side && target == side.opposite() && actual == origin && bytes == b"ping")
            );
        }
    }
    assert!(events.try_recv().is_err());
    rift.stop_all().await;
}

#[tokio::test]
async fn genuine_udp_write_failure_reports_error_without_successful_delivery() {
    let a_port = free_tcp_port();
    let peer = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let (rift, mut events) = start_pair(
        "failure",
        format!("tcp-server://127.0.0.1:{a_port}?enabled=false"),
        format!("udp://{}", peer.local_addr().unwrap()),
    )
    .await;
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::B,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;
    rift.inject("failure", Target::B, vec![0; 65536]).unwrap();
    let mut error = false;
    let mut failed = false;
    timeout(WAIT, async {
        while !error || !failed {
            match events.recv().await.unwrap() {
                Event::Status {
                    side: Side::B,
                    state: ConnectionState::Error { .. },
                    ..
                } => error = true,
                Event::Data {
                    origin: Origin::Injected,
                    delivered,
                    ..
                } => {
                    assert!(!delivered);
                    failed = true;
                }
                event => panic!("unexpected event: {event:?}"),
            }
        }
    })
    .await
    .unwrap();
    rift.stop_all().await;
}

#[tokio::test]
async fn injecting_into_tcp_listener_requires_a_client_and_never_loops_back() {
    let port = free_tcp_port();
    let (rift, mut events) = start_pair(
        "injection",
        format!("tcp-server://127.0.0.1:{port}"),
        format!("tcp-server://127.0.0.1:{}?enabled=false", free_tcp_port()),
    )
    .await;
    wait_listening(&mut events, Side::A).await;
    while events.try_recv().is_ok() {}
    rift.inject("injection", Target::A, b"zero".to_vec())
        .unwrap();
    let event = timeout(WAIT, events.recv()).await.unwrap().unwrap();
    assert!(matches!(event, Event::Data {
        source: Side::B, target: Side::A, origin: Origin::Injected,
        delivered: false, undelivered_reason: Some(ref reason), ref bytes, ..
    } if reason == "listening but has no connected clients" && bytes == b"zero"));
    assert!(events.try_recv().is_err());
    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    wait_for(&mut events, |event| {
        matches!(
            event,
            Event::Status {
                side: Side::A,
                state: ConnectionState::Connected { .. },
                ..
            }
        )
    })
    .await;
    rift.inject("injection", Target::A, b"one".to_vec())
        .unwrap();
    assert_eq!(read_exact(&mut client, 3).await, b"one");
    let event = timeout(WAIT, events.recv()).await.unwrap().unwrap();
    assert!(matches!(event, Event::Data {
        source: Side::B, target: Side::A, origin: Origin::Injected,
        delivered: true, undelivered_reason: None, ref bytes, ..
    } if bytes == b"one"));
    assert!(events.try_recv().is_err());
    drop(client);
    wait_listening(&mut events, Side::A).await;
    rift.inject("injection", Target::A, b"gone".to_vec())
        .unwrap();
    assert!(matches!(
        timeout(WAIT, events.recv()).await.unwrap().unwrap(),
        Event::Data {
            delivered: false,
            undelivered_reason: Some(_),
            ..
        }
    ));
    rift.stop_all().await;
}

#[tokio::test]
async fn injecting_into_paused_or_disabled_sides_explains_unavailability_without_errors() {
    for initially_enabled in [false, true] {
        let (rift, mut events) = start_pair(
            "paused-injection",
            format!(
                "tcp-server://127.0.0.1:{}?enabled={initially_enabled}",
                free_tcp_port()
            ),
            format!(
                "tcp-server://127.0.0.1:{}?enabled={initially_enabled}",
                free_tcp_port()
            ),
        )
        .await;
        let mut ready = [false; 2];
        timeout(WAIT, async {
            while !ready.iter().all(|ready| *ready) {
                match events.recv().await.unwrap() {
                    Event::Status { side, state, .. }
                        if state
                            == if initially_enabled {
                                ConnectionState::Listening
                            } else {
                                ConnectionState::Disabled
                            } =>
                    {
                        ready[if side == Side::A { 0 } else { 1 }] = true;
                    }
                    event => panic!("unexpected event: {event:?}"),
                }
            }
        })
        .await
        .unwrap();
        for side in [Side::A, Side::B] {
            if initially_enabled {
                rift.set_side_enabled("paused-injection", side, false)
                    .await
                    .unwrap();
                loop {
                    match timeout(WAIT, events.recv()).await.unwrap().unwrap() {
                        Event::Status {
                            side: actual,
                            state: ConnectionState::Disabled,
                            ..
                        } if actual == side => break,
                        Event::Status {
                            state: ConnectionState::Disconnected { .. },
                            ..
                        } => {}
                        event => panic!("unexpected event: {event:?}"),
                    }
                }
            }
            rift.inject(
                "paused-injection",
                if side == Side::A {
                    Target::A
                } else {
                    Target::B
                },
                b"paused".to_vec(),
            )
            .unwrap();
            let event = timeout(WAIT, events.recv()).await.unwrap().unwrap();
            assert!(matches!(event, Event::Data {
                source, target, origin: Origin::Injected, delivered: false,
                undelivered_reason: Some(ref reason), ref bytes, ..
            } if source == side.opposite() && target == side && reason == "paused" && bytes == b"paused"));
        }
        assert!(events.try_recv().is_err());
        rift.stop_all().await;
    }
}

#[tokio::test]
async fn autostarted_workflow_waits_for_its_target_side_to_connect() {
    let port = free_tcp_port();
    let profile = Profile {
        name: "autostart".into(),
        a: vec![format!("tcp-server://127.0.0.1:{port}").parse().unwrap()],
        b: vec![
            format!("tcp-server://127.0.0.1:{}?enabled=false", free_tcp_port())
                .parse()
                .unwrap(),
        ],
        workflows: vec![Workflow {
            name: "hello".into(),
            autostart: true,
            repeat: Some(1),
            steps: vec![WorkflowStep::Send {
                target: Target::A,
                format: PayloadFormat::Text,
                payload: "hello".into(),
            }],
        }],
    };
    let rift = Arc::new(Rift::new());
    let mut events = rift.subscribe();
    let workflows = Workflows::new(rift.clone());
    rift.start(profile.clone()).unwrap();
    assert!(workflows.start_autostart(&profile).is_empty());
    wait_listening(&mut events, Side::A).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(workflows.running().len(), 1);
    let mut client = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    assert_eq!(read_exact(&mut client, 5).await, b"hello");
    rift.stop_all().await;
}

fn named_server(name: &str, port: u16) -> rift_core::SideConfig {
    let mut config: rift_core::SideConfig =
        format!("tcp-server://127.0.0.1:{port}").parse().unwrap();
    config.name = Some(name.into());
    config
}

async fn wait_connected(events: &mut Receiver<Event>, connection: &str) {
    wait_for(events, |event| {
        matches!(event, Event::Status { connection: name, state: ConnectionState::Connected { .. }, .. } if name == connection)
    })
    .await;
}

async fn assert_silent(stream: &mut TcpStream) {
    let mut buffer = [0u8; 8];
    assert!(
        timeout(Duration::from_millis(300), stream.read(&mut buffer))
            .await
            .is_err(),
        "connection received data it must not receive"
    );
}

async fn start_fan(a_names: [&str; 2], b_names: [&str; 2]) -> (Rift, Receiver<Event>, Vec<u16>) {
    let ports: Vec<u16> = (0..4).map(|_| free_tcp_port()).collect();
    let rift = Rift::new();
    let mut events = rift.subscribe();
    rift.start(Profile {
        name: "fan".into(),
        a: vec![
            named_server(a_names[0], ports[0]),
            named_server(a_names[1], ports[1]),
        ],
        b: vec![
            named_server(b_names[0], ports[2]),
            named_server(b_names[1], ports[3]),
        ],
        workflows: Vec::new(),
    })
    .unwrap();
    for _ in 0..4 {
        wait_for(&mut events, |event| {
            matches!(
                event,
                Event::Status {
                    state: ConnectionState::Listening,
                    ..
                }
            )
        })
        .await;
    }
    (rift, events, ports)
}

#[tokio::test]
async fn frames_fan_out_across_sides_and_never_between_connections_of_one_side() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut clients = Vec::new();
    for (port, name) in ports.iter().zip(["a1", "a2", "b1", "b2"]) {
        clients.push(TcpStream::connect(("127.0.0.1", *port)).await.unwrap());
        wait_connected(&mut events, name).await;
    }
    let [a1, a2, b1, b2] = &mut clients[..] else {
        unreachable!()
    };

    a1.write_all(b"from-a1").await.unwrap();
    assert_eq!(read_exact(b1, 7).await, b"from-a1");
    assert_eq!(read_exact(b2, 7).await, b"from-a1");
    assert_silent(a2).await;
    assert_silent(a1).await;

    b2.write_all(b"from-b2").await.unwrap();
    assert_eq!(read_exact(a1, 7).await, b"from-b2");
    assert_eq!(read_exact(a2, 7).await, b"from-b2");
    assert_silent(b1).await;
    assert_silent(b2).await;

    let forwarded: Vec<(String, String)> = std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::Data {
                origin: Origin::Forwarded,
                source_connection,
                target_connection,
                ..
            } => Some((source_connection, target_connection)),
            _ => None,
        })
        .collect();
    for pair in [("a1", "b1"), ("a1", "b2"), ("b2", "a1"), ("b2", "a2")] {
        assert!(forwarded.contains(&(pair.0.to_string(), pair.1.to_string())));
    }
    assert!(forwarded
        .iter()
        .all(|(source, target)| source.starts_with('a') != target.starts_with('a')));

    let traffic = &rift.traffic()["fan"];
    assert_eq!(traffic.connections["a1"].received_bytes, 7);
    assert_eq!(traffic.connections["b1"].sent_bytes, 7);
    assert_eq!(traffic.connections["a2"].received_bytes, 0);
    assert_eq!(traffic.b.sent_bytes, 14);
    rift.stop_all().await;
}

#[tokio::test]
async fn a_sink_without_clients_never_blocks_its_siblings() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut a1 = TcpStream::connect(("127.0.0.1", ports[0])).await.unwrap();
    wait_connected(&mut events, "a1").await;
    let mut b2 = TcpStream::connect(("127.0.0.1", ports[3])).await.unwrap();
    wait_connected(&mut events, "b2").await;
    for _ in 0..3 {
        a1.write_all(b"data").await.unwrap();
        assert_eq!(read_exact(&mut b2, 4).await, b"data");
    }
    rift.stop_all().await;
}

#[tokio::test]
async fn injecting_into_a_named_connection_writes_only_to_it() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut clients = Vec::new();
    for (port, name) in ports.iter().zip(["a1", "a2", "b1", "b2"]) {
        clients.push(TcpStream::connect(("127.0.0.1", *port)).await.unwrap());
        wait_connected(&mut events, name).await;
    }
    rift.inject("fan", Target::Connection("a2".into()), b"only".to_vec())
        .unwrap();
    assert_eq!(read_exact(&mut clients[1], 4).await, b"only");
    assert_silent(&mut clients[0]).await;
    assert_silent(&mut clients[2]).await;
    assert!(rift
        .inject("fan", Target::Connection("missing".into()), b"x".to_vec())
        .is_err());
    rift.stop_all().await;
}

#[tokio::test]
async fn renaming_a_running_connection_keeps_traffic_flowing_under_the_new_name() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut clients = Vec::new();
    for (port, name) in ports.iter().zip(["a1", "a2", "b1", "b2"]) {
        clients.push(TcpStream::connect(("127.0.0.1", *port)).await.unwrap());
        wait_connected(&mut events, name).await;
    }
    clients[0].write_all(b"before").await.unwrap();
    assert_eq!(read_exact(&mut clients[2], 6).await, b"before");
    assert_eq!(read_exact(&mut clients[3], 6).await, b"before");

    rift.rename_connection("fan", "a1", "modem").unwrap();
    wait_for(&mut events, |event| {
        matches!(event, Event::Status { connection, state: ConnectionState::Connected { .. }, .. } if connection == "modem")
    })
    .await;
    assert!(rift.rename_connection("fan", "modem", "b1").is_err());
    assert!(rift.rename_connection("fan", "modem", "both").is_err());
    assert!(rift.rename_connection("fan", "missing", "other").is_err());

    clients[0].write_all(b"after").await.unwrap();
    assert_eq!(read_exact(&mut clients[2], 5).await, b"after");
    assert_eq!(read_exact(&mut clients[3], 5).await, b"after");
    clients[2].write_all(b"back").await.unwrap();
    assert_eq!(read_exact(&mut clients[0], 4).await, b"back");

    rift.inject("fan", Target::Connection("modem".into()), b"hi".to_vec())
        .unwrap();
    assert_eq!(read_exact(&mut clients[0], 2).await, b"hi");
    assert!(rift
        .inject("fan", Target::Connection("a1".into()), b"x".to_vec())
        .is_err());

    let forwarded_from: Vec<String> = std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::Data {
                origin: Origin::Forwarded,
                source_connection,
                ..
            } => Some(source_connection),
            _ => None,
        })
        .collect();
    assert!(forwarded_from.contains(&"modem".to_string()));
    let status = rift.status();
    let names: Vec<&str> = status[0]
        .a
        .iter()
        .map(|connection| connection.connection.as_str())
        .collect();
    assert_eq!(names, ["modem", "a2"]);
    let traffic = &rift.traffic()["fan"];
    assert!(!traffic.connections.contains_key("a1"));
    assert_eq!(traffic.connections["modem"].received_bytes, 11);
    rift.stop_all().await;
}

async fn connect_named(events: &mut Receiver<Event>, port: u16, name: &str) -> TcpStream {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    wait_connected(events, name).await;
    stream
}

#[tokio::test]
async fn a_connection_added_to_a_running_bridge_joins_the_fan_out_both_ways() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut a1 = connect_named(&mut events, ports[0], "a1").await;
    let mut b1 = connect_named(&mut events, ports[2], "b1").await;

    let late_port = free_tcp_port();
    rift.add_connection("fan", Side::A, named_server("a3", late_port))
        .unwrap();
    assert!(rift
        .add_connection("fan", Side::A, named_server("a3", free_tcp_port()))
        .is_err());
    wait_for(&mut events, |event| {
        matches!(event, Event::Status { connection, state: ConnectionState::Listening, .. } if connection == "a3")
    })
    .await;
    let mut a3 = connect_named(&mut events, late_port, "a3").await;

    b1.write_all(b"to-a").await.unwrap();
    assert_eq!(read_exact(&mut a3, 4).await, b"to-a");
    assert_eq!(read_exact(&mut a1, 4).await, b"to-a");
    a3.write_all(b"to-b").await.unwrap();
    assert_eq!(read_exact(&mut b1, 4).await, b"to-b");
    assert_silent(&mut a1).await;

    let mut disabled = named_server("a4", free_tcp_port());
    disabled.enabled = false;
    rift.add_connection("fan", Side::A, disabled).unwrap();
    rift.set_connection_enabled("fan", "a4", true)
        .await
        .unwrap();
    rift.rename_connection("fan", "a3", "late").unwrap();
    a3.write_all(b"named").await.unwrap();
    assert_eq!(read_exact(&mut b1, 5).await, b"named");
    assert_eq!(
        rift.traffic()["fan"].connections["late"].received_bytes,
        4 + 5
    );
    rift.stop_all().await;
}

#[tokio::test]
async fn removing_a_running_connection_leaves_its_siblings_flowing() {
    let (rift, mut events, ports) = start_fan(["a1", "a2"], ["b1", "b2"]).await;
    let mut a1 = connect_named(&mut events, ports[0], "a1").await;
    let mut a2 = connect_named(&mut events, ports[1], "a2").await;
    let mut b1 = connect_named(&mut events, ports[2], "b1").await;
    let _b2 = connect_named(&mut events, ports[3], "b2").await;

    rift.remove_connection("fan", "b2").await.unwrap();
    assert!(rift.remove_connection("fan", "b2").await.is_err());
    assert!(rift
        .inject("fan", Target::Connection("b2".into()), b"x".to_vec())
        .is_err());

    a1.write_all(b"one").await.unwrap();
    assert_eq!(read_exact(&mut b1, 3).await, b"one");
    b1.write_all(b"two").await.unwrap();
    assert_eq!(read_exact(&mut a1, 3).await, b"two");
    assert_eq!(read_exact(&mut a2, 3).await, b"two");
    let status = rift.status();
    assert_eq!(status[0].b.len(), 1);
    rift.stop_all().await;
}

//! An RPC's `eth_subscribe("newHeads")` over its `ws` url.

use std::sync::{Arc, OnceLock};

use futures_util::{future::BoxFuture, SinkExt, StreamExt};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_tungstenite::{tungstenite::Message, Connector};

use super::stream::{DownReason, Ending, Transport, TransportEvent};

/// newHeads carries no keep-alive, so this has to tolerate slow chains rather
/// than the seconds an SSE ping allows.
const STALE_TIMEOUT_MILLIS: u64 = 60_000;

/// The id of the one request this stream ever sends, which is what tells a
/// response meant for it apart from one about anything else on the socket.
const SUBSCRIBE_REQUEST_ID: &str = "1";
const SUBSCRIBE_REQUEST: &str =
    r#"{"jsonrpc":"2.0","id":1,"method":"eth_subscribe","params":["newHeads"]}"#;

pub(crate) struct RpcWs {
    url: String,
}

impl RpcWs {
    pub(crate) fn new(url: String) -> RpcWs {
        RpcWs { url }
    }
}

/// Mozilla's roots and the operating system's, on ring, as the Postgres
/// client trusts.
fn tls_connector() -> Connector {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    let config = CONFIG.get_or_init(|| {
        let mut roots = rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::ring::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .expect("ring supports the default protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
        Arc::new(config)
    });
    Connector::Rustls(config.clone())
}

#[derive(Debug, PartialEq, Eq)]
enum Frame {
    NewHead(u64),
    /// A response to some request, with the id it answers when it names one.
    Response {
        id: Option<String>,
        is_error: bool,
    },
}

/// A JSON-RPC id is any scalar, and gateways do echo an int id back as a
/// string, so both spellings read as the one text. `None` for an explicit null,
/// which is how JSON-RPC answers a request whose id it could not read.
fn response_id(value: Option<&Value>) -> Result<Option<String>, ()> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => Ok(Some(id.clone())),
        Some(Value::Number(id)) if id.is_i64() => Ok(Some(id.to_string())),
        Some(_) => Err(()),
    }
}

fn block_number(text: &str) -> Option<u64> {
    match text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        Some(hex) => u64::from_str_radix(hex, 16).ok(),
        None => text.parse().ok(),
    }
}

fn read_frame(text: &str) -> Option<Frame> {
    let message: Value = serde_json::from_str(text).ok()?;
    if message.get("method").and_then(Value::as_str) == Some("eth_subscription") {
        return message
            .pointer("/params/result/number")
            .and_then(Value::as_str)
            .and_then(block_number)
            .map(Frame::NewHead);
    }
    let id = response_id(message.get("id")).ok()?;
    if message.get("result").is_some_and(Value::is_string) {
        return Some(Frame::Response {
            id,
            is_error: false,
        });
    }
    // The error member as JSON-RPC defines it: an object with an int code.
    message
        .pointer("/error/code")
        .is_some_and(Value::is_i64)
        .then_some(Frame::Response { id, is_error: true })
}

/// The subscribe is the only request this socket sends, so an error naming its
/// id is that subscription being refused. So is one naming no id at all, but
/// only until the node has confirmed the subscription: after that a null id
/// belongs to whatever else the provider wants to say, throttling most of all,
/// and tearing a delivering subscription down over it would reconnect against
/// an endpoint already asking for less.
fn refuses_subscribe(id: Option<&str>, subscribed: bool) -> bool {
    match id {
        None => !subscribed,
        Some(id) => id == SUBSCRIBE_REQUEST_ID,
    }
}

impl Transport for RpcWs {
    fn stale_timeout_millis(&self) -> u64 {
        STALE_TIMEOUT_MILLIS
    }

    fn connect(&self, events: mpsc::UnboundedSender<TransportEvent>) -> BoxFuture<'static, Ending> {
        let url = self.url.clone();
        Box::pin(async move {
            if let Err(error) = url::Url::parse(&url) {
                return (DownReason::ConnectFailed, Some(format!("{error}")));
            }
            let socket = tokio::select! {
                socket = tokio_tungstenite::connect_async_tls_with_config(
                    url.as_str(),
                    None,
                    false,
                    Some(tls_connector()),
                ) => socket,
                () = events.closed() => return (DownReason::Closed, None),
            };
            let (mut socket, _) = match socket {
                Ok(socket) => socket,
                Err(error) => return (DownReason::TransportError, Some(format!("{error}"))),
            };
            if let Err(error) = socket.send(Message::text(SUBSCRIBE_REQUEST)).await {
                return (DownReason::TransportError, Some(format!("{error}")));
            }
            let mut subscribed = false;
            loop {
                let message = tokio::select! {
                    message = socket.next() => message,
                    () = events.closed() => {
                        // Sent and flushed, without waiting for the
                        // provider's reply: nobody is left to read it.
                        let _ = socket.close(None).await;
                        return (DownReason::Closed, None);
                    }
                };
                let Some(message) = message else {
                    return (DownReason::Closed, None);
                };
                let text = match message {
                    Ok(Message::Text(text)) => text.to_string(),
                    // A peer that should only ever be sending JSON text.
                    Ok(Message::Binary(_)) => {
                        let _ = events.send(TransportEvent::Unreadable("binary frame".to_string()));
                        continue;
                    }
                    Ok(Message::Close(_)) => return (DownReason::Closed, None),
                    Ok(_) => continue,
                    Err(error) => return (DownReason::TransportError, Some(format!("{error}"))),
                };
                match read_frame(&text) {
                    Some(Frame::NewHead(height)) => {
                        let _ = events.send(TransportEvent::Height(height));
                    }
                    // Only the answer to the subscribe says the stream is
                    // usable; a success answering anything else would report
                    // it live without one ever having been subscribed.
                    Some(Frame::Response {
                        id: Some(id),
                        is_error: false,
                    }) if id == SUBSCRIBE_REQUEST_ID => {
                        subscribed = true;
                        let _ = events.send(TransportEvent::Connected);
                    }
                    Some(Frame::Response { id, is_error: true })
                        if refuses_subscribe(id.as_deref(), subscribed) =>
                    {
                        return (DownReason::SubscribeRejected, Some(text));
                    }
                    // A provider talking about something other than this
                    // subscription. Read fine, so not unreadable, and not this
                    // stream's to tear itself down over.
                    Some(Frame::Response { .. }) => {}
                    None => {
                        let _ = events.send(TransportEvent::Unreadable(text));
                    }
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use tokio::sync::oneshot;

    use super::super::stream::{subscribe, StreamSink, StreamStatus};
    use super::*;
    use crate::clock::SystemClock;

    /// Answers the subscribe with `frames`, then closes.
    async fn serve_once(frames: &'static [&'static str]) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            let subscribe = socket.next().await.unwrap().unwrap();
            assert_eq!(subscribe, Message::text(SUBSCRIBE_REQUEST));
            for frame in frames {
                socket.send(Message::text(*frame)).await.unwrap();
            }
            socket.close(None).await.unwrap();
        });
        url
    }

    async fn connect(frames: &'static [&'static str]) -> (Vec<TransportEvent>, DownReason) {
        let url = serve_once(frames).await;
        let (events, mut received) = mpsc::unbounded_channel();
        let (reason, _) = RpcWs::new(url).connect(events).await;
        let mut reported = Vec::new();
        while let Ok(event) = received.try_recv() {
            reported.push(event);
        }
        (reported, reason)
    }

    const CONFIRMED: &str = r#"{"jsonrpc":"2.0","id":1,"result":"0xsub"}"#;
    const HEAD: &str = r#"{"jsonrpc":"2.0","method":"eth_subscription","params":{"subscription":"0xsub","result":{"number":"0x2a"}}}"#;

    #[tokio::test]
    async fn goes_live_on_confirmation_and_keeps_delivering_through_errors_meant_for_others() {
        assert_eq!(
            connect(&[
                CONFIRMED,
                r#"{"jsonrpc":"2.0","id":7,"error":{"code":-32005,"message":"rate limited"}}"#,
                r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32029,"message":"rate limited"}}"#,
                HEAD,
            ])
            .await,
            (
                vec![TransportEvent::Connected, TransportEvent::Height(42)],
                DownReason::Closed
            )
        );
    }

    #[tokio::test]
    async fn ends_on_a_refused_subscribe() {
        assert_eq!(
            connect(&[
                r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"parse error"}}"#
            ])
            .await,
            (vec![], DownReason::SubscribeRejected)
        );
    }

    #[tokio::test]
    async fn neither_confirms_nor_ends_on_a_stray_success_or_a_frame_it_cannot_read() {
        assert_eq!(
            connect(&[
                r#"{"jsonrpc":"2.0","id":7,"result":"0xother"}"#,
                "not json at all"
            ])
            .await,
            (
                vec![TransportEvent::Unreadable("not json at all".to_string())],
                DownReason::Closed
            )
        );
    }

    struct LiveSignal(Mutex<Option<oneshot::Sender<()>>>);

    impl StreamSink for LiveSignal {
        fn on_height(&self, _: u64) {}

        fn on_status(&self, status: StreamStatus) {
            if status == StreamStatus::Live {
                if let Some(live) = self.0.lock().unwrap().take() {
                    let _ = live.send(());
                }
            }
        }
    }

    #[tokio::test]
    async fn says_goodbye_with_a_close_frame_when_the_subscription_is_dropped() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(socket).await.unwrap();
            socket.next().await.unwrap().unwrap();
            socket.send(Message::text(CONFIRMED)).await.unwrap();
            socket
                .next()
                .await
                .map(|message| message.map_err(|error| error.to_string()))
        });
        let (live, went_live) = oneshot::channel();
        let subscription = subscribe(
            Arc::new(SystemClock::new()),
            Arc::new(RpcWs::new(url)),
            Arc::new(LiveSignal(Mutex::new(Some(live)))),
        );
        went_live.await.unwrap();
        drop(subscription);
        assert_eq!(server.await.unwrap(), Some(Ok(Message::Close(None))));
    }

    #[test]
    fn reads_a_block_number_in_either_hex_prefix_or_decimal() {
        assert_eq!(
            ["0x2a", "0X2A", "42", "0x", "zz"].map(block_number),
            [Some(42), Some(42), Some(42), None, None]
        );
    }

    #[test]
    fn reads_each_frame_shape_the_stream_knows() {
        let frames = [
            r#"{"jsonrpc":"2.0","method":"eth_subscription","params":{"subscription":"0xsub","result":{"number":"0x2a"}}}"#,
            r#"{"jsonrpc":"2.0","id":1,"result":"0xsub"}"#,
            r#"{"jsonrpc":"2.0","id":"1","result":"0xsub"}"#,
            r#"{"jsonrpc":"2.0","id":7,"error":{"code":-32005,"message":"rate limited"}}"#,
            r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700}}"#,
            r#"{"jsonrpc":"2.0","hello":"world"}"#,
            r#"{"jsonrpc":"2.0","id":1}"#,
            "not json at all",
        ];
        assert_eq!(
            frames.map(read_frame),
            [
                Some(Frame::NewHead(42)),
                Some(Frame::Response {
                    id: Some("1".to_string()),
                    is_error: false
                }),
                Some(Frame::Response {
                    id: Some("1".to_string()),
                    is_error: false
                }),
                Some(Frame::Response {
                    id: Some("7".to_string()),
                    is_error: true
                }),
                Some(Frame::Response {
                    id: None,
                    is_error: true
                }),
                None,
                None,
                None,
            ]
        );
    }

    #[test]
    fn an_unnamed_error_refuses_only_an_unconfirmed_subscription() {
        assert_eq!(
            [
                refuses_subscribe(None, false),
                refuses_subscribe(None, true),
                refuses_subscribe(Some("1"), true),
                refuses_subscribe(Some("7"), false),
            ],
            [true, false, true, false]
        );
    }
}

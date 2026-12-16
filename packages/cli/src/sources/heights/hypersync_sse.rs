//! HyperSync's `/height/sse` stream: an `event: height` per block and an
//! `event: ping` every five seconds.

use futures_util::future::BoxFuture;
use tokio::sync::mpsc;

use super::stream::{DownReason, Ending, Transport, TransportEvent};

/// The server pings every 5s, so 15s is a safe margin before treating the
/// connection as dead.
const STALE_TIMEOUT_MILLIS: u64 = 15_000;
/// More than the stream driver keeps of a failure's detail.
const MAX_ERROR_BODY_BYTES: usize = 1_024;
/// Far beyond any event the height stream sends. Past it the connection is
/// unreadable rather than a buffer that grows for as long as bytes keep coming.
const MAX_EVENT_BYTES: usize = 64 * 1_024;

pub(crate) struct HyperSyncSse {
    client: reqwest::Client,
    url: String,
    api_token: String,
    user_agent: String,
}

impl HyperSyncSse {
    pub(crate) fn new(url: String, api_token: String, user_agent: String) -> HyperSyncSse {
        HyperSyncSse {
            // Fails only where `reqwest::Client::new` would panic: no TLS
            // backend.
            client: http_client_builder()
                .build()
                .expect("an HTTP client for the height stream"),
            url,
            api_token,
            user_agent,
        }
    }
}

/// HTTP/1.1 only, as the stream was when JavaScript's `eventsource` held it:
/// one long-lived response per connection, with nothing to multiplex.
fn http_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().http1_only()
}

impl Transport for HyperSyncSse {
    fn stale_timeout_millis(&self) -> u64 {
        STALE_TIMEOUT_MILLIS
    }

    fn connect(&self, events: mpsc::UnboundedSender<TransportEvent>) -> BoxFuture<'static, Ending> {
        let request = self
            .client
            .get(format!("{}/height/sse", self.url))
            .bearer_auth(&self.api_token)
            .header(reqwest::header::USER_AGENT, &self.user_agent)
            .header(reqwest::header::ACCEPT, "text/event-stream");
        let hung_up = events.clone();
        let connection = async move {
            let mut response = match request.send().await {
                Ok(response) => response,
                Err(error) => return (DownReason::TransportError, Some(format!("{error:#}"))),
            };
            let status = response.status();
            if !status.is_success() {
                // Only the start makes it into the detail, so only the start
                // is read.
                let mut body = Vec::new();
                while body.len() < MAX_ERROR_BODY_BYTES {
                    match response.chunk().await {
                        Ok(Some(chunk)) => body.extend_from_slice(&chunk),
                        Ok(None) | Err(_) => break,
                    }
                }
                body.truncate(MAX_ERROR_BODY_BYTES);
                let body = String::from_utf8_lossy(&body);
                return (
                    DownReason::Http(status.as_u16()),
                    Some(format!("{status}: {body}")),
                );
            }
            // A proxy or captive portal answering in its place succeeds too.
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .unwrap_or("");
            if !content_type.starts_with("text/event-stream") {
                return (
                    DownReason::Unreadable,
                    Some(format!("expected text/event-stream, got {content_type}")),
                );
            }
            let _ = events.send(TransportEvent::Connected);
            let mut parser = EventParser::default();
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        for event in parser.feed(&chunk) {
                            let _ = events.send(event);
                        }
                        if parser.overflowed() {
                            return (
                                DownReason::Unreadable,
                                Some(format!("an event longer than {MAX_EVENT_BYTES} bytes")),
                            );
                        }
                    }
                    // The stream ended without an HTTP error, which is how a
                    // load balancer rotating connections shows up.
                    Ok(None) => return (DownReason::Closed, None),
                    Err(error) => return (DownReason::TransportError, Some(format!("{error:#}"))),
                }
            }
        };
        Box::pin(async move {
            // HTTP has no goodbye: dropping the request closes it.
            tokio::select! {
                ending = connection => ending,
                () = hung_up.closed() => (DownReason::Closed, None),
            }
        })
    }
}

/// The parts of the SSE wire format the height stream uses: `event:` and
/// `data:` fields, dispatched on a blank line.
#[derive(Default)]
struct EventParser {
    pending: Vec<u8>,
    /// How much of `pending` is known to hold no line end.
    scanned: usize,
    /// The last line ended in a CR, so an LF opening the next chunk belongs
    /// to it.
    after_cr: bool,
    /// Every byte consumed since the last dispatch, blank and comment lines
    /// included: an event made of many empty lines grows as surely as one long
    /// line does.
    event_bytes: usize,
    overflowed: bool,
    event: String,
    data: Vec<String>,
    /// Past the stream's start, where a byte order mark may open it.
    past_start: bool,
}

const BYTE_ORDER_MARK: &[u8] = b"\xEF\xBB\xBF";

impl EventParser {
    fn feed(&mut self, bytes: &[u8]) -> Vec<TransportEvent> {
        self.pending.extend_from_slice(bytes);
        if !self.past_start {
            let seen = self.pending.len().min(BYTE_ORDER_MARK.len());
            if self.pending[..seen] == BYTE_ORDER_MARK[..seen] && seen < BYTE_ORDER_MARK.len() {
                // Maybe the start of one: wait for the rest.
                return Vec::new();
            }
            if self.pending.starts_with(BYTE_ORDER_MARK) {
                self.pending.drain(..BYTE_ORDER_MARK.len());
            }
            self.past_start = true;
        }
        let mut events = Vec::new();
        // Lines are read in place and the buffer compacted once, so a chunk of
        // many short lines is not moved once per line.
        let mut start = 0;
        loop {
            // A line ends at CR, LF or CRLF, the pair possibly split across
            // chunks.
            if self.after_cr && start < self.pending.len() {
                self.after_cr = false;
                if self.pending[start] == b'\n' {
                    start += 1;
                    self.event_bytes += 1;
                }
            }
            let from = start.max(self.scanned);
            let Some(offset) = self.pending[from..]
                .iter()
                .position(|byte| matches!(byte, b'\n' | b'\r'))
            else {
                break;
            };
            let end = from + offset;
            // Checked before the line is parsed, so an oversized event never
            // reaches dispatch even when it completes within one chunk.
            self.event_bytes += end + 1 - start;
            if self.event_bytes > MAX_EVENT_BYTES {
                self.overflowed = true;
                return events;
            }
            self.after_cr = self.pending[end] == b'\r';
            let line = String::from_utf8_lossy(&self.pending[start..end]).into_owned();
            start = end + 1;
            if line.is_empty() {
                events.extend(self.dispatch());
                continue;
            }
            let (field, value) = line.split_once(':').unwrap_or((&line, ""));
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "event" => self.event = value.to_string(),
                "data" => self.data.push(value.to_string()),
                _ => {}
            }
        }
        self.pending.drain(..start);
        self.scanned = self.pending.len();
        self.overflowed = self.event_bytes + self.pending.len() > MAX_EVENT_BYTES;
        events
    }

    /// An event, its lines so far included, ran past the limit. Nothing after
    /// it is parsed.
    fn overflowed(&self) -> bool {
        self.overflowed
    }

    fn dispatch(&mut self) -> Option<TransportEvent> {
        self.event_bytes = 0;
        let event = std::mem::take(&mut self.event);
        let data = std::mem::take(&mut self.data).join("\n");
        match event.as_str() {
            "ping" => Some(TransportEvent::KeepAlive),
            "height" => Some(match data.trim().parse() {
                Ok(height) => TransportEvent::Height(height),
                Err(_) => TransportEvent::Unreadable(data),
            }),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[tokio::test]
    async fn the_stream_speaks_http1_to_a_server_offering_http2() {
        assert_eq!(
            crate::test_tls::protocol_negotiated_by(http_client_builder()).await,
            Some(b"http/1.1".to_vec())
        );
    }

    /// Serves `response` verbatim to one request and closes, returning the url
    /// and the request it got.
    async fn serve_once(response: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let served = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            // A request can arrive over several reads: the reply waits for
            // the blank line that ends its headers.
            let mut request = Vec::new();
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let mut chunk = [0; 4096];
                let read = socket.read(&mut chunk).await.unwrap();
                assert!(
                    read > 0 && request.len() + read <= 64 * 1024,
                    "the client closed or overran before ending its headers"
                );
                request.extend_from_slice(&chunk[..read]);
            }
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.shutdown().await.unwrap();
            String::from_utf8_lossy(&request).to_string()
        });
        (url, served)
    }

    async fn connect(url: String) -> (Vec<TransportEvent>, Ending) {
        let transport =
            HyperSyncSse::new(url, "test-token".to_string(), "hyperindex/test".to_string());
        let (events, mut received) = mpsc::unbounded_channel();
        let ending = transport.connect(events).await;
        let mut reported = Vec::new();
        while let Ok(event) = received.try_recv() {
            reported.push(event);
        }
        (reported, ending)
    }

    #[tokio::test]
    async fn reports_a_refusal_by_its_status_with_what_the_server_said() {
        let (url, served) = serve_once(
            "HTTP/1.1 401 Unauthorized\r\ncontent-length: 12\r\nconnection: close\r\n\r\nunauthorized",
        )
        .await;
        let outcome = connect(url).await;
        let request = served.await.unwrap();
        assert_eq!(
            (
                outcome,
                request.starts_with("GET /height/sse "),
                request.contains("authorization: Bearer test-token"),
                request.contains("user-agent: hyperindex/test"),
            ),
            (
                (
                    vec![],
                    (
                        DownReason::Http(401),
                        Some("401 Unauthorized: unauthorized".to_string())
                    )
                ),
                true,
                true,
                true
            )
        );
    }

    #[tokio::test]
    async fn delivers_heights_and_reports_a_clean_end_as_closed() {
        let (url, _served) = serve_once(
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\nevent: height\ndata: 123\n\n",
        )
        .await;
        assert_eq!(
            connect(url).await,
            (
                vec![TransportEvent::Connected, TransportEvent::Height(123)],
                (DownReason::Closed, None)
            )
        );
    }

    #[tokio::test]
    async fn reports_a_success_that_is_not_an_event_stream_as_unreadable() {
        let (url, _served) = serve_once(
            "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\nconnection: close\r\n\r\n<html>event: height\ndata: 9\n\n",
        )
        .await;
        assert_eq!(
            connect(url).await,
            (
                vec![],
                (
                    DownReason::Unreadable,
                    Some("expected text/event-stream, got text/html".to_string())
                )
            )
        );
    }

    #[test]
    fn skips_a_byte_order_mark_opening_the_stream() {
        let mut parser = EventParser::default();
        let mut events = parser.feed(b"\xEF\xBB");
        events.extend(
            parser.feed(b"\xBFevent: height\ndata: 7\n\n\xEF\xBB\xBFevent: height\ndata: 8\n\n"),
        );
        assert_eq!(events, vec![TransportEvent::Height(7)]);
    }

    #[test]
    fn overflows_on_an_event_past_the_limit_after_the_ones_before_it() {
        let mut parser = EventParser::default();
        let before = parser.feed(b"event: height\ndata: 5\n\n");
        let before_overflowed = parser.overflowed();
        let line_overflow = parser.feed(&vec![b'x'; MAX_EVENT_BYTES + 1]);
        let mut empty_lines = EventParser::default();
        let empty_line_events = (0..=MAX_EVENT_BYTES / 6)
            .flat_map(|_| empty_lines.feed(b"data:\n"))
            .count();
        // Completed within the chunk that carries it past the limit.
        let mut whole = EventParser::default();
        let whole_events = whole.feed(
            format!(
                "event: height\ndata: {}\n\nevent: ping\n\n",
                "1".repeat(MAX_EVENT_BYTES)
            )
            .as_bytes(),
        );
        assert_eq!(
            (
                before,
                before_overflowed,
                line_overflow,
                parser.overflowed(),
                empty_line_events,
                empty_lines.overflowed(),
                whole_events,
                whole.overflowed()
            ),
            (
                vec![TransportEvent::Height(5)],
                false,
                vec![],
                true,
                0,
                true,
                vec![],
                true
            )
        );
    }

    #[test]
    fn reads_lines_ended_by_a_lone_cr_and_a_crlf_split_across_chunks() {
        let mut parser = EventParser::default();
        let mut events = parser.feed(b"event: height\r");
        events.extend(parser.feed(b"\ndata: 1\r\revent: height\rdata: 2\r"));
        events.extend(parser.feed(b"\r"));
        assert_eq!(
            events,
            vec![TransportEvent::Height(1), TransportEvent::Height(2)]
        );
    }

    #[test]
    fn reads_heights_and_pings_across_chunk_boundaries() {
        let mut parser = EventParser::default();
        let mut events = parser.feed(b"event: height\r\ndata: 12");
        events.extend(parser.feed(b"3\r\n\r\nevent: ping\ndata:\n\nevent: height\ndata: 0x\n\n"));
        events.extend(parser.feed(b": a comment\n\n"));
        assert_eq!(
            events,
            vec![
                TransportEvent::Height(123),
                TransportEvent::KeepAlive,
                TransportEvent::Unreadable("0x".to_string()),
            ]
        );
    }
}

#[cfg(test)]
#[path = "hypersync_sse_final_invariant_tests.rs"]
mod final_invariant_tests;

//! The reconnect driver every height stream runs on. A transport opens one
//! connection and reports what arrives on it; the driver owns retries,
//! staleness and what is reported to the feed, so the SSE and WebSocket
//! streams behave the same.
//!
//! Nothing here logs. A height stream failing is not something an operator has
//! to act on: the feed polls for the height instead. A failure travels out as a
//! [`StreamStatus::Down`], whose reason becomes a metric label and whose detail
//! the one log line that says what the provider actually sent.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use tokio::sync::{mpsc, watch};

use crate::clock::{jitter, Clock, Sleep};

/// Why a stream's connection ended. Closed, so a consumer decides what a
/// failure means by matching on it rather than by recognising a string.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum DownReason {
    /// Ended cleanly after serving long enough to have been worth making: a
    /// load balancer moving a connection, and routine.
    Rotated,
    /// Ended cleanly without having served: a server dropping connections it
    /// ought to be keeping.
    Closed,
    /// Delivered nothing at all for a whole staleness window.
    Stale,
    /// Sent frames the transport could not read. Alone among these it never
    /// heals on its own, which is why the feed tells an operator about it.
    Unreadable,
    /// No connection could be attempted: the url itself is unusable.
    ConnectFailed,
    /// The provider refused the subscription.
    SubscribeRejected,
    /// The connection itself reported an error.
    TransportError,
    /// Refused with an HTTP status, which is the whole of what an SSE stream
    /// is told about a refusal.
    Http(u16),
    /// The consumer gave the source up. Not an outage, but the connection is
    /// gone and a count that omitted it would leave the source looking
    /// connected.
    Unsubscribed,
}

impl DownReason {
    /// Bounded, so it is safe as a metric label. Whatever the provider said
    /// about one failure belongs in the detail and in a log line, never here.
    pub(crate) fn label(self) -> String {
        match self {
            DownReason::Rotated => "rotated".to_string(),
            DownReason::Closed => "closed".to_string(),
            DownReason::Stale => "stale".to_string(),
            DownReason::Unreadable => "unreadable".to_string(),
            DownReason::ConnectFailed => "connect-failed".to_string(),
            DownReason::SubscribeRejected => "subscribe-rejected".to_string(),
            DownReason::TransportError => "error".to_string(),
            DownReason::Http(code) => format!("http-{code}"),
            DownReason::Unsubscribed => "unsubscribed".to_string(),
        }
    }

    pub(crate) fn from_label(label: &str) -> Option<DownReason> {
        Some(match label {
            "rotated" => DownReason::Rotated,
            "closed" => DownReason::Closed,
            "stale" => DownReason::Stale,
            "unreadable" => DownReason::Unreadable,
            "connect-failed" => DownReason::ConnectFailed,
            "subscribe-rejected" => DownReason::SubscribeRejected,
            "error" => DownReason::TransportError,
            "unsubscribed" => DownReason::Unsubscribed,
            other => DownReason::Http(other.strip_prefix("http-")?.parse().ok()?),
        })
    }
}

/// Connection state of a stream. `Down` repeats on each failed retry while the
/// stream stays broken, and `Live` on every reconnect, so a consumer treats
/// both as idempotent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StreamStatus {
    Live,
    Down {
        reason: DownReason,
        detail: Option<String>,
    },
}

/// Where a stream reports. Called from the driver's task, never from inside
/// [`subscribe`].
pub(crate) trait StreamSink: Send + Sync + 'static {
    fn on_height(&self, height: u64);
    fn on_status(&self, status: StreamStatus);
}

/// What a transport reports about the one connection it holds.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TransportEvent {
    /// The stream is usable: for SSE the response opened, for WebSocket the
    /// subscription was confirmed.
    Connected,
    KeepAlive,
    Height(u64),
    /// A message the transport couldn't read. Not a failure by itself, but from
    /// then on only a height it can read counts as the connection still being
    /// useful, so a stream of them goes quiet and fails as unreadable,
    /// carrying the frame.
    Unreadable(String),
}

/// How a connection ended.
pub(crate) type Ending = (DownReason, Option<String>);

pub(crate) trait Transport: Send + Sync + 'static {
    /// How long a connection may deliver nothing before it counts as dead.
    fn stale_timeout_millis(&self) -> u64;
    /// Holds one connection, reporting what arrives on it, and resolves with
    /// how it ended. Once the receiver of `events` is dropped it hangs up the
    /// way its protocol asks and resolves soon after.
    fn connect(&self, events: mpsc::UnboundedSender<TransportEvent>) -> BoxFuture<'static, Ending>;
}

// While a stream is down its consumer polls instead, so the retry delay is what
// that fallback costs: a load balancer rotating a connection heals on the first
// retry. Small first step, with the doubling to protect an endpoint that is
// genuinely in trouble.
const BASE_RETRY_MILLIS: u64 = 250;
const MAX_RETRY_MILLIS: u64 = 60_000;
// Floor for how long a connection has to serve to have been worth making, as a
// fraction of the staleness window. Both transports deliver something the
// moment they connect, so an endpoint that accepts and drops produces
// everything a working one would have by then, and only staying up tells them
// apart.
const PROVEN_STALE_FRACTION: u64 = 4;
// A frame nobody could read ends up in a log line, so cap what a provider can
// put there.
const MAX_DETAIL_CHARS: usize = 200;

/// The wait that follows `count` consecutive failures. Deterministic: the bar a
/// connection has to clear to count as proven is derived from it, and a
/// jittered bar would make the rotated/closed split depend on a coin flip.
fn retry_delay_for(count: u32) -> u64 {
    match count {
        0 => 0,
        count => BASE_RETRY_MILLIS
            .saturating_mul(1 << (count - 1).min(20))
            .min(MAX_RETRY_MILLIS),
    }
}

fn truncate_detail(detail: String) -> String {
    match detail.char_indices().nth(MAX_DETAIL_CHARS) {
        Some((end, _)) => format!("{}...", &detail[..end]),
        None => detail,
    }
}

/// Keeps a stream running until dropped. Nothing the stream does after the drop
/// is reported.
pub(crate) struct Subscription {
    _cancel: watch::Sender<()>,
}

pub(crate) fn subscribe(
    clock: Arc<dyn Clock>,
    transport: Arc<dyn Transport>,
    sink: Arc<dyn StreamSink>,
) -> Subscription {
    let (cancel, cancelled) = watch::channel(());
    clock
        .clone()
        .spawn(Box::pin(drive(clock, transport, sink, cancelled)));
    Subscription { _cancel: cancel }
}

async fn drive(
    clock: Arc<dyn Clock>,
    transport: Arc<dyn Transport>,
    sink: Arc<dyn StreamSink>,
    mut cancelled: watch::Receiver<()>,
) {
    let stale_timeout = transport.stale_timeout_millis();
    let min_proven_millis = stale_timeout / PROVEN_STALE_FRACTION;
    let mut failure_count = 0;
    loop {
        let (events, mut received) = mpsc::unbounded_channel();
        // Armed before connecting, so it covers a connect that never reports
        // anything.
        let mut stale = clock.sleep("height stream stale", stale_timeout);
        let mut connection = transport.connect(events);
        // When this connection went live. Time before that is not service: a
        // handshake that takes seconds to fail would otherwise be
        // indistinguishable from a connection that worked.
        let mut live_at: Option<f64> = None;
        // The frame that stopped this connection being readable, kept for the
        // failure it will eventually be named after.
        let mut unreadable: Option<String> = None;

        // Handles one event, and says whether it showed the connection alive.
        let mut handle = |event, stale: &mut Sleep| {
            // A height is proof the stream is delivering, so it goes live as
            // well as a confirmed connection does.
            let mut go_live = |stale: &mut Sleep| {
                *stale = clock.sleep("height stream stale", stale_timeout);
                if live_at.is_none() {
                    live_at = Some(clock.now_ms());
                    sink.on_status(StreamStatus::Live);
                }
            };
            match event {
                TransportEvent::Connected => go_live(stale),
                // Stops counting once anything unreadable has arrived: on a
                // stream whose heights are all malformed, the keep-alives
                // between them would otherwise hold it open forever.
                TransportEvent::KeepAlive => {
                    if unreadable.is_some() {
                        return false;
                    }
                    *stale = clock.sleep("height stream stale", stale_timeout);
                }
                TransportEvent::Height(height) => {
                    // A height it could read proves the shape is fine again.
                    unreadable = None;
                    go_live(stale);
                    sink.on_height(height);
                }
                TransportEvent::Unreadable(detail) => {
                    // Capped as it is kept: the frame can be as large as the
                    // provider likes, and it waits here until the connection ends.
                    unreadable = Some(truncate_detail(detail));
                    return false;
                }
            }
            true
        };

        let (reason, detail) = loop {
            tokio::select! {
                biased;
                // A drop that lands while an iteration is running can still
                // let its reports through: the sink ignores a stream its feed
                // no longer has open.
                _ = cancelled.changed() => {
                    drop(received);
                    connection.await;
                    return;
                }
                Some(event) = received.recv() => {
                    handle(event, &mut stale);
                }
                ending = &mut connection => {
                    // A connection can queue its last events and end in the
                    // same poll, after the receiver was already found empty.
                    while let Ok(event) = received.try_recv() {
                        handle(event, &mut stale);
                    }
                    // A clean end is no reason of its own while an unreadable
                    // frame is unanswered: that frame is what an operator
                    // needs to see.
                    break match (ending, unreadable.take()) {
                        ((DownReason::Closed, _), Some(detail)) => {
                            (DownReason::Unreadable, Some(detail))
                        }
                        (ending, _) => ending,
                    };
                }
                _ = &mut stale => {
                    // Likewise an event queued as the deadline passed still
                    // counts.
                    let mut alive = false;
                    while let Ok(event) = received.try_recv() {
                        alive |= handle(event, &mut stale);
                    }
                    if !alive {
                        break match unreadable.take() {
                            Some(detail) => (DownReason::Unreadable, Some(detail)),
                            None => (DownReason::Stale, None),
                        };
                    }
                }
            }
        };
        drop(connection);
        drop(stale);

        // A connection that served for longer than the wait it cost was worth
        // making, whatever ended it, so the backoff starts over. The bar rises
        // with the backoff, so an endpoint that always dies at the same age
        // keeps escalating rather than settling into a loop at a fixed delay.
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a non-negative span of milliseconds, far below 2^53"
        )]
        let served_millis = live_at.map_or(0, |since| (clock.now_ms() - since).max(0.) as u64);
        // Against the schedule, not the jittered wait actually served, which
        // would put a coin flip in the rotated/closed split an operator reads.
        let proven_millis = retry_delay_for(failure_count).max(min_proven_millis);
        let proven = served_millis >= proven_millis;
        failure_count = if proven { 1 } else { failure_count + 1 };
        // A clean end to a proven connection is a rotation, worth telling apart
        // from the same clean end arriving early.
        let reason = match reason {
            DownReason::Closed if proven => DownReason::Rotated,
            reason @ (DownReason::Rotated
            | DownReason::Closed
            | DownReason::Stale
            | DownReason::Unreadable
            | DownReason::ConnectFailed
            | DownReason::SubscribeRejected
            | DownReason::TransportError
            | DownReason::Http(_)
            | DownReason::Unsubscribed) => reason,
        };
        // Armed before reporting, so the timeline shows the retry next to the
        // failure that earned it.
        let retry = clock.sleep(
            "height stream retry",
            jitter(clock.as_ref(), retry_delay_for(failure_count)),
        );
        sink.on_status(StreamStatus::Down {
            reason,
            detail: detail.map(truncate_detail),
        });
        tokio::select! {
            biased;
            _ = cancelled.changed() => return,
            _ = retry => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::clock::VirtualClock;

    /// A transport a test drives by hand: each connect hands the test the
    /// sender for that connection and a way to end it.
    struct ManualTransport {
        stale_timeout: u64,
        connections: Mutex<Vec<Connection>>,
        /// Ends every connection on the spot with this, as a url that can't be
        /// connected to does.
        fail_on_connect: Option<DownReason>,
    }

    struct Connection {
        events: mpsc::UnboundedSender<TransportEvent>,
        end: Option<tokio::sync::oneshot::Sender<Ending>>,
    }

    impl Transport for ManualTransport {
        fn stale_timeout_millis(&self) -> u64 {
            self.stale_timeout
        }

        fn connect(
            &self,
            events: mpsc::UnboundedSender<TransportEvent>,
        ) -> BoxFuture<'static, Ending> {
            let (end, ended) = tokio::sync::oneshot::channel();
            let hung_up = events.clone();
            self.connections.lock().unwrap().push(Connection {
                events,
                end: Some(end),
            });
            if let Some(reason) = self.fail_on_connect {
                return Box::pin(async move { (reason, Some("Invalid URL".to_string())) });
            }
            Box::pin(async move {
                tokio::select! {
                    ending = ended => ending.unwrap_or((DownReason::Closed, None)),
                    () = hung_up.closed() => (DownReason::Closed, None),
                }
            })
        }
    }

    #[derive(Default)]
    struct Recorded(Mutex<Vec<String>>);

    impl StreamSink for Recorded {
        fn on_height(&self, height: u64) {
            self.0.lock().unwrap().push(format!("height:{height}"));
        }

        fn on_status(&self, status: StreamStatus) {
            self.0.lock().unwrap().push(match status {
                StreamStatus::Live => "live".to_string(),
                StreamStatus::Down {
                    reason,
                    detail: Some(detail),
                } => format!("down:{}:{detail}", reason.label()),
                StreamStatus::Down { reason, .. } => format!("down:{}", reason.label()),
            });
        }
    }

    struct Harness {
        clock: VirtualClock,
        transport: Arc<ManualTransport>,
        sink: Arc<Recorded>,
        subscription: Option<Subscription>,
    }

    impl Harness {
        fn new(stale_timeout: u64, fail_on_connect: Option<DownReason>) -> Harness {
            let clock = VirtualClock::new(1);
            let transport = Arc::new(ManualTransport {
                stale_timeout,
                connections: Mutex::new(Vec::new()),
                fail_on_connect,
            });
            let sink = Arc::new(Recorded::default());
            let subscription = subscribe(Arc::new(clock.clone()), transport.clone(), sink.clone());
            Harness {
                clock,
                transport,
                sink,
                subscription: Some(subscription),
            }
        }

        /// Lets the driver run until nothing it does is left runnable.
        async fn settle(&self) {
            for _ in 0..1_000 {
                tokio::task::yield_now().await;
                if self.clock.busy_count() == 0 {
                    // One more turn for a wake that has not been counted yet.
                    tokio::task::yield_now().await;
                    if self.clock.busy_count() == 0 {
                        return;
                    }
                }
            }
            panic!("the stream driver never settled");
        }

        async fn advance(&self, millis: f64) {
            let until = self.clock.begin_advance(millis);
            self.settle().await;
            while self.clock.fire_next(until).is_some() {
                self.settle().await;
            }
            self.clock.end_advance(until);
        }

        fn connects(&self) -> usize {
            self.transport.connections.lock().unwrap().len()
        }

        fn send(&self, connection: usize, event: TransportEvent) {
            let connections = self.transport.connections.lock().unwrap();
            let _ = connections[connection].events.send(event);
        }

        fn end(&self, connection: usize, reason: DownReason) {
            let mut connections = self.transport.connections.lock().unwrap();
            if let Some(end) = connections[connection].end.take() {
                let _ = end.send((reason, None));
            }
        }

        fn reported(&self) -> Vec<String> {
            self.sink.0.lock().unwrap().clone()
        }

        /// Nothing has reconnected before the earliest instant the jittered
        /// retry could fire, and something has by the last one.
        async fn connects_around_retry(&self, delay: u64) -> (usize, usize) {
            let earliest = delay / 2;
            self.advance(earliest as f64 - 1.).await;
            let before = self.connects();
            let mut remaining = delay - earliest + 1;
            while remaining > 0 && self.connects() == before {
                let step = remaining.min(500);
                self.advance(step as f64).await;
                remaining -= step;
            }
            (before, self.connects())
        }
    }

    /// Queues a height and ends in the same poll, as an SSE response whose
    /// last frame and end of stream arrive in one chunk.
    struct LastWordsTransport;

    impl Transport for LastWordsTransport {
        fn stale_timeout_millis(&self) -> u64 {
            15_000
        }

        fn connect(
            &self,
            events: mpsc::UnboundedSender<TransportEvent>,
        ) -> BoxFuture<'static, Ending> {
            Box::pin(async move {
                let _ = events.send(TransportEvent::Height(7));
                (DownReason::Closed, None)
            })
        }
    }

    #[tokio::test]
    async fn delivers_a_height_queued_in_the_same_poll_that_ends_the_connection() {
        let clock = VirtualClock::new(1);
        let sink = Arc::new(Recorded::default());
        let _subscription = subscribe(
            Arc::new(clock.clone()),
            Arc::new(LastWordsTransport),
            sink.clone(),
        );
        while clock.busy_count() > 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(
            sink.0.lock().unwrap().clone(),
            vec![
                "live".to_string(),
                "height:7".to_string(),
                "down:closed".to_string()
            ]
        );
    }

    #[tokio::test]
    async fn backs_off_exponentially_to_a_cap_and_never_gives_up() {
        let harness = Harness::new(15_000, None);
        harness.settle().await;
        let schedule = [
            250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000,
        ];
        let mut around = Vec::new();
        for (attempt, delay) in schedule.iter().enumerate() {
            harness.end(attempt, DownReason::Closed);
            harness.settle().await;
            around.push(harness.connects_around_retry(*delay).await);
        }
        assert_eq!(
            around,
            (0..schedule.len())
                .map(|attempt| (attempt + 1, attempt + 2))
                .collect::<Vec<_>>()
        );
    }

    #[tokio::test]
    async fn a_connection_that_outlived_its_wait_resets_the_backoff_and_rotated() {
        let harness = Harness::new(15_000, None);
        harness.settle().await;
        // Two quick failures ramp the backoff up.
        harness.end(0, DownReason::Closed);
        harness.settle().await;
        harness.connects_around_retry(250).await;
        harness.end(1, DownReason::Closed);
        harness.settle().await;
        harness.connects_around_retry(500).await;
        // The third serves for longer than a quarter of the stale window.
        harness.send(2, TransportEvent::Connected);
        harness.settle().await;
        for _ in 0..3 {
            harness.advance(2_000.).await;
            harness.send(2, TransportEvent::KeepAlive);
            harness.settle().await;
        }
        harness.advance(1_000.).await;
        harness.end(2, DownReason::Closed);
        harness.settle().await;
        let reconnect = harness.connects_around_retry(250).await;
        assert_eq!(
            (harness.reported(), reconnect),
            (
                vec![
                    "down:closed".to_string(),
                    "down:closed".to_string(),
                    "live".to_string(),
                    "down:rotated".to_string()
                ],
                (3, 4)
            )
        );
    }

    #[tokio::test]
    async fn reports_stale_after_a_silent_window_and_unreadable_after_garbage() {
        let harness = Harness::new(1_000, None);
        harness.settle().await;
        harness.send(0, TransportEvent::Connected);
        harness.settle().await;
        harness.advance(1_000.).await;
        harness.connects_around_retry(250).await;
        harness.send(1, TransportEvent::Connected);
        harness.send(1, TransportEvent::Unreadable("{bad".to_string()));
        harness.settle().await;
        // Keep-alives no longer hold a connection that sent garbage open.
        harness.advance(600.).await;
        harness.send(1, TransportEvent::KeepAlive);
        harness.settle().await;
        harness.advance(400.).await;
        assert_eq!(
            harness.reported(),
            vec!["live", "down:stale", "live", "down:unreadable:{bad"]
        );
    }

    #[tokio::test]
    async fn a_clean_end_after_an_unreadable_frame_reports_it_unreadable() {
        let harness = Harness::new(1_000, None);
        harness.settle().await;
        harness.send(0, TransportEvent::Connected);
        harness.send(0, TransportEvent::Unreadable("{bad".to_string()));
        harness.settle().await;
        harness.end(0, DownReason::Closed);
        harness.settle().await;
        assert_eq!(harness.reported(), vec!["live", "down:unreadable:{bad"]);
    }

    #[tokio::test]
    async fn a_readable_height_clears_an_unreadable_frame_and_is_delivered() {
        let harness = Harness::new(1_000, None);
        harness.settle().await;
        harness.send(0, TransportEvent::Unreadable("x".to_string()));
        harness.send(0, TransportEvent::Height(7));
        harness.settle().await;
        harness.advance(1_000.).await;
        assert_eq!(harness.reported(), vec!["live", "height:7", "down:stale"]);
    }

    #[tokio::test]
    async fn keeps_escalating_for_connections_that_never_go_live_or_die_young() {
        let harness = Harness::new(15_000, None);
        harness.settle().await;
        // Never live: the stale window ends it.
        harness.advance(15_000.).await;
        let first = harness.connects_around_retry(250).await;
        // Live, but gone inside a quarter of the stale window.
        harness.send(1, TransportEvent::Connected);
        harness.settle().await;
        harness.advance(1_000.).await;
        harness.end(1, DownReason::Closed);
        harness.settle().await;
        let second = harness.connects_around_retry(500).await;
        assert_eq!(
            (harness.reported(), first, second),
            (
                vec![
                    "down:stale".to_string(),
                    "live".to_string(),
                    "down:closed".to_string()
                ],
                (1, 2),
                (2, 3)
            )
        );
    }

    #[tokio::test]
    async fn keep_alives_hold_a_connection_and_an_error_stays_an_error_however_long_it_served() {
        let harness = Harness::new(1_000, None);
        harness.settle().await;
        harness.send(0, TransportEvent::Connected);
        harness.settle().await;
        for _ in 0..10 {
            harness.advance(900.).await;
            harness.send(0, TransportEvent::KeepAlive);
            harness.settle().await;
        }
        harness.end(0, DownReason::TransportError);
        harness.settle().await;
        assert_eq!(
            (harness.reported(), harness.connects()),
            (vec!["live".to_string(), "down:error".to_string()], 1)
        );
    }

    #[tokio::test]
    async fn a_url_that_cannot_connect_fails_with_what_it_said_and_retries() {
        let harness = Harness::new(15_000, Some(DownReason::ConnectFailed));
        harness.settle().await;
        let around = harness.connects_around_retry(250).await;
        assert_eq!(
            (harness.reported()[0].clone(), around),
            ("down:connect-failed:Invalid URL".to_string(), (1, 2))
        );
    }

    #[tokio::test]
    async fn reports_nothing_and_reconnects_never_once_dropped() {
        let mut harness = Harness::new(1_000, None);
        harness.settle().await;
        harness.send(0, TransportEvent::Connected);
        harness.settle().await;
        harness.subscription = None;
        harness.settle().await;
        harness.send(0, TransportEvent::Height(5));
        harness.advance(120_000.).await;
        assert_eq!(
            (harness.reported(), harness.connects()),
            (vec!["live".to_string()], 1)
        );
    }

    #[test]
    fn caps_a_detail_and_round_trips_every_label() {
        let reasons = [
            DownReason::Rotated,
            DownReason::Closed,
            DownReason::Stale,
            DownReason::Unreadable,
            DownReason::ConnectFailed,
            DownReason::SubscribeRejected,
            DownReason::TransportError,
            DownReason::Http(401),
            DownReason::Unsubscribed,
        ];
        assert_eq!(
            (
                reasons
                    .iter()
                    .map(|reason| DownReason::from_label(&reason.label()))
                    .collect::<Vec<_>>(),
                truncate_detail("é".repeat(201)).chars().count(),
            ),
            (reasons.map(Some).to_vec(), 203)
        );
    }
}

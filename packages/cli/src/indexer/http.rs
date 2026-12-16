//! The indexer's HTTP surface: metrics for a scraper, health for an
//! orchestrator, and the dev console's view of the run. What it serves comes
//! from [`Readings`], so one process's run and a split run's merged workers
//! are served the same way.

use std::convert::Infallible;
use std::future::Future;
use std::io;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener as StdTcpListener};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;

use bytes::Bytes;
use futures_util::future::{FutureExt, Shared};
use http_body_util::Full;
use hyper::body::Incoming;
use hyper::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    CONTENT_TYPE, HeaderValue, ORIGIN,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde::{Serialize, Serializer};
use tokio::net::TcpListener;

use super::metrics::{self, ChainMetrics};
use super::readings::{ConsoleRun, Readings};
use crate::config_parsing::system_config::VERSION;

/// The console the hosted app serves, whose origin is always allowed.
const PROD_ENVIO_APP_URL: &str = "https://envio.dev";

/// Dumps the effect cache to the cache directory. Resolves once it is
/// written, or with what went wrong.
pub(crate) type DumpEffectCache =
    Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;

type SharedDump = Shared<Pin<Box<dyn Future<Output = Result<(), String>> + Send>>>;

pub(crate) struct Routes {
    pub readings: Arc<Readings>,
    /// `envio dev`: the console reads the run and may dump the cache.
    pub is_development_mode: bool,
    /// The console's origin besides envio.dev, from `ENVIO_APP_URL`.
    pub envio_app_url: String,
    pub dump_effect_cache: DumpEffectCache,
    /// The dump in flight: overlapping requests join it, since a dump copies
    /// every effect cache table, and two at once would write the same files.
    pub dumping: Mutex<Option<SharedDump>>,
}

/// Binds the port, on every interface as Node's `listen` does. An error is
/// what to tell the user.
pub(crate) fn bind(port: u16) -> Result<StdTcpListener, String> {
    let any_ipv6 = SocketAddr::from((Ipv6Addr::UNSPECIFIED, port));
    let listener = match StdTcpListener::bind(any_ipv6) {
        // A host with IPv6 turned off still has IPv4.
        Err(error) if error.kind() != io::ErrorKind::AddrInUse => {
            StdTcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)))
        }
        bound => bound,
    };
    let listener = listener.map_err(|error| {
        if error.kind() == io::ErrorKind::AddrInUse {
            format!(
                "Port {port} is already in use. To fix this either:\n  \
                 1. Kill the process using the port: lsof -ti :{port} | xargs kill -9\n  \
                 2. Use a different port by setting the ENVIO_INDEXER_PORT environment variable: \
                 ENVIO_INDEXER_PORT=9899 envio start"
            )
        } else {
            format!("Failed to start the indexer server on port {port}: {error}")
        }
    })?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Failed to start the indexer server on port {port}: {error}"))?;
    Ok(listener)
}

/// How long to wait before accepting again after a failure that isn't one
/// client's, such as the process being out of file descriptors.
const ACCEPT_RETRY_DELAY: Duration = Duration::from_millis(100);

/// Serves every connection `listener` accepts, until `stop` resolves. Then
/// it closes the connections still open: a client keeps one alive between
/// requests, and would otherwise go on being answered.
#[expect(
    clippy::disallowed_methods,
    reason = "the server waits in real time, outside any indexer clock"
)]
pub(crate) async fn serve(
    listener: StdTcpListener,
    routes: Arc<Routes>,
    stop: impl Future<Output = ()>,
) -> io::Result<()> {
    let listener = TcpListener::from_std(listener)?;
    let mut stop = std::pin::pin!(stop);
    let mut connections = tokio::task::JoinSet::new();
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            // Lets go of the connections that have closed.
            Some(_) = connections.join_next() => continue,
            () = &mut stop => break,
        };
        let stream = match accepted {
            Ok((stream, _)) => stream,
            // A client that hung up before it was accepted.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::ConnectionAborted | io::ErrorKind::ConnectionReset
                ) =>
            {
                continue;
            }
            // Accepting again at once would fail the same way until whatever
            // ran out frees up.
            Err(_) => {
                tokio::select! {
                    () = tokio::time::sleep(ACCEPT_RETRY_DELAY) => continue,
                    () = &mut stop => break,
                }
            }
        };
        let routes = routes.clone();
        connections.spawn(async move {
            let service = service_fn(move |request| {
                let routes = routes.clone();
                async move { Ok::<_, Infallible>(routes.respond(request).await) }
            });
            // hyper's 30 second header timeout needs a timer to run on: without
            // one, a client that never finishes its header holds the
            // connection for good. A client that hangs up mid-response is no
            // error of the indexer's.
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
    connections.shutdown().await;
    Ok(())
}

fn text(
    status: StatusCode,
    content_type: &'static str,
    body: impl Into<Bytes>,
) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::new(body.into()));
    *response.status_mut() = status;
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    response
}

fn json(body: &impl Serialize) -> Response<Full<Bytes>> {
    text(
        StatusCode::OK,
        "application/json; charset=utf-8",
        serde_json::to_vec(body).unwrap_or_default(),
    )
}

/// What Express's `sendStatus(200)` sent.
fn ok() -> Response<Full<Bytes>> {
    text(StatusCode::OK, "text/plain; charset=utf-8", "OK")
}

impl Routes {
    async fn respond(&self, request: Request<Incoming>) -> Response<Full<Bytes>> {
        let path = request.uri().path();
        let is_console = path_under(path, "/console") || path_under(path, "/metrics");
        let origin = request.headers().get(ORIGIN).cloned();
        let mut response = if is_console && request.method() == Method::OPTIONS {
            ok()
        } else {
            match (request.method(), path) {
                // What an orchestrator, Kubernetes for one, checks the indexer
                // is up with.
                (&Method::GET, "/healthz") => ok(),
                (&Method::GET, "/console/state") => json(&self.console_state()),
                (&Method::POST, "/console/syncCache") => json(&self.sync_cache().await),
                (&Method::GET, "/metrics") => text(
                    StatusCode::OK,
                    metrics::CONTENT_TYPE,
                    self.readings.render_metrics().await,
                ),
                (&Method::GET, "/metrics/runtime") => text(
                    StatusCode::OK,
                    metrics::CONTENT_TYPE,
                    self.readings.render_runtime_metrics().await,
                ),
                _ => text(
                    StatusCode::NOT_FOUND,
                    "text/plain; charset=utf-8",
                    "Not Found",
                ),
            }
        };
        if is_console {
            let headers = response.headers_mut();
            if let Some(origin) = origin.filter(|origin| {
                origin == PROD_ENVIO_APP_URL || origin == self.envio_app_url.as_str()
            }) {
                headers.insert(ACCESS_CONTROL_ALLOW_ORIGIN, origin);
            }
            headers.insert(
                ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
            );
            headers.insert(
                ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Origin, X-Requested-With, Content-Type, Accept"),
            );
        }
        response
    }

    fn console_state(&self) -> ConsoleState {
        if !self.is_development_mode {
            return ConsoleState::Disabled;
        }
        match self.readings.console() {
            None => ConsoleState::Initializing,
            Some(ConsoleRun {
                start_time,
                rollback_enabled,
                chains,
            }) => ConsoleState::Active {
                envio_version: VERSION,
                chains: chains.iter().map(ConsoleChain::from).collect(),
                indexer_start_time: IsoDate(start_time),
                is_pre_registering_dynamic_contracts: false,
                rollback_on_reorg: rollback_enabled,
            },
        }
    }

    /// `false` for a disabled console, and for a dump that couldn't be made:
    /// left unanswered, the request would stay open for as long as the
    /// indexer runs.
    async fn sync_cache(&self) -> bool {
        if !self.is_development_mode {
            return false;
        }
        let dumping = {
            let mut in_flight = self.dumping.lock();
            match &*in_flight {
                Some(dumping) => dumping.clone(),
                None => {
                    let dumping = (self.dump_effect_cache)().shared();
                    *in_flight = Some(dumping.clone());
                    dumping
                }
            }
        };
        let result = dumping.clone().await;
        // The first to finish clears the way for a later request's own dump.
        {
            let mut in_flight = self.dumping.lock();
            if in_flight
                .as_ref()
                .is_some_and(|current| current.ptr_eq(&dumping))
            {
                *in_flight = None;
            }
        }
        result.is_ok()
    }
}

/// `path` is `prefix` or a path beneath it, as Express mounts middleware.
fn path_under(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// The console's state, in the shape RACE and the hosted console read: new
/// metric fields stay off it.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum ConsoleState {
    Disabled,
    Initializing,
    #[serde(rename_all = "camelCase")]
    Active {
        envio_version: &'static str,
        chains: Vec<ConsoleChain>,
        indexer_start_time: IsoDate,
        /// The console expects the field, though nothing sets it any more.
        is_pre_registering_dynamic_contracts: bool,
        rollback_on_reorg: bool,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleChain {
    chain_id: i64,
    powered_by_hyper_sync: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_event_block_number: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    latest_processed_block: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp_caught_up_to_head_or_endblock: Option<IsoDate>,
    #[serde(serialize_with = "js_number")]
    num_events_processed: f64,
    latest_fetched_block_number: i64,
    /// The known height, under the name older consumers read.
    current_block_height: i64,
    /// Nothing counts it; the field stays for the consumers above.
    num_batches_fetched: u32,
    start_block: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    end_block: Option<i64>,
    num_addresses: i64,
}

impl From<&ChainMetrics> for ConsoleChain {
    fn from(chain: &ChainMetrics) -> Self {
        ConsoleChain {
            chain_id: chain.chain_id,
            powered_by_hyper_sync: chain.powered_by_hyper_sync,
            first_event_block_number: chain.first_event_block_number,
            latest_processed_block: chain.latest_processed_block(),
            timestamp_caught_up_to_head_or_endblock: chain.ready_at.map(IsoDate),
            num_events_processed: chain.num_events_processed,
            latest_fetched_block_number: chain.latest_fetched_block_number(),
            current_block_height: chain.known_height(),
            num_batches_fetched: 0,
            start_block: chain.start_block,
            end_block: chain.end_block,
            num_addresses: chain.num_addresses,
        }
    }
}

/// Milliseconds since the epoch, serialized as JavaScript's `toISOString`.
struct IsoDate(f64);

impl Serialize for IsoDate {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let millis = crate::js_number::exact_integer(self.0.trunc()).unwrap_or(0);
        let date = chrono::DateTime::from_timestamp_millis(millis).unwrap_or_default();
        serializer.serialize_str(&date.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
    }
}

/// A count as JavaScript serializes it: integral without a fraction.
#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's `serialize_with` passes the field by reference"
)]
fn js_number<S: Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    match crate::js_number::exact_integer(*value) {
        Some(integer) => serializer.serialize_i64(integer),
        None => serializer.serialize_f64(*value),
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "http_final_invariant_tests.rs"]
mod final_invariant_tests;

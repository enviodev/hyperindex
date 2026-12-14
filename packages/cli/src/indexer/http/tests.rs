use std::sync::atomic::{AtomicUsize, Ordering};

use pretty_assertions::assert_eq;
use serde_json::json;

use super::*;
use crate::clock::SystemClock;
use crate::indexer::config::StartupConfig;
use crate::indexer::metrics::{RuntimeSample, Snapshot, WorkerReport};
use crate::indexer::runtime::ChainProgress;

fn config() -> StartupConfig {
    StartupConfig::from_public_json(
        &json!({
            "name": "indexer",
            "storage": {"postgres": true, "clickhouse": false},
            "evm": {
                "contracts": {"Gravatar": {"abi": []}},
                "chains": [{"name": "1", "id": 1, "startBlock": 100, "endBlock": 500,
                            "hypersync": "https://1.hypersync.xyz"}]
            }
        })
        .to_string(),
    )
    .unwrap()
}

fn resumed() -> ChainProgress {
    ChainProgress {
        id: 1,
        start_block: 100,
        end_block: Some(500),
        max_reorg_depth: 200,
        progress_block_number: 300,
        progress_block_time: None,
        num_events_processed: 42.,
        first_event_block_number: Some(150),
        ready_at: None,
        source_block_number: 900,
        checkpoint_id: napi::bindgen_prelude::BigInt::from(0u64),
    }
}

struct Server {
    url: String,
    readings: Arc<Readings>,
    routes: Arc<Routes>,
    dumps: Arc<AtomicUsize>,
    /// Each permit lets one effect cache dump finish.
    dump_gate: Arc<tokio::sync::Semaphore>,
    stop: tokio::sync::oneshot::Sender<()>,
    serving: tokio::task::JoinHandle<io::Result<()>>,
}

fn server(is_development_mode: bool) -> Server {
    let readings = Readings::new();
    let dumps = Arc::new(AtomicUsize::new(0));
    let counted = dumps.clone();
    let dump_gate = Arc::new(tokio::sync::Semaphore::new(0));
    let gate = dump_gate.clone();
    let routes = Arc::new(Routes {
        readings: readings.clone(),
        is_development_mode,
        envio_app_url: "http://localhost:3000".to_string(),
        dump_effect_cache: Arc::new(move || {
            counted.fetch_add(1, Ordering::SeqCst);
            let gate = gate.clone();
            Box::pin(async move {
                if let Ok(permit) = gate.acquire().await {
                    permit.forget();
                }
                Ok(())
            })
        }),
        dumping: Mutex::default(),
    });
    let listener = bind(0).unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let serving = tokio::spawn(serve(listener, routes.clone(), async {
        let _ = stopped.await;
    }));
    Server {
        url,
        readings,
        routes,
        dumps,
        dump_gate,
        stop,
        serving,
    }
}

async fn get(url: &str) -> (u16, String) {
    let response = reqwest::get(url).await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

#[tokio::test]
async fn answers_health_and_unknown_paths() {
    let server = server(false);
    assert_eq!(
        (
            get(&format!("{}/healthz", server.url)).await,
            get(&format!("{}/nothing", server.url)).await.0,
        ),
        ((200, "OK".to_string()), 404)
    );
}

// A stopped server answers nothing more, on a connection a client keeps open
// as much as on a new one.
#[tokio::test]
async fn stops_answering_on_connections_already_open() {
    let server = server(false);
    let client = reqwest::Client::new();
    let healthz = format!("{}/healthz", server.url);
    let before = client.get(&healthz).send().await.unwrap().status().as_u16();
    let _ = server.stop.send(());
    server.serving.await.unwrap().unwrap();
    let after = client
        .get(&healthz)
        .send()
        .await
        .map(|response| response.status().as_u16());
    assert_eq!(
        (before, after.is_err()),
        (200, true),
        "after the stop: {after:?}"
    );
}

#[tokio::test]
async fn allows_the_console_origin_and_no_other() {
    let server = server(false);
    let client = reqwest::Client::new();
    let preflight = |origin: &'static str| {
        let request = client
            .request(
                reqwest::Method::OPTIONS,
                format!("{}/console/state", server.url),
            )
            .header("Origin", origin);
        async move {
            let response = request.send().await.unwrap();
            let header = |name: &str| {
                response
                    .headers()
                    .get(name)
                    .map(|value| value.to_str().unwrap().to_string())
            };
            (
                response.status().as_u16(),
                header("access-control-allow-origin"),
                header("access-control-allow-methods"),
                header("access-control-allow-headers"),
            )
        }
    };
    let methods = Some("GET, POST, PUT, DELETE, OPTIONS".to_string());
    let headers = Some("Origin, X-Requested-With, Content-Type, Accept".to_string());
    assert_eq!(
        [
            preflight("https://envio.dev").await,
            preflight("http://localhost:3000").await,
            preflight("https://elsewhere.example").await,
        ],
        [
            (
                200,
                Some("https://envio.dev".to_string()),
                methods.clone(),
                headers.clone()
            ),
            (
                200,
                Some("http://localhost:3000".to_string()),
                methods.clone(),
                headers.clone()
            ),
            (200, None, methods, headers),
        ]
    );
}

#[tokio::test]
async fn serves_the_console_state_in_the_shape_its_consumers_read() {
    let disabled = server(false);
    let dev = server(true);
    let initializing = get(&format!("{}/console/state", dev.url)).await.1;
    dev.readings
        .start_supervising(&config(), &[resumed()], Arc::new(SystemClock::new()), 100.);
    let chain = dev.readings.displayed_chains().remove(0);
    dev.readings
        .add_worker_report(
            "1".to_string(),
            WorkerReport {
                snapshot: Snapshot {
                    chains: vec![ChainMetrics {
                        ready_at: Some(1700000000123.),
                        ..chain
                    }],
                    rollback_enabled: true,
                    ..Snapshot::default()
                },
                runtime: RuntimeSample::default(),
            },
        )
        .unwrap();
    let start_time = dev.readings.start_time().unwrap();
    let active: serde_json::Value =
        serde_json::from_str(&get(&format!("{}/console/state", dev.url)).await.1).unwrap();
    assert_eq!(
        (
            get(&format!("{}/console/state", disabled.url)).await.1,
            initializing,
            active,
        ),
        (
            r#"{"status":"disabled"}"#.to_string(),
            r#"{"status":"initializing"}"#.to_string(),
            json!({
                "status": "active",
                "envioVersion": VERSION,
                "chains": [{
                    "chainId": 1,
                    "poweredByHyperSync": true,
                    "firstEventBlockNumber": 150,
                    "latestProcessedBlock": 300,
                    "timestampCaughtUpToHeadOrEndblock": "2023-11-14T22:13:20.123Z",
                    "numEventsProcessed": 42,
                    "latestFetchedBlockNumber": 300,
                    "currentBlockHeight": 900,
                    "numBatchesFetched": 0,
                    "startBlock": 100,
                    "endBlock": 500,
                    "numAddresses": 0,
                }],
                "indexerStartTime": chrono::DateTime::from_timestamp_millis(
                    crate::js_number::exact_integer(start_time.trunc()).unwrap()
                )
                .unwrap()
                .to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
                "isPreRegisteringDynamicContracts": false,
                "rollbackOnReorg": true,
            }),
        )
    );
}

#[tokio::test]
async fn dumps_once_for_requests_that_overlap_and_again_for_a_later_one() {
    let disabled = server(false);
    let dev = server(true);
    // Both requests have joined the dump before the gate lets it finish:
    // `join!` polls each in turn before the third opens the gate.
    let (first, second, ()) =
        tokio::join!(dev.routes.sync_cache(), dev.routes.sync_cache(), async {
            dev.dump_gate.add_permits(1);
        });
    dev.dump_gate.add_permits(1);
    let later = dev.routes.sync_cache().await;
    dev.dump_gate.add_permits(1);
    let client = reqwest::Client::new();
    let sync = |url: &str| {
        let request = client.post(format!("{url}/console/syncCache"));
        async move { request.send().await.unwrap().text().await.unwrap() }
    };
    let served = [sync(&dev.url).await, sync(&disabled.url).await];
    assert_eq!(
        (
            [first, second, later],
            served,
            dev.dumps.load(Ordering::SeqCst),
            disabled.dumps.load(Ordering::SeqCst),
        ),
        (
            [true, true, true],
            ["true", "false"].map(String::from),
            3,
            0
        )
    );
}

// A client that never finishes its request header is let go, as Node's
// server did, rather than holding a connection for good. On paused time,
// the 30 seconds pass at once.
#[tokio::test(start_paused = true)]
#[expect(
    clippy::disallowed_methods,
    reason = "bounds the test on tokio's paused clock, which the server's timer runs on"
)]
async fn lets_go_of_a_connection_that_never_finishes_its_header() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = server(false);
    let mut stream = tokio::net::TcpStream::connect(server.url.trim_start_matches("http://"))
        .await
        .unwrap();
    stream
        .write_all(b"GET /healthz HTTP/1.1\r\nHost: indexer\r\n")
        .await
        .unwrap();
    let mut answered = Vec::new();
    let closed = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        stream.read_to_end(&mut answered),
    )
    .await;
    // hyper closes the connection without an answer.
    assert_eq!((closed.is_ok(), answered), (true, Vec::new()));
}

#[tokio::test]
async fn serves_only_the_indexer_info_before_any_worker_reports() {
    let server = server(false);
    server
        .readings
        .start_supervising(&config(), &[resumed()], Arc::new(SystemClock::new()), 100.);
    let response = reqwest::get(format!("{}/metrics", server.url))
        .await
        .unwrap();
    let content_type = response.headers()[CONTENT_TYPE.as_str()]
        .to_str()
        .unwrap()
        .to_string();
    assert_eq!(
        (content_type, response.text().await.unwrap()),
        (metrics::CONTENT_TYPE.to_string(), metrics::render(None))
    );
}

#[test]
fn names_the_next_step_for_a_port_already_in_use() {
    let taken = bind(0).unwrap();
    let port = taken.local_addr().unwrap().port();
    assert_eq!(
        bind(port).err(),
        Some(format!(
            "Port {port} is already in use. To fix this either:\n  \
             1. Kill the process using the port: lsof -ti :{port} | xargs kill -9\n  \
             2. Use a different port by setting the ENVIO_INDEXER_PORT environment variable: \
             ENVIO_INDEXER_PORT=9899 envio start"
        ))
    );
}

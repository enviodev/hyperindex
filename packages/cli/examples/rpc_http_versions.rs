// Compares HTTP/1.1 with HTTP/2 against an RPC provider, the way an RPC
// source reads blocks: many `eth_getBlockByNumber` calls in flight at once.
//
// Run: `cargo run --release --example rpc_http_versions -- <mode> <rpc url> [full-blocks]`,
// for HyperRPC `https://1.rpc.hypersync.xyz/$ENVIO_API_TOKEN`. Unset
// `HTTPS_PROXY` to measure the provider rather than a proxy. `full-blocks`
// reads every block with its transactions instead of the header alone.
//
// Modes:
// - `connections`: 80 in flight over an HTTP/1.1 pool, then over 1, 4 and 16
//   HTTP/2 connections.
// - `in-flight`: one fresh client per point, 8 to 80 in flight, per protocol:
//   where extra in-flight requests stop adding throughput.
// - `stalls`: 60 s at 80 in flight per protocol, grouping every request that
//   took over 1 s, to tell a stall of the whole provider from a slow request.
use futures_util::stream::{self, StreamExt};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
enum Protocol {
    Http1,
    Http2,
}

impl Protocol {
    fn name(self) -> &'static str {
        match self {
            Protocol::Http1 => "HTTP/1.1",
            Protocol::Http2 => "HTTP/2",
        }
    }

    /// One client holds one HTTP/2 connection per host, or a pool of
    /// HTTP/1.1 connections.
    fn client(self) -> reqwest::Client {
        let builder = reqwest::Client::builder().timeout(Duration::from_secs(30));
        match self {
            Protocol::Http1 => builder.http1_only(),
            Protocol::Http2 => builder.http2_prior_knowledge(),
        }
        .build()
        .unwrap()
    }
}

struct Bench {
    url: String,
    full_blocks: bool,
    next_block: AtomicU64,
}

struct Summary {
    requests_per_second: f64,
    p50_millis: f64,
    p99_millis: f64,
}

impl std::fmt::Display for Summary {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{:6.0} req/s  p50 {:4.0} ms  p99 {:5.0} ms",
            self.requests_per_second, self.p50_millis, self.p99_millis
        )
    }
}

impl Bench {
    /// Reads a block no earlier call read, so no answer comes from a cache.
    async fn read_block(&self, client: &reqwest::Client) -> bool {
        let block = self.next_block.fetch_add(1, Ordering::Relaxed);
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "eth_getBlockByNumber",
            "params": [format!("0x{block:x}"), self.full_blocks],
        });
        match client.post(&self.url).json(&body).send().await {
            Ok(response) => response.bytes().await.is_ok(),
            Err(_) => false,
        }
    }

    /// `requests` reads with `in_flight` at once, spread round robin over
    /// `clients`.
    async fn run(&self, clients: &[reqwest::Client], requests: usize, in_flight: usize) -> Summary {
        let started = Instant::now();
        let mut millis: Vec<f64> = stream::iter(0..requests)
            .map(|i| async move {
                let request_started = Instant::now();
                self.read_block(&clients[i % clients.len()]).await;
                request_started.elapsed().as_secs_f64() * 1000.0
            })
            .buffer_unordered(in_flight)
            .collect()
            .await;
        millis.sort_by(f64::total_cmp);
        Summary {
            requests_per_second: requests as f64 / started.elapsed().as_secs_f64(),
            p50_millis: millis[millis.len() / 2],
            p99_millis: millis[millis.len() * 99 / 100],
        }
    }

    /// Opens every connection before the clock starts.
    async fn warmed(
        &self,
        clients: Vec<reqwest::Client>,
        in_flight: usize,
    ) -> Vec<reqwest::Client> {
        self.run(&clients, in_flight, in_flight).await;
        clients
    }

    async fn connections(&self) {
        for round in 1..=3 {
            let http1 = self.warmed(vec![Protocol::Http1.client()], 80).await;
            println!(
                "round {round} HTTP/1.1 pool:        {}",
                self.run(&http1, 2000, 80).await
            );
            for connections in [1, 4, 16] {
                let http2 = self
                    .warmed(
                        (0..connections).map(|_| Protocol::Http2.client()).collect(),
                        80,
                    )
                    .await;
                println!(
                    "round {round} HTTP/2 x{connections:2} connections: {}",
                    self.run(&http2, 2000, 80).await
                );
            }
        }
    }

    async fn in_flight(&self) {
        for in_flight in [8, 16, 24, 32, 48, 80] {
            for protocol in [Protocol::Http1, Protocol::Http2] {
                let client = self.warmed(vec![protocol.client()], in_flight).await;
                let requests = (in_flight * 40).max(400);
                println!(
                    "{:8} {in_flight:2} in flight: {}",
                    protocol.name(),
                    self.run(&client, requests, in_flight).await
                );
            }
        }
    }

    async fn stalls(self: &Arc<Self>) {
        const SLOW: Duration = Duration::from_secs(1);
        for protocol in [Protocol::Http1, Protocol::Http2] {
            let client = self.warmed(vec![protocol.client()], 80).await.remove(0);
            let started = Instant::now();
            let finished = Arc::new(AtomicU64::new(0));
            let slow = Arc::new(Mutex::new(Vec::new()));
            let workers: Vec<_> = (0..80)
                .map(|_| {
                    let (bench, client, finished, slow) =
                        (self.clone(), client.clone(), finished.clone(), slow.clone());
                    tokio::spawn(async move {
                        while started.elapsed() < Duration::from_secs(60) {
                            let sent = started.elapsed();
                            let answered = bench.read_block(&client).await;
                            let done = started.elapsed();
                            finished.fetch_add(1, Ordering::Relaxed);
                            if done - sent > SLOW || !answered {
                                slow.lock().unwrap().push((sent, done, answered));
                            }
                        }
                    })
                })
                .collect();
            for worker in workers {
                worker.await.unwrap();
            }
            let mut slow = slow.lock().unwrap().clone();
            slow.sort_by_key(|(sent, _, _)| *sent);
            println!(
                "{}: {} requests in 60 s, {} over 1 s or failed",
                protocol.name(),
                finished.load(Ordering::Relaxed),
                slow.len()
            );
            // A stall: slow requests sent within a second of the one before.
            let mut stalls: Vec<(Duration, Duration, usize, usize)> = Vec::new();
            for (sent, done, answered) in slow {
                match stalls.last_mut() {
                    Some(stall) if sent - stall.0 < SLOW => {
                        stall.1 = stall.1.max(done);
                        stall.2 += 1;
                        stall.3 += usize::from(!answered);
                    }
                    _ => stalls.push((sent, done, 1, usize::from(!answered))),
                }
            }
            for (from, to, requests, failed) in stalls {
                println!(
                    "  stall {:5.1}s to {:5.1}s: {requests} requests over 1 s, {failed} failed",
                    from.as_secs_f64(),
                    to.as_secs_f64()
                );
            }
        }
    }
}

#[tokio::main(flavor = "multi_thread", worker_threads = 4)]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let usage = "usage: rpc_http_versions <connections|in-flight|stalls> <rpc url> [full-blocks]";
    let (Some(mode), Some(url)) = (args.first(), args.get(1)) else {
        eprintln!("{usage}");
        return;
    };
    let bench = Arc::new(Bench {
        url: url.clone(),
        full_blocks: args.get(2).is_some_and(|flag| flag == "full-blocks"),
        next_block: AtomicU64::new(19_200_000),
    });
    match mode.as_str() {
        "connections" => bench.connections().await,
        "in-flight" => bench.in_flight().await,
        "stalls" => bench.stalls().await,
        _ => eprintln!("{usage}"),
    }
}

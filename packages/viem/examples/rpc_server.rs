//! A JSON-RPC server for the client benchmarks (`bench/client.mjs`): every
//! reply is precomputed, and a request costs a few microseconds, so the
//! client under test is the bottleneck. Prints its port, then serves on one
//! thread (or as many as the first argument says) until killed.
//!
//!   cargo run --release --example rpc_server [threads]

use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::{Request, Response};
use serde_json::value::RawValue;
use std::fmt::Write as _;
use std::io::Write as _;
use std::sync::Arc;

const MULTICALL3: &str = "0xca11bde05977b3631167028862be2a173976ca11";
/// An `eth_call` to this address reverts with `Error("not allowed")`.
const REVERTS: &str = "0x000000000000000000000000000000000000dead";
/// An `eth_call` to this address answers `0x`, as one to an account without code.
const NO_CODE: &str = "0x000000000000000000000000000000000000c0de";
/// The transaction of this hash is not found.
const UNKNOWN_HASH: &str = "0x00000000000000000000000000000000000000000000000000000000000000ff";
const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/// Deterministic hex, so runs see the same replies.
struct Hex(u64);
impl Hex {
    fn digits(&mut self, count: usize) -> String {
        let mut out = String::with_capacity(count + 2);
        out.push_str("0x");
        for _ in 0..count {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            out.push(char::from(
                b"0123456789abcdef"[usize::try_from(self.0 % 16).expect("< 16")],
            ));
        }
        out
    }
}

struct Replies {
    words: Vec<String>,
    transactions: Vec<String>,
    block_full: String,
    block_hashes: String,
    receipt: String,
    logs: String,
}

fn transaction(hex: &mut Hex, block_hash: &str) -> String {
    format!(
        r#"{{"blockHash":"{block_hash}","blockNumber":"0x1312d00","from":"{}","gas":"0x5208","gasPrice":"0x4a817c800","maxFeePerGas":"0x4a817c800","maxPriorityFeePerGas":"0x3b9aca00","hash":"{}","input":"{}","nonce":"0x1","to":"{}","transactionIndex":"0x1","value":"0xde0b6b3a7640000","type":"0x2","accessList":[],"chainId":"0x1","v":"0x1","r":"{}","s":"{}","yParity":"0x1"}}"#,
        hex.digits(40),
        hex.digits(64),
        hex.digits(200),
        hex.digits(40),
        hex.digits(64),
        hex.digits(64)
    )
}

fn log(hex: &mut Hex, index: usize, block_hash: &str, transaction_hash: &str) -> String {
    format!(
        r#"{{"address":"{}","blockHash":"{block_hash}","blockNumber":"0x1312d00","data":"{}","logIndex":"0x{index:x}","removed":false,"topics":["{TRANSFER}","0x000000000000000000000000{}","0x000000000000000000000000{}"],"transactionHash":"{transaction_hash}","transactionIndex":"0x1"}}"#,
        hex.digits(40),
        hex.digits(64),
        &hex.digits(40)[2..],
        &hex.digits(40)[2..]
    )
}

fn replies() -> Replies {
    let mut hex = Hex(0x9e37_79b9_7f4a_7c15);
    let block_hash = hex.digits(64);
    let transactions: Vec<String> = (0..150)
        .map(|_| transaction(&mut hex, &block_hash))
        .collect();
    let hashes: Vec<String> = transactions
        .iter()
        .map(|tx| {
            let at = tx.find(r#""hash":""#).expect("a hash") + 8;
            format!("\"{}\"", &tx[at..at + 66])
        })
        .collect();
    let header = format!(
        r#""number":"0x1312d00","hash":"{block_hash}","parentHash":"{}","nonce":"0x0000000000000000","sha3Uncles":"{}","logsBloom":"{}","transactionsRoot":"{}","stateRoot":"{}","receiptsRoot":"{}","miner":"{}","difficulty":"0x0","totalDifficulty":"0x0","extraData":"0x","size":"0x1d4c0","gasLimit":"0x1c9c380","gasUsed":"0xe4e1c0","timestamp":"0x65000000","baseFeePerGas":"0x3b9aca00","uncles":[]"#,
        hex.digits(64),
        hex.digits(64),
        hex.digits(512),
        hex.digits(64),
        hex.digits(64),
        hex.digits(64),
        hex.digits(40)
    );
    let transaction_hash = hex.digits(64);
    let receipt_logs: Vec<String> = (0..4)
        .map(|i| log(&mut hex, i, &block_hash, &transaction_hash))
        .collect();
    let receipt = format!(
        r#"{{"blockHash":"{block_hash}","blockNumber":"0x1312d00","contractAddress":null,"cumulativeGasUsed":"0x1c9c38","effectiveGasPrice":"0x4a817c800","from":"{}","gasUsed":"0x5208","logs":[{}],"logsBloom":"{}","status":"0x1","to":"{}","transactionHash":"{transaction_hash}","transactionIndex":"0x1","type":"0x2"}}"#,
        hex.digits(40),
        receipt_logs.join(","),
        hex.digits(512),
        hex.digits(40)
    );
    let logs: Vec<String> = (0..1000)
        .map(|i| log(&mut hex, i, &block_hash, &transaction_hash))
        .collect();
    Replies {
        words: (0..4096)
            .map(|_| format!("\"{}\"", hex.digits(64)))
            .collect(),
        block_full: format!(
            r#"{{{header},"transactions":[{}]}}"#,
            transactions.join(",")
        ),
        block_hashes: format!(r#"{{{header},"transactions":[{}]}}"#, hashes.join(",")),
        transactions,
        receipt,
        logs: format!("[{}]", logs.join(",")),
    }
}

#[derive(serde::Deserialize)]
struct Call<'a> {
    #[serde(borrow)]
    id: &'a RawValue,
    #[serde(borrow)]
    method: &'a str,
    #[serde(borrow)]
    params: Option<Vec<&'a RawValue>>,
}

#[derive(serde::Deserialize)]
struct CallObject<'a> {
    #[serde(borrow)]
    to: Option<&'a str>,
    #[serde(borrow)]
    data: Option<&'a str>,
}

/// aggregate3's result for `data`'s calls: each succeeds with one word.
fn aggregate3(data: &str, replies: &Replies, out: &mut String) {
    // selector (8 digits) and the array's offset (64), then its length.
    let count = data
        .get(74..138)
        .and_then(|n| usize::from_str_radix(n, 16).ok())
        .unwrap_or(0);
    out.push_str("\"0x");
    let word = |out: &mut String, value: usize| {
        let _ = write!(out, "{value:064x}");
    };
    word(out, 0x20);
    word(out, count);
    for i in 0..count {
        word(out, count * 32 + i * 128);
    }
    for i in 0..count {
        word(out, 1);
        word(out, 0x40);
        word(out, 0x20);
        out.push_str(&replies.words[i % replies.words.len()][3..67]);
    }
    out.push('"');
}

fn answer(call: &Call<'_>, turn: usize, replies: &Replies, out: &mut String) {
    out.push_str(r#"{"jsonrpc":"2.0","id":"#);
    out.push_str(call.id.get());
    let params = call.params.as_deref().unwrap_or(&[]);
    let object = (call.method == "eth_call")
        .then(|| params.first())
        .flatten()
        .and_then(|p| serde_json::from_str::<CallObject<'_>>(p.get()).ok());
    if object
        .as_ref()
        .and_then(|o| o.to)
        .is_some_and(|to| to.eq_ignore_ascii_case(REVERTS))
    {
        // Error(string) of "not allowed", as a node reports a revert.
        out.push_str(concat!(
            r#","error":{"code":3,"message":"execution reverted: not allowed","data":"0x08c379a0"#,
            "0000000000000000000000000000000000000000000000000000000000000020",
            "000000000000000000000000000000000000000000000000000000000000000b",
            "6e6f7420616c6c6f776564000000000000000000000000000000000000000000",
            r#""}}"#,
        ));
        return;
    }
    out.push_str(r#","result":"#);
    match call.method {
        "eth_call" => match object {
            Some(CallObject { to: Some(to), .. }) if to.eq_ignore_ascii_case(NO_CODE) => {
                out.push_str(r#""0x""#)
            }
            Some(CallObject {
                to: Some(to),
                data: Some(data),
            }) if to.eq_ignore_ascii_case(MULTICALL3) => aggregate3(data, replies, out),
            _ => out.push_str(&replies.words[turn % replies.words.len()]),
        },
        "eth_getTransactionByHash" => {
            if params
                .first()
                .is_some_and(|p| p.get().trim_matches('"') == UNKNOWN_HASH)
            {
                out.push_str("null");
            } else {
                out.push_str(&replies.transactions[turn % replies.transactions.len()]);
            }
        }
        "eth_getBlockByNumber" | "eth_getBlockByHash" => {
            let full = params.get(1).is_some_and(|p| p.get() == "true");
            out.push_str(if full {
                &replies.block_full
            } else {
                &replies.block_hashes
            });
        }
        "eth_getTransactionReceipt" => out.push_str(&replies.receipt),
        "eth_getLogs" | "eth_getFilterLogs" | "eth_getFilterChanges" => out.push_str(&replies.logs),
        "eth_newFilter" => out.push_str("\"0x1\""),
        "eth_chainId" | "eth_getBalance" => out.push_str("\"0x1\""),
        "eth_blockNumber" => out.push_str("\"0x1312d00\""),
        _ => out.push_str("null"),
    }
    out.push('}');
}

async fn serve(
    request: Request<Incoming>,
    replies: Arc<Replies>,
    turn: Arc<std::sync::atomic::AtomicUsize>,
) -> Result<Response<Full<Bytes>>, hyper::Error> {
    let body = request.into_body().collect().await?.to_bytes();
    let turn = turn.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut out = String::new();
    if body.first() == Some(&b'[') {
        let calls: Vec<Call<'_>> = serde_json::from_slice(&body).unwrap_or_default();
        out.push('[');
        for (i, call) in calls.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            answer(call, turn + i, &replies, &mut out);
        }
        out.push(']');
    } else if let Ok(call) = serde_json::from_slice::<Call<'_>>(&body) {
        answer(&call, turn, &replies, &mut out);
    }
    Ok(Response::builder()
        .header("content-type", "application/json")
        .body(Full::new(Bytes::from(out)))
        .expect("a valid response"))
}

fn main() {
    let threads: usize = std::env::args()
        .nth(1)
        .and_then(|n| n.parse().ok())
        .unwrap_or(1);
    let replies = Arc::new(replies());
    let turn = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a port");
    listener.set_nonblocking(true).expect("nonblocking");
    println!("{}", listener.local_addr().expect("an address").port());
    std::io::stdout().flush().expect("stdout");
    let listener = Arc::new(listener);
    let workers: Vec<_> = (0..threads)
        .map(|_| {
            let (listener, replies, turn) = (
                Arc::clone(&listener),
                Arc::clone(&replies),
                Arc::clone(&turn),
            );
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_io()
                    .build()
                    .expect("a runtime");
                runtime.block_on(async move {
                    let listener = tokio::net::TcpListener::from_std(
                        listener.try_clone().expect("a listener"),
                    )
                    .expect("a tokio listener");
                    loop {
                        let Ok((stream, _)) = listener.accept().await else {
                            continue;
                        };
                        let _ = stream.set_nodelay(true);
                        let (replies, turn) = (Arc::clone(&replies), Arc::clone(&turn));
                        tokio::spawn(async move {
                            let service = hyper::service::service_fn(move |request| {
                                serve(request, Arc::clone(&replies), Arc::clone(&turn))
                            });
                            let _ = hyper::server::conn::http1::Builder::new()
                                .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
                                .await;
                        });
                    }
                });
            })
        })
        .collect();
    for worker in workers {
        let _ = worker.join();
    }
}

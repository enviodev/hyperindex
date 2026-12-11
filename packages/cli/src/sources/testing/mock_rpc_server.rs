//! A local JSON-RPC server for tests of the RPC source: real HTTP, so the
//! client's own stack builds, sends and times every request.
//!
//! A server answers from the calls it expects. A request takes the first
//! expectation of the lowest phase with calls left that matches its method and,
//! when the expectation names them, its params. Within a phase the order is
//! free, which keeps a page's concurrent reads stable. `verify` names every
//! request nothing expected and every expected call that never came.

#![expect(
    clippy::disallowed_methods,
    reason = "real time outside the source layer: a test server answering in real time"
)]

use std::collections::HashMap;
use std::net::TcpListener as StdTcpListener;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::sync::watch;

use crate::sources::testing::mock_http;

pub(crate) type MakeReply = Arc<dyn Fn(&RpcRequest) -> Reply + Send + Sync>;

#[derive(Clone)]
pub(crate) enum Reply {
    Result(Value),
    Error {
        code: i64,
        message: String,
    },
    /// An HTTP answer as it is, whatever its body.
    Raw {
        status: u16,
        headers: Vec<(String, String)>,
        body: String,
    },
    Delayed(Duration, Box<Reply>),
    /// A reply that depends on the request it answers.
    Dynamic(MakeReply),
}

impl Reply {
    pub(crate) fn delayed(millis: u64, reply: Reply) -> Self {
        Reply::Delayed(Duration::from_millis(millis), Box::new(reply))
    }

    pub(crate) fn error(code: i64, message: &str) -> Self {
        Reply::Error {
            code,
            message: message.to_string(),
        }
    }

    pub(crate) fn dynamic(make: impl Fn(&RpcRequest) -> Reply + Send + Sync + 'static) -> Self {
        Reply::Dynamic(Arc::new(make))
    }
}

pub(crate) struct Expectation {
    method: String,
    params: Option<Value>,
    reply: Reply,
    times: usize,
    phase: u32,
}

/// One call of `method`, answered with `reply`.
pub(crate) fn expect(method: &str, reply: Reply) -> Expectation {
    Expectation {
        method: method.to_string(),
        params: None,
        reply,
        times: 1,
        phase: 0,
    }
}

impl Expectation {
    /// Matches only a request carrying exactly these params.
    pub(crate) fn params(self, params: Value) -> Self {
        Self {
            params: Some(params),
            ..self
        }
    }

    pub(crate) fn times(self, times: usize) -> Self {
        Self { times, ..self }
    }

    /// Matches only once every expectation of a lower phase is used up.
    pub(crate) fn phase(self, phase: u32) -> Self {
        Self { phase, ..self }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RpcRequest {
    pub(crate) method: String,
    pub(crate) params: Value,
    /// Lowercased names.
    pub(crate) headers: HashMap<String, String>,
}

impl RpcRequest {
    /// The block number the first param names, as `eth_getBlockByNumber` and
    /// `eth_getBlockReceipts` take it.
    pub(crate) fn first_param(&self) -> String {
        self.params[0].as_str().unwrap_or_default().to_string()
    }
}

struct State {
    expectations: Vec<(Expectation, usize)>,
    transcript: Vec<RpcRequest>,
    failures: Vec<String>,
}

pub(crate) struct MockRpcServer {
    url: String,
    state: Arc<Mutex<State>>,
    shutdown: watch::Sender<bool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl MockRpcServer {
    pub(crate) fn new(expectations: Vec<Expectation>) -> Self {
        let listener = StdTcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State {
            expectations: expectations
                .into_iter()
                .map(|expectation| {
                    let times = expectation.times;
                    (expectation, times)
                })
                .collect(),
            transcript: Vec::new(),
            failures: Vec::new(),
        }));
        let (shutdown, shutdown_rx) = watch::channel(false);
        let thread = std::thread::spawn({
            let state = state.clone();
            move || {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(serve(listener, state, shutdown_rx));
            }
        });
        Self {
            url: format!("http://127.0.0.1:{port}"),
            state,
            shutdown,
            thread: Some(thread),
        }
    }

    pub(crate) fn url(&self) -> String {
        self.url.clone()
    }

    /// Every request received so far, in arrival order.
    pub(crate) fn transcript(&self) -> Vec<RpcRequest> {
        self.state.lock().unwrap().transcript.clone()
    }

    /// The params of every request of `method`, in arrival order.
    pub(crate) fn params_of(&self, method: &str) -> Vec<Value> {
        self.transcript()
            .into_iter()
            .filter(|request| request.method == method)
            .map(|request| request.params)
            .collect()
    }

    /// Panics naming the requests nothing expected and the calls that never
    /// came.
    pub(crate) fn verify(&self) {
        let state = self.state.lock().unwrap();
        let pending: Vec<String> = state
            .expectations
            .iter()
            .filter(|(_, remaining)| *remaining > 0)
            .map(|(expectation, remaining)| format!("{} ({remaining} left)", expectation.method))
            .collect();
        assert!(
            state.failures.is_empty() && pending.is_empty(),
            "unexpected requests: {:?}; calls that never came: {pending:?}",
            state.failures
        );
    }
}

impl Drop for MockRpcServer {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

async fn serve(
    listener: StdTcpListener,
    state: Arc<Mutex<State>>,
    shutdown: watch::Receiver<bool>,
) {
    let listener = tokio::net::TcpListener::from_std(listener).unwrap();
    loop {
        let mut stop = shutdown.clone();
        tokio::select! {
            _ = stop.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { break };
                let state = state.clone();
                tokio::spawn(async move {
                    let _ = handle_connection(stream, state).await;
                });
            }
        }
    }
}

fn parse(request: &mock_http::Request) -> Option<RpcRequest> {
    let body: Value = serde_json::from_slice(&request.body).ok()?;
    let headers = request
        .head
        .split("\r\n")
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_lowercase(), value.trim().to_string()))
        .collect();
    Some(RpcRequest {
        method: body["method"].as_str()?.to_string(),
        params: body["params"].clone(),
        headers,
    })
}

/// The reply of the expectation `request` takes, if one matches.
fn take_reply(state: &Mutex<State>, request: RpcRequest) -> Option<Reply> {
    let mut state = state.lock().unwrap();
    let phase = state
        .expectations
        .iter()
        .filter(|(_, remaining)| *remaining > 0)
        .map(|(expectation, _)| expectation.phase)
        .min();
    let matched = state
        .expectations
        .iter_mut()
        .find(|(expectation, remaining)| {
            *remaining > 0
                && Some(expectation.phase) == phase
                && expectation.method == request.method
                && expectation
                    .params
                    .as_ref()
                    .is_none_or(|params| *params == request.params)
        });
    let reply = match matched {
        Some((expectation, remaining)) => {
            *remaining -= 1;
            Some(expectation.reply.clone())
        }
        None => {
            state
                .failures
                .push(format!("{}({})", request.method, request.params));
            None
        }
    };
    state.transcript.push(request);
    reply
}

async fn handle_connection(mut stream: TcpStream, state: Arc<Mutex<State>>) -> std::io::Result<()> {
    let mut buffered = Vec::new();
    while let Some(http_request) = mock_http::read_request(&mut stream, &mut buffered).await? {
        let Some(request) = parse(&http_request) else {
            mock_http::write_response(&mut stream, 400, &[], b"not a JSON-RPC request").await?;
            continue;
        };
        let id =
            serde_json::from_slice::<Value>(&http_request.body).unwrap_or_default()["id"].clone();
        let mut reply = match take_reply(&state, request.clone()) {
            Some(reply) => reply,
            None => {
                mock_http::write_response(&mut stream, 500, &[], b"unexpected request").await?;
                continue;
            }
        };
        let reply = loop {
            match reply {
                Reply::Delayed(delay, next) => {
                    tokio::time::sleep(delay).await;
                    reply = *next;
                }
                Reply::Dynamic(make) => reply = make(&request),
                settled @ (Reply::Result(_) | Reply::Error { .. } | Reply::Raw { .. }) => {
                    break settled
                }
            }
        };
        let (status, headers, body) = match reply {
            Reply::Result(result) => (
                200,
                vec![],
                json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string(),
            ),
            Reply::Error { code, message } => (
                200,
                vec![],
                json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
                    .to_string(),
            ),
            Reply::Raw {
                status,
                headers,
                body,
            } => (status, headers, body),
            Reply::Delayed(..) | Reply::Dynamic(_) => unreachable!("resolved above"),
        };
        let headers: Vec<(&str, &str)> = headers
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        mock_http::write_response(&mut stream, status, &headers, body.as_bytes()).await?;
    }
    Ok(())
}

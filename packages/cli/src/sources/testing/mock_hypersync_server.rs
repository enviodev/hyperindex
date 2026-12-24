//! A local HyperSync server for tests.
//!
//! The query path never touches JS: the Rust `hypersync_client` builds the
//! query, POSTs it, and decodes the response, so nothing on the JS side can
//! observe or fake it. This server sits at the far end of that stack (real
//! HTTP, real wire format), so a test can assert on the query the client
//! actually sent and hand back a page the client actually decodes.
//!
//! Requests are captured as JSON text: a `Json` query verbatim, a Cap'n Proto
//! one re-serialized to the same JSON, so a test reads both the same way.
//! Responses are supplied as JSON row tables and encoded into the response wire
//! format: a packed Cap'n Proto message carrying one Arrow IPC file per table.
//!
//! A Solana chain is served from its blocks alone, in Solana HyperSync's own
//! frame: see `serve_svm_blocks`.

use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::net::TcpListener as StdTcpListener;
use std::str::FromStr;
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use arrow::array::{
    ArrayRef, BinaryBuilder, BooleanBuilder, Int64Builder, RecordBatch, StringBuilder,
    UInt8Builder, UInt64Builder,
};
use arrow::datatypes::{DataType, Field, Schema};
use arrow::ipc::writer::FileWriter;
use hypersync_net_types::Query;
use hypersync_net_types::hypersync_net_types_capnp;
use hypersync_net_types::request::{QueryId, Request as CapnpRequest};
use hypersync_net_types::{BlockField, LogField, TransactionField};
use hypersync_solana_net_types::field_selection::BlockField as SvmBlockField;
use napi_derive::napi;
use serde_json::Value;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio::sync::watch;

use crate::js_number::u64_to_js;
use crate::sources::testing::mock_http;

const QUERY_PATH: &str = "/query/arrow-ipc";
const CAPNP_QUERY_PATH: &str = "/query/arrow-ipc/capnp";
/// Solana HyperSync's query path.
const SVM_QUERY_PATH: &str = "/query/arrow";
const HEIGHT_PATH: &str = "/height";
const HEIGHT_SSE_PATH: &str = "/height/sse";

#[derive(Default)]
struct State {
    height: u64,
    /// Raw JSON bodies POSTed to the query endpoint, oldest first.
    queries: Vec<String>,
    /// The capnp bodies the client had to upload in full because their id
    /// wasn't cached yet, oldest first, as JSON.
    uploads: Vec<String>,
    /// Bodies the client asked to cache, by the id it looks them up with.
    cached_queries: HashMap<QueryId, Query>,
    /// Response specs, one per query. An exhausted queue serves an empty page
    /// covering the queried range, so a test only has to pin the pages it
    /// cares about.
    responses: VecDeque<QueuedResponse>,
    /// HTTP-level replies for `/height`, one per request. An exhausted queue
    /// answers with `height`.
    height_replies: VecDeque<RawReply>,
    /// Rows the server holds the way HyperSync holds a chain: a query no queued
    /// response answers gets the rows its selection matches. See `chain_page`.
    chain: Option<Value>,
    /// The blocks of the Solana chain the server holds, if it serves one.
    svm_blocks: Option<Value>,
    /// One page, encoded ahead of time, answering every query. Serving it costs
    /// the server no encoding, so a benchmark measures only the client.
    fixed_page: Option<FixedPage>,
}

struct FixedPage {
    plain: Arc<[u8]>,
    cached: Arc<[u8]>,
}

/// A HyperSync server bound to a localhost port, ephemeral unless one is given.
#[napi(namespace = "testing")]
pub struct MockHyperSyncServer {
    url: String,
    state: Arc<Mutex<State>>,
    shutdown: watch::Sender<bool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn err(e: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(format!("{e}"))
}

#[napi(namespace = "testing")]
impl MockHyperSyncServer {
    #[napi(factory)]
    pub fn new(height: Option<i64>, port: Option<u32>) -> napi::Result<Self> {
        let port = u16::try_from(port.unwrap_or(0))
            .context("port out of range")
            .map_err(err)?;
        let listener = StdTcpListener::bind(("127.0.0.1", port))
            .context("bind mock hypersync server")
            .map_err(err)?;
        listener
            .set_nonblocking(true)
            .context("set nonblocking")
            .map_err(err)?;
        let port = listener
            .local_addr()
            .context("read local addr")
            .map_err(err)?
            .port();

        let state = Arc::new(Mutex::new(State {
            height: u64::try_from(height.unwrap_or(0)).unwrap_or(0),
            ..Default::default()
        }));
        let (shutdown, shutdown_rx) = watch::channel(false);

        let thread = std::thread::spawn({
            let state = state.clone();
            move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("build mock hypersync runtime");
                rt.block_on(serve(listener, state, shutdown_rx));
            }
        });

        Ok(Self {
            url: format!("http://127.0.0.1:{port}"),
            state,
            shutdown,
            thread: Some(thread),
        })
    }

    #[napi]
    pub fn url(&self) -> String {
        self.url.clone()
    }

    #[napi]
    pub fn set_height(&self, height: i64) {
        self.state.lock().height = u64::try_from(height).unwrap_or(0);
    }

    /// Queue the page the next query is answered with. See `build_page` for the
    /// spec shape.
    #[napi]
    pub fn push_response(&self, spec: String) -> napi::Result<()> {
        let value: Value = serde_json::from_str(&spec)
            .context("parse mock hypersync response spec")
            .map_err(err)?;
        let response = match raw_reply(&value).map_err(err)? {
            Some(reply) => QueuedResponse::Reply(reply),
            None => QueuedResponse::Page(value),
        };
        self.state.lock().responses.push_back(response);
        Ok(())
    }

    /// Queue an HTTP-level reply for the next `/height` request, in the shape
    /// `raw_reply` reads.
    #[napi]
    pub fn push_height_reply(&self, spec: String) -> napi::Result<()> {
        let value: Value = serde_json::from_str(&spec)
            .context("parse mock hypersync height reply")
            .map_err(err)?;
        let reply = raw_reply(&value)
            .map_err(err)?
            .ok_or_else(|| err("a height reply needs a `status`"))?;
        self.state.lock().height_replies.push_back(reply);
        Ok(())
    }

    /// Hold `spec`'s rows as the chain every unqueued query is answered from.
    /// Same shape as a `push_response` spec, minus the page-level fields.
    #[napi]
    pub fn serve_chain(&self, spec: String) -> napi::Result<()> {
        let value: Value = serde_json::from_str(&spec)
            .context("parse mock hypersync chain spec")
            .map_err(err)?;
        self.state.lock().chain = Some(value);
        Ok(())
    }

    /// Serve a Solana chain of `blocks`, rows keyed by its HyperSync's field
    /// names. A slot below the height without a row was skipped.
    #[napi]
    pub fn serve_svm_blocks(&self, blocks: String) -> napi::Result<()> {
        let blocks: Value = serde_json::from_str(&blocks)
            .context("parse mock hypersync Solana blocks")
            .map_err(err)?;
        self.state.lock().svm_blocks = Some(blocks);
        Ok(())
    }

    /// Drain the query bodies received so far, oldest first.
    #[napi]
    pub fn take_queries(&self) -> Vec<String> {
        std::mem::take(&mut self.state.lock().queries)
    }

    /// Drain the capnp query bodies the client had to upload in full, oldest
    /// first. A query answered from its cached id isn't among them.
    #[napi]
    pub fn take_uploads(&self) -> Vec<String> {
        std::mem::take(&mut self.state.lock().uploads)
    }

    #[napi]
    pub fn close(&mut self) {
        let _ = self.shutdown.send(true);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl MockHyperSyncServer {
    /// Answer every query from now on with the page `spec` encodes. See
    /// `build_page` for the spec shape; it must carry `nextBlock`. Returns the
    /// size of the encoded page.
    #[cfg(test)]
    pub(crate) fn serve_fixed_page(&self, spec: &Value) -> Result<usize> {
        let encode = |wrap| build_page(Some(spec), &Value::Null, 0, wrap).map(Arc::from);
        let page = FixedPage {
            plain: encode(Wrap::Plain)?,
            cached: encode(Wrap::Cached)?,
        };
        let size = page.plain.len();
        self.state.lock().fixed_page = Some(page);
        Ok(size)
    }

    /// Answer every query from now on with `body` as it is: a page another
    /// chain's server encodes, on its own query path.
    #[cfg(test)]
    pub(crate) fn serve_fixed_body(&self, body: Vec<u8>) {
        let body: Arc<[u8]> = Arc::from(body);
        self.state.lock().fixed_page = Some(FixedPage {
            plain: body.clone(),
            cached: body,
        });
    }
}

impl Drop for MockHyperSyncServer {
    fn drop(&mut self) {
        self.close();
    }
}

async fn serve(
    listener: StdTcpListener,
    state: Arc<Mutex<State>>,
    shutdown: watch::Receiver<bool>,
) {
    let listener = match tokio::net::TcpListener::from_std(listener) {
        Ok(listener) => listener,
        Err(e) => {
            eprintln!("mock hypersync server failed to start: {e}");
            return;
        }
    };
    loop {
        let mut stop = shutdown.clone();
        tokio::select! {
            _ = stop.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { break };
                let state = state.clone();
                let shutdown = shutdown.clone();
                tokio::spawn(async move {
                    let _ = handle_connection(stream, state, shutdown).await;
                });
            }
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    state: Arc<Mutex<State>>,
    shutdown: watch::Receiver<bool>,
) -> Result<()> {
    let mut buf: Vec<u8> = Vec::new();
    loop {
        let Some(request) = mock_http::read_request(&mut stream, &mut buf).await? else {
            return Ok(());
        };
        let body = String::from_utf8_lossy(&request.body).to_string();

        let path = request.path.split('?').next().unwrap_or_default();
        match (request.method.as_str(), path) {
            ("GET", HEIGHT_PATH) => {
                let (reply, height) = {
                    let mut state = state.lock();
                    let height = state.height;
                    let body = if state.svm_blocks.is_some() {
                        height.to_string()
                    } else {
                        format!("{{\"height\":{height}}}")
                    };
                    (state.height_replies.pop_front(), body)
                };
                if let Some(raw) = reply {
                    write_raw_reply(&mut stream, &raw).await?;
                    continue;
                }
                write_response(&mut stream, 200, "application/json", height.as_bytes()).await?;
            }
            ("GET", HEIGHT_SSE_PATH) => {
                stream_heights(&mut stream, state, shutdown).await?;
                return Ok(());
            }
            ("POST", QUERY_PATH) => answer_query(&mut stream, &state, body, Wrap::Plain).await?,
            ("POST", SVM_QUERY_PATH) => answer_query(&mut stream, &state, body, Wrap::Svm).await?,
            ("POST", CAPNP_QUERY_PATH) => match CapnpRequest::from_capnp_bytes(&request.body) {
                // The client asks by id first when it caches queries, and sends
                // the full query once told the id isn't known. Like HyperSync,
                // the id covers everything but the block range.
                Ok(CapnpRequest::QueryId {
                    from_block,
                    to_block,
                    id,
                }) => {
                    let cached = state.lock().cached_queries.get(&id).cloned();
                    match cached {
                        Some(query) => {
                            let query = Query {
                                from_block,
                                to_block,
                                ..query
                            };
                            let body =
                                serde_json::to_string(&query).context("serialize capnp query")?;
                            answer_query(&mut stream, &state, body, Wrap::Cached).await?
                        }
                        None => {
                            write_response(
                                &mut stream,
                                200,
                                "application/octet-stream",
                                &not_cached()?,
                            )
                            .await?
                        }
                    }
                }
                Ok(CapnpRequest::QueryBody {
                    should_cache,
                    query,
                }) => {
                    let body = serde_json::to_string(&query).context("serialize capnp query")?;
                    {
                        let mut state = state.lock();
                        state.uploads.push(body.clone());
                        if should_cache {
                            let id = QueryId::from_query(&query).context("hash capnp query")?;
                            state.cached_queries.insert(id, *query);
                        }
                    }
                    answer_query(&mut stream, &state, body, Wrap::Plain).await?
                }
                Err(e) => {
                    write_response(&mut stream, 400, "text/plain", format!("{e}").as_bytes())
                        .await?
                }
            },
            _ => write_response(&mut stream, 404, "text/plain", b"not found").await?,
        }
    }
}

async fn answer_query(
    stream: &mut TcpStream,
    state: &Arc<Mutex<State>>,
    body: String,
    wrap: Wrap,
) -> Result<()> {
    let fixed_page = {
        let state = state.lock();
        state.fixed_page.as_ref().map(|page| match wrap {
            Wrap::Plain | Wrap::Svm => page.plain.clone(),
            Wrap::Cached => page.cached.clone(),
        })
    };
    if let Some(page) = fixed_page {
        return write_response(stream, 200, "application/octet-stream", &page).await;
    }
    let (spec, chain, svm_blocks, height) = {
        let mut state = state.lock();
        state.queries.push(body.clone());
        (
            state.responses.pop_front(),
            state.chain.clone(),
            state.svm_blocks.clone(),
            state.height,
        )
    };
    // A spec carrying a status answers at the HTTP level instead of with a
    // page: rate limiting and payload-too-large are statuses the client acts on.
    let spec = match spec {
        Some(QueuedResponse::Reply(raw)) => return write_raw_reply(stream, &raw).await,
        Some(QueuedResponse::Page(spec)) => Some(spec),
        None => None,
    };
    let page = serde_json::from_str(&body)
        .context("expected a JSON query body")
        .and_then(|query: Value| {
            if let Wrap::Svm = wrap {
                let blocks = svm_blocks.context("no Solana chain is served")?;
                return svm_block_page(&blocks, &query, height);
            }
            let spec = match (spec, chain) {
                (None, Some(chain)) => Some(chain_page(&chain, &query, height)),
                (spec, _) => spec,
            };
            build_page(spec.as_ref(), &query, height, wrap)
        });
    match page {
        Ok(body) => write_response(stream, 200, "application/octet-stream", &body).await,
        Err(e) => write_response(stream, 400, "text/plain", format!("{e:#}").as_bytes()).await,
    }
}

fn not_cached() -> Result<Vec<u8>> {
    let mut message = capnp::message::Builder::new_default();
    message
        .init_root::<hypersync_net_types_capnp::cached_query_response::Builder>()
        .init_either()
        .set_not_cached(());
    let mut out = Vec::new();
    capnp::serialize_packed::write_message(&mut out, &message).context("write capnp message")?;
    Ok(out)
}

/// The page HyperSync would serve `query` from the chain's rows: the logs in
/// `[from_block, to_block)` some log selection matches, the transactions some
/// transaction selection matches or a returned log belongs to, and the blocks
/// those rows belong to, or every block of the range when the query includes
/// all blocks. The range ends at the server's height, as HyperSync's does.
/// Each row carries only the fields the query selected for its table.
fn chain_page(chain: &Value, query: &Value, height: u64) -> Value {
    let from_block = query.get("from_block").and_then(Value::as_u64).unwrap_or(0);
    let next_block = query
        .get("to_block")
        .and_then(Value::as_u64)
        .unwrap_or(u64::MAX)
        .min(height + 1)
        .max(from_block);
    let rows = |table: &str| -> &[Value] {
        chain
            .get(table)
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
    };
    let number = |row: &Value, key: &str| row.get(key).and_then(Value::as_u64);
    let selections = query
        .get("logs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let logs: Vec<Value> = rows("logs")
        .iter()
        .filter(|log| {
            number(log, "block_number")
                .is_some_and(|block| block >= from_block && block < next_block)
                && selections
                    .iter()
                    .any(|selection| log_matches(log, selection))
        })
        .cloned()
        .collect();
    let transaction_selections = query
        .get("transactions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let key = |row: &Value| {
        (
            number(row, "block_number"),
            number(row, "transaction_index"),
        )
    };
    let transactions: Vec<Value> = rows("transactions")
        .iter()
        .filter(|transaction| {
            number(transaction, "block_number")
                .is_some_and(|block| block >= from_block && block < next_block)
                && (transaction_selections
                    .iter()
                    .any(|selection| transaction_matches(transaction, selection))
                    || logs.iter().any(|log| key(log) == key(transaction)))
        })
        .cloned()
        .collect();
    let include_all_blocks = query
        .get("include_all_blocks")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let row_blocks: std::collections::HashSet<Option<u64>> = logs
        .iter()
        .chain(&transactions)
        .map(|row| number(row, "block_number"))
        .collect();
    let blocks: Vec<Value> = rows("blocks")
        .iter()
        .filter(|block| {
            if include_all_blocks {
                number(block, "number")
                    .is_some_and(|block| block >= from_block && block < next_block)
            } else {
                row_blocks.contains(&number(block, "number"))
            }
        })
        .cloned()
        .collect();

    serde_json::json!({
        "nextBlock": next_block,
        "blocks": selected_fields(query, "block", blocks),
        "transactions": selected_fields(query, "transaction", transactions),
        "logs": selected_fields(query, "log", logs),
    })
}

/// `rows` of `table` with only the fields the query selected for it.
fn selected_fields(query: &Value, table: &str, rows: Vec<Value>) -> Vec<Value> {
    let fields: Vec<&str> = query
        .pointer(&format!("/field_selection/{table}"))
        .and_then(Value::as_array)
        .map(|fields| fields.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if fields.is_empty() {
        return Vec::new();
    }
    rows.into_iter()
        .map(|row| {
            Value::Object(
                fields
                    .iter()
                    .filter_map(|field| {
                        row.get(*field)
                            .map(|value| (field.to_string(), value.clone()))
                    })
                    .collect(),
            )
        })
        .collect()
}

/// The page Solana HyperSync serves a query for every block of
/// `[from_slot, to_slot)`, up to the server's height.
fn svm_block_page(blocks: &Value, query: &Value, height: u64) -> Result<Vec<u8>> {
    let from_slot = field_u64(query, "from_slot")?;
    let next_slot = query
        .get("to_slot")
        .and_then(Value::as_u64)
        .unwrap_or(u64::MAX)
        .min(height + 1);
    let mut rows = Vec::new();
    for block in blocks.as_array().context("expected an array of blocks")? {
        if (from_slot..next_slot).contains(&field_u64(block, "slot")?) {
            rows.push(block.clone());
        }
    }
    let rows = Value::Array(selected_fields(query, "block", rows));
    let table = encode_table(Some(&rows), svm_block_kind).context("encode blocks")?;
    Ok(svm_frame(next_slot, &[("blocks", &table)]))
}

/// A response framed the way Solana HyperSync frames one, with no rollback
/// guard. Each table is an Arrow IPC file.
pub(crate) fn svm_frame(next_slot: u64, tables: &[(&str, &[u8])]) -> Vec<u8> {
    let length = |length| u32::try_from(length).expect("a test's frame fits its lengths");
    let mut out = next_slot.to_le_bytes().to_vec();
    out.extend(0u32.to_le_bytes());
    out.extend(length(tables.len()).to_le_bytes());
    for (name, file) in tables {
        out.extend(length(name.len()).to_le_bytes());
        out.extend(name.as_bytes());
        out.extend((file.len() as u64).to_le_bytes());
        out.extend(*file);
    }
    out
}

/// HyperSync's transaction filter: every listed field must match one of its
/// values, an empty list matches anything, and a row without the field
/// matches no list.
fn transaction_matches(transaction: &Value, selection: &Value) -> bool {
    let any_of = |name: &str| match selection
        .get(name)
        .and_then(Value::as_array)
        .filter(|values| !values.is_empty())
    {
        None => true,
        Some(values) => transaction
            .get(name)
            .and_then(Value::as_str)
            .is_some_and(|actual| {
                values
                    .iter()
                    .filter_map(Value::as_str)
                    .any(|value| value.eq_ignore_ascii_case(actual))
            }),
    };
    let status_matches = match selection.get("status").and_then(Value::as_u64) {
        None => true,
        Some(status) => transaction.get("status").and_then(Value::as_u64) == Some(status),
    };
    any_of("from") && any_of("to") && status_matches
}

/// HyperSync's log filter: every listed address and topic position must match
/// one of its values, and an empty list matches anything.
fn log_matches(log: &Value, selection: &Value) -> bool {
    let any_of = |values: Option<&Value>, actual: Option<&Value>| match values
        .and_then(Value::as_array)
        .filter(|values| !values.is_empty())
    {
        None => true,
        Some(values) => actual.and_then(Value::as_str).is_some_and(|actual| {
            values
                .iter()
                .filter_map(Value::as_str)
                .any(|value| value.eq_ignore_ascii_case(actual))
        }),
    };
    let topics = selection
        .get("topics")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    any_of(selection.get("address"), log.get("address"))
        && topics
            .iter()
            .enumerate()
            .all(|(index, values)| any_of(Some(values), log.get(format!("topic{index}"))))
}

/// A response spec that answers at the HTTP level: `{"status": 429, "headers":
/// {"x-ratelimit-reset": "3"}, "body": "..."}`.
struct RawReply {
    status: u16,
    headers: Vec<(String, String)>,
    body: String,
}

/// What a queued response answers a query with, decided when it is queued.
enum QueuedResponse {
    Reply(RawReply),
    /// A page spec, in the shape `build_page` reads.
    Page(Value),
}

/// `None` for a spec without a `status`, which is a page instead.
fn raw_reply(spec: &Value) -> Result<Option<RawReply>> {
    let Some(status) = spec.get("status") else {
        return Ok(None);
    };
    let status = status
        .as_u64()
        .and_then(|status| u16::try_from(status).ok())
        .with_context(|| format!("`status` must be a number from 0 to 65535, got {status}"))?;
    let headers = spec
        .get("headers")
        .and_then(Value::as_object)
        .map(|headers| {
            headers
                .iter()
                .map(|(name, value)| {
                    (
                        name.clone(),
                        value
                            .as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| value.to_string()),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(Some(RawReply {
        status,
        headers,
        body: spec
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    }))
}

async fn write_raw_reply(stream: &mut TcpStream, raw: &RawReply) -> Result<()> {
    let headers: Vec<(&str, &str)> = raw
        .headers
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    mock_http::write_response(stream, raw.status, &headers, raw.body.as_bytes()).await?;
    Ok(())
}

async fn write_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<()> {
    mock_http::write_response(stream, status, &[("Content-Type", content_type)], body).await?;
    Ok(())
}

/// The height stream the source subscribes to at the head. Emits the current
/// height on connect and on every change, with the keep-alive pings the client
/// uses to tell a live connection from a stale one.
#[expect(
    clippy::disallowed_methods,
    reason = "a test server answering in real time, as a real endpoint would"
)]
async fn stream_heights(
    stream: &mut TcpStream,
    state: Arc<Mutex<State>>,
    mut shutdown: watch::Receiver<bool>,
) -> Result<()> {
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n",
        )
        .await?;

    let mut sent: Option<u64> = None;
    loop {
        let height = state.lock().height;
        let frame = if sent == Some(height) {
            "event: ping\ndata: \n\n".to_string()
        } else {
            sent = Some(height);
            format!("event: height\ndata: {height}\n\n")
        };
        stream.write_all(frame.as_bytes()).await?;
        stream.flush().await?;

        tokio::select! {
            _ = shutdown.changed() => return Ok(()),
            _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {}
        }
    }
}

/// Encode one query response.
///
/// The spec is JSON, with every field optional:
/// ```json
/// {
///   "archiveHeight": 100,
///   "nextBlock": 11,
///   "blocks": [{"number": 10, "hash": "0x..", "timestamp": 1700000000}],
///   "transactions": [{"block_number": 10, "transaction_index": 0, "hash": "0x.."}],
///   "logs": [{"block_number": 10, "log_index": 0, "address": "0x..", "topic0": "0x.."}],
///   "rollbackGuard": {"blockNumber": 10, "timestamp": 0, "hash": "0x..",
///                     "firstBlockNumber": 5, "firstParentHash": "0x.."}
/// }
/// ```
/// Row keys are HyperSync field names (`snake_case`, as in the query's
/// `field_selection`). Values are `0x` hex strings, or numbers for the
/// numeric fields. A key the row omits comes back null, which is how a test
/// makes the server withhold a field the query asked for.
/// How a page goes on the wire: on its own, or inside the reply to a query the
/// client asked for by its cached id.
#[derive(Clone, Copy)]
enum Wrap {
    Plain,
    Cached,
    /// In Solana HyperSync's frame.
    Svm,
}

fn build_page(spec: Option<&Value>, query: &Value, height: u64, wrap: Wrap) -> Result<Vec<u8>> {
    let empty = Value::Null;
    let spec = spec.unwrap_or(&empty);

    let from_block = query.get("from_block").and_then(Value::as_u64).unwrap_or(0);
    let next_block = match spec.get("nextBlock").and_then(Value::as_u64) {
        Some(next_block) => next_block,
        // `to_block` is exclusive on the wire, so it is already the next block.
        None => query
            .get("to_block")
            .and_then(Value::as_u64)
            .unwrap_or(from_block),
    };
    let archive_height = spec
        .get("archiveHeight")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| u64_to_js(height));

    let blocks = encode_table(spec.get("blocks"), block_kind).context("encode blocks")?;
    let transactions =
        encode_table(spec.get("transactions"), transaction_kind).context("encode transactions")?;
    let logs = encode_table(spec.get("logs"), log_kind).context("encode logs")?;

    let mut message = capnp::message::Builder::new_default();
    {
        let mut response = match wrap {
            Wrap::Plain | Wrap::Svm => {
                message.init_root::<hypersync_net_types_capnp::query_response::Builder>()
            }
            Wrap::Cached => message
                .init_root::<hypersync_net_types_capnp::cached_query_response::Builder>()
                .init_either()
                .init_query_response(),
        };
        response.set_archive_height(archive_height);
        response.set_next_block(next_block);
        response.set_total_execution_time(0);

        if let Some(guard) = spec.get("rollbackGuard").filter(|g| !g.is_null()) {
            let mut builder = response.reborrow().init_rollback_guard();
            builder.set_block_number(field_u64(guard, "blockNumber")?);
            builder.set_timestamp(guard.get("timestamp").and_then(Value::as_i64).unwrap_or(0));
            builder.set_first_block_number(field_u64(guard, "firstBlockNumber")?);
            builder.set_hash(&hex_bytes(guard.get("hash"), "rollbackGuard.hash")?);
            builder.set_first_parent_hash(&hex_bytes(
                guard.get("firstParentHash"),
                "rollbackGuard.firstParentHash",
            )?);
        }

        // `traces` is left unset on purpose: the client only reads it when the
        // field is present, and an unset Data field would decode as zero bytes,
        // not a valid Arrow IPC file.
        let mut data = response.init_data();
        data.set_blocks(&blocks);
        data.set_transactions(&transactions);
        data.set_logs(&logs);
    }

    let mut out = Vec::new();
    capnp::serialize_packed::write_message(&mut out, &message).context("write capnp message")?;
    Ok(out)
}

fn field_u64(value: &Value, name: &str) -> Result<u64> {
    value
        .get(name)
        .and_then(Value::as_u64)
        .with_context(|| format!("expected '{name}' to be a number"))
}

fn hex_bytes(value: Option<&Value>, name: &str) -> Result<Vec<u8>> {
    match value {
        Some(Value::String(s)) => decode_hex(s, name),
        _ => bail!("expected '{name}' to be a 0x-prefixed hex string"),
    }
}

fn decode_hex(s: &str, name: &str) -> Result<Vec<u8>> {
    let digits = s.strip_prefix("0x").unwrap_or(s);
    let padded;
    let digits = if digits.len() % 2 == 1 {
        padded = format!("0{digits}");
        padded.as_str()
    } else {
        digits
    };
    let mut out = vec![0u8; digits.len() / 2];
    faster_hex::hex_decode(digits.as_bytes(), &mut out)
        .with_context(|| format!("'{name}' value '{s}' is not valid hex"))?;
    Ok(out)
}

/// How a field's values are laid out in the Arrow response. The client reads
/// each column at a fixed type, so a mismatch decodes as a missing field.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    U64,
    U8,
    Bool,
    /// Fixed-width binary (hashes, addresses) and opaque data, verbatim.
    Bytes,
    /// Big-endian integer with no leading zero bytes: the encoding the client
    /// requires of every numeric binary column.
    Quantity,
    I64,
    /// Base58, as Solana HyperSync spells hashes.
    Text,
}

fn svm_block_kind(name: &str) -> Result<Kind> {
    let field = SvmBlockField::from_str(name).map_err(|_| unknown_field("block", name))?;
    Ok(match field {
        SvmBlockField::Slot | SvmBlockField::ParentSlot | SvmBlockField::BlockHeight => Kind::U64,
        SvmBlockField::BlockTime => Kind::I64,
        SvmBlockField::Blockhash | SvmBlockField::ParentBlockhash => Kind::Text,
    })
}

fn block_kind(name: &str) -> Result<Kind> {
    let field = BlockField::from_str(name).map_err(|_| unknown_field("block", name))?;
    Ok(match field {
        BlockField::Number | BlockField::L1BlockNumber => Kind::U64,
        BlockField::Difficulty
        | BlockField::TotalDifficulty
        | BlockField::Size
        | BlockField::GasLimit
        | BlockField::GasUsed
        | BlockField::Timestamp
        | BlockField::BaseFeePerGas
        | BlockField::BlobGasUsed
        | BlockField::ExcessBlobGas
        | BlockField::SendCount => Kind::Quantity,
        BlockField::Hash
        | BlockField::ParentHash
        | BlockField::Sha3Uncles
        | BlockField::LogsBloom
        | BlockField::TransactionsRoot
        | BlockField::StateRoot
        | BlockField::ReceiptsRoot
        | BlockField::Miner
        | BlockField::ExtraData
        | BlockField::MixHash
        | BlockField::Nonce
        | BlockField::Uncles
        | BlockField::ParentBeaconBlockRoot
        | BlockField::WithdrawalsRoot
        | BlockField::Withdrawals
        | BlockField::SendRoot => Kind::Bytes,
    })
}

fn log_kind(name: &str) -> Result<Kind> {
    let field = LogField::from_str(name).map_err(|_| unknown_field("log", name))?;
    Ok(match field {
        LogField::BlockNumber | LogField::LogIndex | LogField::TransactionIndex => Kind::U64,
        LogField::Removed => Kind::Bool,
        LogField::TransactionHash
        | LogField::BlockHash
        | LogField::Address
        | LogField::Data
        | LogField::Topic0
        | LogField::Topic1
        | LogField::Topic2
        | LogField::Topic3 => Kind::Bytes,
    })
}

fn transaction_kind(name: &str) -> Result<Kind> {
    let field = TransactionField::from_str(name).map_err(|_| unknown_field("transaction", name))?;
    Ok(match field {
        TransactionField::BlockNumber | TransactionField::TransactionIndex => Kind::U64,
        TransactionField::Status | TransactionField::Type => Kind::U8,
        TransactionField::BlockHash
        | TransactionField::Hash
        | TransactionField::Input
        | TransactionField::From
        | TransactionField::To
        | TransactionField::ContractAddress
        | TransactionField::Root
        | TransactionField::SourceHash
        | TransactionField::LogsBloom
        | TransactionField::AccessList
        | TransactionField::AuthorizationList
        | TransactionField::BlobVersionedHashes
        | TransactionField::Sighash => Kind::Bytes,
        TransactionField::Gas
        | TransactionField::Nonce
        | TransactionField::Value
        | TransactionField::CumulativeGasUsed
        | TransactionField::EffectiveGasPrice
        | TransactionField::GasUsed
        | TransactionField::GasPrice
        | TransactionField::V
        | TransactionField::R
        | TransactionField::S
        | TransactionField::MaxPriorityFeePerGas
        | TransactionField::MaxFeePerGas
        | TransactionField::ChainId
        | TransactionField::YParity
        | TransactionField::L1Fee
        | TransactionField::L1GasPrice
        | TransactionField::L1GasUsed
        | TransactionField::L1FeeScalar
        | TransactionField::GasUsedForL1
        | TransactionField::MaxFeePerBlobGas
        | TransactionField::BlobGasPrice
        | TransactionField::BlobGasUsed
        | TransactionField::DepositNonce
        | TransactionField::DepositReceiptVersion
        | TransactionField::L1BaseFeeScalar
        | TransactionField::L1BlobBaseFee
        | TransactionField::L1BlobBaseFeeScalar
        | TransactionField::L1BlockNumber
        | TransactionField::Mint => Kind::Quantity,
    })
}

fn unknown_field(table: &str, name: &str) -> anyhow::Error {
    anyhow::anyhow!("'{name}' is not a HyperSync {table} field")
}

/// Encode one table as a single-batch Arrow IPC file. Columns are the union of
/// the rows' keys, in first-seen order; a row that omits a column is null there.
fn encode_table(rows: Option<&Value>, kind_of: fn(&str) -> Result<Kind>) -> Result<Vec<u8>> {
    let rows = match rows {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(rows)) => rows.as_slice(),
        Some(_) => bail!("expected an array of rows"),
    };

    let mut names: Vec<String> = Vec::new();
    for row in rows {
        let row = row
            .as_object()
            .context("expected every row to be an object")?;
        for name in row.keys() {
            if !names.iter().any(|seen| seen == name) {
                names.push(name.clone());
            }
        }
    }

    let mut fields = Vec::with_capacity(names.len());
    let mut columns: Vec<ArrayRef> = Vec::with_capacity(names.len());
    for name in &names {
        let kind = kind_of(name).with_context(|| format!("column '{name}'"))?;
        let values = rows.iter().map(|row| row.get(name));
        let (data_type, array) =
            build_column(kind, values).with_context(|| format!("column '{name}'"))?;
        fields.push(Field::new(name, data_type, true));
        columns.push(array);
    }

    let schema = Arc::new(Schema::new(fields));
    let mut out = Vec::new();
    {
        // HyperSync compresses every buffer with ZSTD.
        let options = arrow::ipc::writer::IpcWriteOptions::default()
            .try_with_compression(Some(arrow::ipc::CompressionType::ZSTD))
            .context("set arrow ipc compression")?;
        let mut writer = FileWriter::try_new_with_options(&mut out, &schema, options)
            .context("create arrow ipc writer")?;
        if !columns.is_empty() {
            let batch = RecordBatch::try_new(schema.clone(), columns)
                .context("build arrow record batch")?;
            writer.write(&batch).context("write arrow record batch")?;
        }
        writer.finish().context("finish arrow ipc file")?;
    }
    Ok(out)
}

fn build_column<'a>(
    kind: Kind,
    values: impl Iterator<Item = Option<&'a Value>>,
) -> Result<(DataType, ArrayRef)> {
    Ok(match kind {
        Kind::U64 => {
            let mut builder = UInt64Builder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(value) => builder.append_value(as_u64(value)?),
                }
            }
            (DataType::UInt64, Arc::new(builder.finish()) as ArrayRef)
        }
        Kind::U8 => {
            let mut builder = UInt8Builder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(value) => builder.append_value(as_u64(value)?.try_into()?),
                }
            }
            (DataType::UInt8, Arc::new(builder.finish()) as ArrayRef)
        }
        Kind::Bool => {
            let mut builder = BooleanBuilder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(Value::Bool(value)) => builder.append_value(*value),
                    Some(value) => bail!("expected a boolean, got {value}"),
                }
            }
            (DataType::Boolean, Arc::new(builder.finish()) as ArrayRef)
        }
        Kind::I64 => {
            let mut builder = Int64Builder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(value) => {
                        builder.append_value(value.as_i64().context("expected an integer")?)
                    }
                }
            }
            (DataType::Int64, Arc::new(builder.finish()) as ArrayRef)
        }
        Kind::Text => {
            let mut builder = StringBuilder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(value) => {
                        builder.append_value(value.as_str().context("expected a string")?)
                    }
                }
            }
            (DataType::Utf8, Arc::new(builder.finish()) as ArrayRef)
        }
        Kind::Bytes | Kind::Quantity => {
            let mut builder = BinaryBuilder::new();
            for value in values {
                match value {
                    None | Some(Value::Null) => builder.append_null(),
                    Some(value) => {
                        let bytes = as_bytes(value, kind)?;
                        builder.append_value(&bytes)
                    }
                }
            }
            (DataType::Binary, Arc::new(builder.finish()) as ArrayRef)
        }
    })
}

fn as_u64(value: &Value) -> Result<u64> {
    match value {
        Value::Number(n) => n.as_u64().context("expected a non-negative integer"),
        Value::String(s) => {
            let bytes = decode_hex(s, "value")?;
            let mut out: u64 = 0;
            for byte in bytes {
                out = out
                    .checked_mul(256)
                    .and_then(|out| out.checked_add(byte as u64))
                    .context("hex value doesn't fit in 64 bits")?;
            }
            Ok(out)
        }
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => {
            bail!("expected a number or a hex string, got {value}")
        }
    }
}

fn as_bytes(value: &Value, kind: Kind) -> Result<Vec<u8>> {
    let bytes = match value {
        Value::String(s) => decode_hex(s, "value")?,
        Value::Number(n) => {
            if kind == Kind::Bytes {
                bail!("expected a hex string, got {n}");
            }
            let n = n.as_u64().context("expected a non-negative integer")?;
            n.to_be_bytes().to_vec()
        }
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => {
            bail!("expected a hex string, got {value}")
        }
    };
    if kind != Kind::Quantity {
        return Ok(bytes);
    }
    // The client rejects a leading zero byte on a quantity, and an empty one;
    // zero itself is a single zero byte.
    Ok(match bytes.iter().position(|byte| *byte != 0) {
        Some(start) => bytes[start..].to_vec(),
        None => vec![0],
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use hypersync_client::format::Hex;
    use hypersync_client::simple_types;

    /// Decode a page the way the client does: unpack the capnp message, read
    /// each table's Arrow IPC file, convert to the client's row types.
    struct Decoded {
        next_block: u64,
        archive_height: i64,
        blocks: Vec<simple_types::Block>,
        transactions: Vec<simple_types::Transaction>,
        logs: Vec<simple_types::Log>,
    }

    fn read_batches(bytes: &[u8]) -> Vec<RecordBatch> {
        arrow::ipc::reader::FileReader::try_new(std::io::Cursor::new(bytes.to_vec()), None)
            .expect("arrow ipc file")
            .map(|batch| batch.expect("arrow batch"))
            .collect()
    }

    fn decode(spec: Value, query: Value) -> Decoded {
        let bytes = build_page(Some(&spec), &query, 100, Wrap::Plain).expect("build page");
        let message = capnp::serialize_packed::read_message(
            bytes.as_slice(),
            capnp::message::ReaderOptions::new(),
        )
        .expect("read capnp message");
        let response = message
            .get_root::<hypersync_net_types_capnp::query_response::Reader>()
            .expect("query response root");
        let data = response.get_data().expect("data");
        Decoded {
            next_block: response.get_next_block(),
            archive_height: response.get_archive_height(),
            blocks: read_batches(data.get_blocks().expect("blocks"))
                .iter()
                .flat_map(|batch| simple_types::Block::from_arrow(batch).expect("blocks"))
                .collect(),
            transactions: read_batches(data.get_transactions().expect("transactions"))
                .iter()
                .flat_map(|batch| {
                    simple_types::Transaction::from_arrow(batch).expect("transactions")
                })
                .collect(),
            logs: read_batches(data.get_logs().expect("logs"))
                .iter()
                .flat_map(|batch| simple_types::Log::from_arrow(batch).expect("logs"))
                .collect(),
        }
    }

    /// Served as a page, a status that fits no HTTP reply would hide the
    /// failure the fixture meant to inject.
    #[test]
    fn a_response_with_a_status_past_u16_is_refused() {
        let server = MockHyperSyncServer::new(None, None).unwrap();
        assert_eq!(
            server
                .push_response(r#"{"status": 65965}"#.to_string())
                .map_err(|error| error.reason.clone()),
            Err("`status` must be a number from 0 to 65535, got 65965".to_string())
        );
    }

    #[test]
    fn empty_page_decodes_with_no_rows() {
        let decoded = decode(
            serde_json::json!({}),
            serde_json::json!({"from_block": 5, "to_block": 8}),
        );
        assert_eq!(
            (
                decoded.next_block,
                decoded.archive_height,
                decoded.blocks.len(),
                decoded.transactions.len(),
                decoded.logs.len()
            ),
            (8, 100, 0, 0, 0)
        );
    }

    #[test]
    fn rows_decode_into_the_client_row_types() {
        let decoded = decode(
            serde_json::json!({
                "blocks": [{"number": 10, "timestamp": 1700000000, "hash": "0x000000000000000000000000000000000000000000000000000000000000000a"}],
                "logs": [{
                    "block_number": 10,
                    "log_index": 3,
                    "transaction_index": 1,
                    "address": "0x00000000000000000000000000000000000000aa",
                    "data": "0x1234",
                    "removed": false,
                }],
                "transactions": [{"block_number": 10, "transaction_index": 1, "gas_used": 21000}],
            }),
            serde_json::json!({"from_block": 10, "to_block": 11}),
        );

        assert_eq!(
            (
                decoded.blocks[0].number,
                decoded.blocks[0].timestamp.as_ref().map(Hex::encode_hex),
                decoded.logs[0].log_index.map(u64::from),
                decoded.logs[0].address.as_ref().map(Hex::encode_hex),
                decoded.transactions[0]
                    .gas_used
                    .as_ref()
                    .map(Hex::encode_hex),
            ),
            (
                Some(10),
                Some("0x6553f100".to_string()),
                Some(3),
                Some("0x00000000000000000000000000000000000000aa".to_string()),
                Some("0x5208".to_string()),
            )
        );
    }

    #[test]
    fn an_unselected_column_decodes_as_a_missing_field() {
        let decoded = decode(
            serde_json::json!({"blocks": [{"number": 10}]}),
            serde_json::json!({}),
        );
        assert_eq!(
            (
                decoded.blocks[0].number,
                decoded.blocks[0].hash.as_ref().map(Hex::encode_hex)
            ),
            (Some(10), None)
        );
    }

    #[test]
    fn a_key_a_single_row_omits_decodes_as_null() {
        let decoded = decode(
            serde_json::json!({"transactions": [
                {"transaction_index": 0, "to": "0x00000000000000000000000000000000000000aa"},
                {"transaction_index": 1},
            ]}),
            serde_json::json!({}),
        );
        assert_eq!(
            decoded
                .transactions
                .iter()
                .map(|transaction| transaction.to.as_ref().map(Hex::encode_hex))
                .collect::<Vec<_>>(),
            vec![
                Some("0x00000000000000000000000000000000000000aa".to_string()),
                None
            ]
        );
    }

    #[test]
    fn a_chain_serves_what_the_selection_matches() {
        let log = |block: u64, address: &str, topic1: &str| {
            serde_json::json!({
                "block_number": block, "log_index": 0, "transaction_index": 0,
                "address": address, "topic0": "0x01", "topic1": topic1,
            })
        };
        let transaction = |block: u64, index: u64, from: &str| {
            serde_json::json!({
                "block_number": block, "transaction_index": index,
                "from": from, "status": 1,
            })
        };
        let chain = serde_json::json!({
            "blocks": [
                {"number": 5, "miner": "0x01"},
                {"number": 6, "miner": "0x01"},
                {"number": 7, "miner": "0x01"},
            ],
            "transactions": [
                transaction(5, 0, "0x00000000000000000000000000000000000000cc"),
                transaction(7, 1, "0x00000000000000000000000000000000000000cc"),
                transaction(7, 2, "0x00000000000000000000000000000000000000dd"),
            ],
            "logs": [
                log(5, "0x00000000000000000000000000000000000000AA", "0x0a"),
                log(6, "0x00000000000000000000000000000000000000aa", "0x0b"),
                log(6, "0x00000000000000000000000000000000000000bb", "0x0a"),
                log(9, "0x00000000000000000000000000000000000000aa", "0x0a"),
            ],
        });
        let page = chain_page(
            &chain,
            &serde_json::json!({
                "from_block": 5,
                "to_block": 20,
                "logs": [{
                    "address": ["0x00000000000000000000000000000000000000aa"],
                    "topics": [["0x01"], ["0x0a"]],
                }],
                "transactions": [{
                    "from": ["0x00000000000000000000000000000000000000CC"],
                    "status": 1,
                }],
                "field_selection": {
                    "block": ["number"],
                    "transaction": ["block_number", "transaction_index", "from"],
                    "log": ["block_number", "address"],
                },
            }),
            7,
        );
        assert_eq!(
            page,
            serde_json::json!({
                "nextBlock": 8,
                "blocks": [{"number": 5}, {"number": 7}],
                "transactions": [
                    {"block_number": 5, "transaction_index": 0, "from": "0x00000000000000000000000000000000000000cc"},
                    {"block_number": 7, "transaction_index": 1, "from": "0x00000000000000000000000000000000000000cc"},
                ],
                "logs": [{
                    "block_number": 5,
                    "address": "0x00000000000000000000000000000000000000AA",
                }],
            })
        );
    }

    #[test]
    fn unknown_field_is_rejected() {
        let error = build_page(
            Some(&serde_json::json!({"logs": [{"nope": 1}]})),
            &serde_json::json!({}),
            0,
            Wrap::Plain,
        )
        .unwrap_err();
        assert!(format!("{error:#}").contains("'nope' is not a HyperSync log field"));
    }
}

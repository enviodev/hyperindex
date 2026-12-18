//! The HTTP client behind `envio/viem`'s `http` transport: viem's own
//! transport with its `fetchFn` answered here. Requests run on a small tokio
//! runtime; each finished one is queued, and one thread-safe-function call
//! per event-loop turn hands JS every finished response at once.
//!
//! JS calls `rpcInit(deliver)` once, then `rpcSend(url, headers, body,
//! maxSize)`, which returns the request's id at once. Later `deliver(id,
//! status, contentType, body, headers, statusText, contentEncoding)` runs on
//! the JS thread for each response. `status` is the HTTP status; 0 for a
//! request that failed before one, with the error message as `body`; 10 for
//! one whose connection failed after its headers (Node's fetch's
//! "terminated"), likewise; 1 for a body past `maxSize` bytes (-1: no
//! limit), with its size as `body`. `headers` (`[name, value, ...]`) and
//! `statusText` come only for a status outside 200-299, where viem reads
//! them, and for a body JS decodes: one with `contentEncoding`, a
//! `Uint8Array` of the bytes as they came (see `body`).

use crate::body::Body;
use crate::json_index::TopicAddresses;
use crate::napi::{self, napi_callback_info, napi_env, napi_value};
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

#[expect(non_camel_case_types, reason = "Node-API's own name")]
type napi_threadsafe_function = *mut c_void;
type ThreadsafeCallJs = unsafe extern "C" fn(napi_env, napi_value, *mut c_void, *mut c_void);

unsafe extern "C" {
    fn napi_create_threadsafe_function(
        env: napi_env,
        func: napi_value,
        async_resource: napi_value,
        async_resource_name: napi_value,
        max_queue_size: usize,
        initial_thread_count: usize,
        thread_finalize_data: *mut c_void,
        thread_finalize_cb: *mut c_void,
        context: *mut c_void,
        call_js_cb: Option<ThreadsafeCallJs>,
        result: *mut napi_threadsafe_function,
    ) -> napi::napi_status;
    fn napi_call_threadsafe_function(
        func: napi_threadsafe_function,
        data: *mut c_void,
        is_blocking: i32,
    ) -> napi::napi_status;
    fn napi_ref_threadsafe_function(
        env: napi_env,
        func: napi_threadsafe_function,
    ) -> napi::napi_status;
    fn napi_unref_threadsafe_function(
        env: napi_env,
        func: napi_threadsafe_function,
    ) -> napi::napi_status;
    fn napi_adjust_external_memory(
        env: napi_env,
        change: i64,
        result: *mut i64,
    ) -> napi::napi_status;
    fn node_api_create_external_string_latin1(
        env: napi_env,
        string: *mut std::ffi::c_char,
        length: usize,
        finalize_callback: Option<unsafe extern "C" fn(napi_env, *mut c_void, *mut c_void)>,
        finalize_hint: *mut c_void,
        result: *mut napi_value,
        copied: *mut bool,
    ) -> napi::napi_status;
    fn napi_create_external_buffer(
        env: napi_env,
        length: usize,
        data: *mut c_void,
        finalize_callback: Option<unsafe extern "C" fn(napi_env, *mut c_void, *mut c_void)>,
        finalize_hint: *mut c_void,
        result: *mut napi_value,
    ) -> napi::napi_status;
    fn napi_create_buffer_copy(
        env: napi_env,
        length: usize,
        data: *const c_void,
        result_data: *mut *mut c_void,
        result: *mut napi_value,
    ) -> napi::napi_status;
    fn napi_call_function(
        env: napi_env,
        recv: napi_value,
        func: napi_value,
        argc: usize,
        argv: *const napi_value,
        result: *mut napi_value,
    ) -> napi::napi_status;
}

/// One finished request.
struct Done {
    id: u32,
    status: u16,
    content_type: Option<String>,
    body: Vec<u8>,
    headers: Option<Vec<(String, String)>>,
    status_text: Option<Box<str>>,
    /// The `Content-Encoding` of a `body` that came encoded, for JS to undo.
    content_encoding: Option<Box<str>>,
}

/// One finished call from `rpcCall` or request from `rpcRequest`: the
/// bytes the call returned, or the request's `result` as JSON text; `None`
/// where viem should make it instead. A call whose request got what only
/// viem reads finishes as a `Done` with that response (see `Unanswered`).
struct CallDone {
    id: u32,
    /// How to decode a call's bytes; `None` for a request.
    plan: Option<u32>,
    data: Option<Vec<u8>>,
    /// `data` is a request's JSON-RPC `error`, not its `result`.
    rpc_error: bool,
    /// `data` is a call's whole `result`, not its part of an aggregate3
    /// call's.
    whole_result: bool,
    /// `data` is `Answer::Reply`'s JSON object.
    reply: bool,
    /// Where `data`'s values are, for a request made with an `indexing`.
    index: Option<Vec<i32>>,
}

enum Finished {
    Fetch(Done),
    Call(CallDone),
}

/// Where `rpcCall` sends: one per viem transport.
struct Endpoint {
    url: String,
    headers: Vec<String>,
    timeout: std::time::Duration,
    /// Calls per JSON-RPC batch request; 0 sends each alone.
    batch_size: usize,
    /// A reply past this many bytes is viem's to read (and reject).
    max_size: Option<u64>,
}

/// A call's multicall3 batching, as viem's `batch.multicall`.
struct Multicall {
    /// The client's `uid`: as viem's, each client batches its own calls,
    /// also where clients share a transport.
    client: String,
    address: String,
    /// The most calldata bytes one aggregate3 call takes (`batchSize`).
    batch_size: usize,
}

/// What a multicall batch is for: one client's calls to one multicall3
/// contract at one block.
#[derive(Clone, PartialEq, Eq, Hash)]
struct BatchKey {
    client: String,
    address: String,
    block: String,
}

/// A call queued in its endpoint's `Schedule`.
struct Queued {
    id: u32,
    work: Work,
}

enum Work {
    /// `eth_call` of `data` at `to`, decoded by `plan`.
    Call {
        plan: u32,
        to: String,
        data: String,
        block: String,
        /// Through which multicall3 contract; `None` calls `to` directly.
        multicall: Option<Multicall>,
    },
    /// Any read-only method, with its params as JSON (`None`: no params);
    /// with an `indexing`, its result comes with a `json_index` index.
    Request {
        method: String,
        params: Option<String>,
        indexing: Option<TopicAddresses>,
    },
}

/// What the runtime's threads share with the JS thread.
struct Shared {
    done: Mutex<Vec<Finished>>,
    /// Set while a wake-up is queued, so finished requests between two
    /// event-loop turns cost one wake-up.
    woken: AtomicBool,
    /// The environment's threadsafe function, for the lanes to wake JS
    /// through; 0 once Node has finalized it. Node frees it when the
    /// environment ends (a worker exits) even while requests are in flight,
    /// so a lane calls it only while holding this lock and finding it set.
    tsfn: Mutex<usize>,
    /// The shapes of indexed results, sent to JS as they are first seen.
    shapes: Mutex<crate::json_index::Shapes>,
}

/// The next JSON-RPC request id: as viem's, one count across requests, so
/// no two requests share an id.
static NEXT_REQUEST_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// One per Node-API environment (the main thread and each worker).
pub(crate) struct Rpc {
    shared: Arc<Shared>,
    /// The threadsafe function, for the JS thread, where it lives as long as
    /// the environment does.
    tsfn: napi_threadsafe_function,
    /// How many of `shared.shapes` JS has.
    shapes_sent: usize,
    next_id: u32,
    pending: u32,
    endpoints: Vec<Arc<Endpoint>>,
    /// Each endpoint's batches, by index.
    schedules: Vec<Schedule>,
    /// Indexes of endpoints JS dropped, for `rpcEndpoint` to reuse.
    free_endpoints: Vec<u32>,
    /// Scratch for decoding on the JS thread.
    hex: Vec<u8>,
}

/// Requests run on a few threads ("lanes", `ENVIO_VIEM_RPC_THREADS` of
/// them, 1 by default), each a current-thread runtime
/// with its own connection pool, taken in turn: a finished read wakes no
/// other thread to steal work (one multi-thread runtime cost 55µs of CPU per
/// request with one worker, 86µs with two, against 44µs), and a lane's
/// connections are polled by the thread that uses them.
fn lanes() -> &'static [tokio::runtime::Handle] {
    static LANES: OnceLock<Vec<tokio::runtime::Handle>> = OnceLock::new();
    LANES.get_or_init(|| {
        let count = std::env::var("ENVIO_VIEM_RPC_THREADS")
            .ok()
            .and_then(|n| n.parse::<usize>().ok())
            .filter(|&n| n > 0)
            // One by default: with more, single calls made together can
            // reach the server out of the order they were made.
            .unwrap_or(1);
        (0..count)
            .map(|lane| {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("the RPC runtime starts");
                let handle = runtime.handle().clone();
                std::thread::Builder::new()
                    .name(format!("envio-viem-rpc-{lane}"))
                    .spawn(move || runtime.block_on(std::future::pending::<()>()))
                    .expect("the RPC thread starts");
                handle
            })
            .collect()
    })
}

/// The next lane, in turn.
fn runtime() -> &'static tokio::runtime::Handle {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let lanes = lanes();
    &lanes[NEXT.fetch_add(1, Ordering::Relaxed) % lanes.len()]
}

/// The certificate authorities Node's own TLS trusts by default
/// (`tls.getCACertificates("default")`: its bundled ones, or the system's
/// with `--use-openssl-ca`, and those of NODE_EXTRA_CA_CERTS), from the first
/// `rpcInit`. Node reads them once per process, as the lanes are.
static CERTIFICATE_AUTHORITIES: OnceLock<Vec<reqwest::Certificate>> = OnceLock::new();

thread_local! {
    /// The connection pool of the lane this thread runs.
    static CLIENT: reqwest::Client = {
        // What Node's fetch, which viem's requests go through, adds to every
        // request; a request's own headers take precedence. Some providers
        // refuse a request with no user-agent.
        let mut headers = reqwest::header::HeaderMap::new();
        for (name, value) in [
            (reqwest::header::ACCEPT_ENCODING, "gzip, deflate"),
            (reqwest::header::ACCEPT_LANGUAGE, "*"),
            (reqwest::header::USER_AGENT, "node"),
        ] {
            headers.insert(name, reqwest::header::HeaderValue::from_static(value));
        }
        headers.insert("sec-fetch-mode", reqwest::header::HeaderValue::from_static("cors"));
        let mut builder = reqwest::Client::builder()
            .default_headers(headers)
            // Node's fetch reads no proxy setting on its own; when Node is
            // told to (NODE_USE_ENV_PROXY), envio/viem's `http` leaves the
            // requests to it.
            .no_proxy()
            // As many redirects as Node's fetch follows.
            .redirect(reqwest::redirect::Policy::limited(20))
            // Node's fetch sends no Referer when it follows a redirect.
            .referer(false)
            // The certificate authorities Node's fetch trusts, and no others.
            .tls_built_in_root_certs(false);
        for certificate in CERTIFICATE_AUTHORITIES.get().map(Vec::as_slice).unwrap_or_default() {
            builder = builder.add_root_certificate(certificate.clone());
        }
        builder.build().expect("the RPC client builds")
    };
}

/// This lane's client: called inside a lane's tasks.
fn client() -> reqwest::Client {
    CLIENT.with(Clone::clone)
}

impl Shared {
    fn finish(self: &Arc<Self>, done: Finished) {
        self.finish_all(std::iter::once(done));
    }

    /// Runs on the runtime thread, inside a task.
    fn finish_all(self: &Arc<Self>, done: impl IntoIterator<Item = Finished>) {
        {
            let mut finished = self.done.lock().expect("unpoisoned");
            let before = finished.len();
            finished.extend(done);
            if finished.len() == before {
                return;
            }
        }
        if !self.woken.swap(true, Ordering::AcqRel) {
            // Wake JS after the tasks already ready have run: replies read
            // in the same poll then reach JS in one delivery, not one each.
            let shared = Arc::clone(self);
            tokio::spawn(async move {
                tokio::task::yield_now().await;
                let tsfn = shared.tsfn.lock().expect("unpoisoned");
                // Finalized: the environment is gone, with no one to deliver to.
                if *tsfn != 0 {
                    unsafe {
                        napi_call_threadsafe_function(
                            *tsfn as napi_threadsafe_function,
                            ptr::null_mut(),
                            0,
                        )
                    };
                }
            });
        }
    }
}

/// On the JS thread: hand every finished request to `deliver`.
unsafe extern "C" fn deliver_all(
    env: napi_env,
    deliver: napi_value,
    _context: *mut c_void,
    _data: *mut c_void,
) {
    if env.is_null() {
        return;
    }
    let rpc = unsafe { &mut crate::instance(env).rpc };
    let Some(rpc) = rpc else { return };
    rpc.shared.woken.store(false, Ordering::Release);
    let finished = std::mem::take(&mut *rpc.shared.done.lock().expect("unpoisoned"));
    rpc.pending -= u32::try_from(finished.len()).unwrap_or(u32::MAX);
    if rpc.pending == 0 {
        unsafe { napi_unref_threadsafe_function(env, rpc.tsfn) };
    }
    // New shapes first (status 7), for the results that use them.
    {
        let shapes = rpc.shared.shapes.lock().expect("unpoisoned");
        if shapes.names.len() > rpc.shapes_sent {
            unsafe {
                let new = napi::array(env, shapes.names.len() - rpc.shapes_sent);
                for (i, name) in shapes.names[rpc.shapes_sent..].iter().enumerate() {
                    napi::set_element(env, new, i, napi::latin1(env, name));
                }
                let argv = [napi::number(env, 0.0), napi::number(env, 7.0), new];
                let mut result = ptr::null_mut();
                napi_call_function(
                    env,
                    napi::undefined(env),
                    deliver,
                    argv.len(),
                    argv.as_ptr(),
                    &mut result,
                );
            }
            rpc.shapes_sent = shapes.names.len();
        }
    }
    for done in finished {
        let done = match done {
            Finished::Fetch(done) => done,
            Finished::Call(call) => {
                unsafe {
                    let mut extra = napi::undefined(env);
                    let (status, value) = match (call.data, call.plan) {
                        (Some(reply), _) if call.reply => (3.0, napi::utf8(env, &reply)),
                        (Some(json), None) => match call.index {
                            Some(index) => {
                                extra = napi::int32_array(env, &index);
                                (6.0, json_buffer(env, json))
                            }
                            None => (
                                if call.rpc_error { 5.0 } else { 4.0 },
                                json_string(env, json),
                            ),
                        },
                        (Some(data), Some(plan)) => {
                            let value = crate::decode_with_plan(env, plan, &data, &mut rpc.hex);
                            let mut kind = 0i32;
                            napi::napi_typeof(env, value, &mut kind);
                            // 0 is napi_undefined: the bytes didn't decode.
                            // A call's whole result goes with it, for viem
                            // to read as its reply; a part of an aggregate3
                            // result, as viem's multicall's part.
                            match (kind, call.whole_result) {
                                (0, true) => {
                                    let mut reply = br#"{"result":""#.to_vec();
                                    crate::hex::encode_into(&mut reply, &data);
                                    reply.extend_from_slice(br#""}"#);
                                    (3.0, napi::latin1(env, &reply))
                                }
                                (0, false) => (3.0, napi::latin1(env, &part_text(true, &data))),
                                _ => (2.0, value),
                            }
                        }
                        (None, _) => (3.0, napi::undefined(env)),
                    };
                    let argv = [
                        napi::number(env, f64::from(call.id)),
                        napi::number(env, status),
                        napi::undefined(env),
                        value,
                        extra,
                    ];
                    let mut result = ptr::null_mut();
                    napi_call_function(
                        env,
                        napi::undefined(env),
                        deliver,
                        argv.len(),
                        argv.as_ptr(),
                        &mut result,
                    );
                }
                continue;
            }
        };
        unsafe {
            let headers = match &done.headers {
                Some(headers) => {
                    let mut array = ptr::null_mut();
                    napi::napi_create_array_with_length(env, headers.len() * 2, &mut array);
                    for (i, (name, value)) in headers.iter().enumerate() {
                        let i = u32::try_from(i).unwrap_or(u32::MAX);
                        napi::napi_set_element(env, array, 2 * i, napi::utf8(env, name.as_bytes()));
                        napi::napi_set_element(
                            env,
                            array,
                            2 * i + 1,
                            napi::utf8(env, value.as_bytes()),
                        );
                    }
                    array
                }
                None => napi::undefined(env),
            };
            let body = if done.content_encoding.is_some() {
                napi::uint8_array(env, &done.body)
            } else if done.body.is_ascii() {
                napi::latin1(env, &done.body)
            } else {
                napi::utf8(env, &done.body)
            };
            let argv = [
                napi::number(env, f64::from(done.id)),
                napi::number(env, f64::from(done.status)),
                done.content_type
                    .as_ref()
                    .map_or_else(|| napi::undefined(env), |t| napi::utf8(env, t.as_bytes())),
                body,
                headers,
                done.status_text
                    .as_ref()
                    .map_or_else(|| napi::undefined(env), |t| napi::utf8(env, t.as_bytes())),
                done.content_encoding
                    .as_ref()
                    .map_or_else(|| napi::undefined(env), |t| napi::utf8(env, t.as_bytes())),
            ];
            let mut result = ptr::null_mut();
            napi_call_function(
                env,
                napi::undefined(env),
                deliver,
                argv.len(),
                argv.as_ptr(),
                &mut result,
            );
        }
    }
}

/// Node finalized the threadsafe function (its environment ended): the lanes
/// must not call it again. Releases the `Shared` handed to Node with it.
unsafe extern "C" fn tsfn_finalized(_env: napi_env, shared: *mut c_void, _hint: *mut c_void) {
    let shared = unsafe { Arc::from_raw(shared.cast_const().cast::<Shared>()) };
    *shared.tsfn.lock().expect("unpoisoned") = 0;
}

/// `rpcInit(deliver, certificateAuthorities)`: the PEM certificates of
/// `tls.getCACertificates("default")`.
pub(crate) unsafe extern "C" fn rpc_init(env: napi_env, info: napi_callback_info) -> napi_value {
    let [deliver, certificate_authorities] = unsafe { napi::args::<2>(env, info) };
    unsafe {
        CERTIFICATE_AUTHORITIES.get_or_init(|| {
            let mut length = 0;
            napi::napi_get_array_length(env, certificate_authorities, &mut length);
            let mut pem = Vec::new();
            (0..length)
                .filter_map(|i| {
                    let mut element = ptr::null_mut();
                    napi::napi_get_element(env, certificate_authorities, i, &mut element);
                    // Skipped if rustls can't read it, where Node could.
                    (napi::read_utf8(env, element, &mut pem))
                        .then(|| reqwest::Certificate::from_pem(&pem).ok())
                        .flatten()
                })
                .collect()
        });
        let state = crate::instance(env);
        if state.rpc.is_none() {
            let shared = Arc::new(Shared {
                done: Mutex::new(Vec::new()),
                woken: AtomicBool::new(false),
                tsfn: Mutex::new(0),
                shapes: Mutex::default(),
            });
            let mut tsfn = ptr::null_mut();
            let name = napi::latin1(env, b"envio/viem rpc");
            napi_create_threadsafe_function(
                env,
                deliver,
                ptr::null_mut(),
                name,
                0,
                1,
                Arc::into_raw(Arc::clone(&shared)).cast_mut().cast(),
                tsfn_finalized as *mut c_void,
                ptr::null_mut(),
                Some(deliver_all),
                &mut tsfn,
            );
            *shared.tsfn.lock().expect("unpoisoned") = tsfn as usize;
            napi_unref_threadsafe_function(env, tsfn);
            state.rpc = Some(Rpc {
                shared,
                tsfn,
                shapes_sent: 0,
                next_id: 0,
                pending: 0,
                endpoints: Vec::new(),
                schedules: Vec::new(),
                free_endpoints: Vec::new(),
                hex: Vec::new(),
            });
        }
        napi::undefined(env)
    }
}

/// `rpcSend(url, headers, body, maxSize)`: `headers` is `[name, value,
/// ...]`. Returns the request's id.
pub(crate) unsafe extern "C" fn rpc_send(env: napi_env, info: napi_callback_info) -> napi_value {
    let [url, headers, body, max_size] = unsafe { napi::args::<4>(env, info) };
    unsafe {
        let mut text = Vec::new();
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        if !napi::read_utf8(env, url, &mut text) {
            return napi::undefined(env);
        }
        let url = String::from_utf8_lossy(&text).into_owned();
        let mut header_list = Vec::new();
        let mut count = 0;
        napi::napi_get_array_length(env, headers, &mut count);
        for i in 0..count {
            let mut value = ptr::null_mut();
            napi::napi_get_element(env, headers, i, &mut value);
            if !napi::read_utf8(env, value, &mut text) {
                return napi::undefined(env);
            }
            header_list.push(String::from_utf8_lossy(&text).into_owned());
        }
        if !napi::read_utf8(env, body, &mut text) {
            return napi::undefined(env);
        }
        let body = std::mem::take(&mut text);
        let mut max = 0f64;
        napi::napi_get_value_double(env, max_size, &mut max);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a byte count JS gave"
        )]
        let max_size = (max >= 0.0).then_some(max as u64);
        let id = rpc.next_id;
        rpc.next_id = rpc.next_id.wrapping_add(1);
        if rpc.pending == 0 {
            napi_ref_threadsafe_function(env, rpc.tsfn);
        }
        rpc.pending += 1;
        let shared = Arc::clone(&rpc.shared);
        runtime().spawn(async move {
            let done = send(id, &url, &header_list, body, max_size).await;
            shared.finish(Finished::Fetch(done));
        });
        napi::number(env, f64::from(id))
    }
}

/// The message of the `cause` Node's fetch rejects with, as "fetch failed",
/// for a request that failed this way.
fn fetch_failure_cause(error: &reqwest::Error) -> String {
    if error.is_redirect() {
        // undici's, past its 20 redirects.
        return "redirect count exceeded".to_owned();
    }
    error.to_string()
}

async fn send(
    id: u32,
    url: &str,
    headers: &[String],
    body: Vec<u8>,
    max_size: Option<u64>,
) -> Done {
    let failed = |status: u16, message: String| Done {
        id,
        status,
        content_type: None,
        body: message.into_bytes(),
        headers: None,
        status_text: None,
        content_encoding: None,
    };
    let mut request = client().post(url).body(body);
    for pair in headers.as_chunks::<2>().0 {
        request = request.header(&pair[0], &pair[1]);
    }
    let mut response = match request.send().await {
        Ok(response) => response,
        // 8: no connection, so nothing of the request was sent, and Node's
        // fetch may still connect where this client can't (rustls refuses
        // some certificates OpenSSL accepts).
        Err(error) if error.is_connect() => return failed(8, error.to_string()),
        Err(error) => return failed(0, fetch_failure_cause(&error)),
    };
    let status = response.status();
    let content_type = content_type_of(&response);
    let (body, content_encoding) =
        match crate::body::read(&mut response, max_size.unwrap_or(u64::MAX)).await {
            Body::Text(text) => (text, None),
            Body::Encoded(encoding, bytes) => (bytes, Some(encoding)),
            Body::TooLarge(size) => return failed(1, size.to_string()),
            Body::Terminated(error) => return failed(10, error),
        };
    // What viem reads of a failure, and all of a response JS decodes.
    let headers =
        (!status.is_success() || content_encoding.is_some()).then(|| header_pairs(&response));
    Done {
        id,
        status: status.as_u16(),
        content_type,
        body,
        headers,
        status_text: (!status.is_success()).then(|| status_text_of(&response)),
        content_encoding,
    }
}

fn content_type_of(response: &reqwest::Response) -> Option<String> {
    response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

/// `response`'s headers, as `[name, value]` pairs: each value's bytes as
/// Latin-1, as Node's fetch reads them (a `Headers` takes no other).
fn header_pairs(response: &reqwest::Response) -> Vec<(String, String)> {
    response
        .headers()
        .iter()
        .map(|(name, value)| (name.as_str().to_owned(), latin1(value.as_bytes())))
        .collect()
}

/// The reason phrase of `response`'s status line, as Node's fetch's
/// `statusText`: the server's own, read as UTF-8 (its header values are
/// Latin-1). hyper keeps it only where it isn't the status's standard one,
/// and HTTP/2 has none: the standard one, or none.
fn status_text_of(response: &reqwest::Response) -> Box<str> {
    match response.extensions().get::<hyper::ext::ReasonPhrase>() {
        Some(reason) => String::from_utf8_lossy(reason.as_bytes()).into(),
        None => response.status().canonical_reason().unwrap_or("").into(),
    }
}

fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&byte| char::from(byte)).collect()
}

/// Reads a JS string as UTF-8, or `None`.
unsafe fn string(env: napi_env, value: napi_value) -> Option<String> {
    let mut text = Vec::new();
    unsafe { napi::read_utf8(env, value, &mut text) }
        .then(|| String::from_utf8_lossy(&text).into_owned())
}

/// `rpcEndpoint(url, headers, timeoutMs, batchSize, maxSize)`: registers
/// where `rpcCall` and `rpcRequest` send (`maxSize` -1: no limit), and
/// returns its index.
pub(crate) unsafe extern "C" fn rpc_endpoint(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let [url, headers, timeout, batch_size, max_size] = unsafe { napi::args::<5>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let Some(url) = string(env, url) else {
            return napi::undefined(env);
        };
        let mut list = Vec::new();
        let mut count = 0;
        napi::napi_get_array_length(env, headers, &mut count);
        for i in 0..count {
            let mut value = ptr::null_mut();
            napi::napi_get_element(env, headers, i, &mut value);
            let Some(text) = string(env, value) else {
                return napi::undefined(env);
            };
            list.push(text);
        }
        let (mut timeout_ms, mut size) = (0f64, 0u32);
        napi::napi_get_value_double(env, timeout, &mut timeout_ms);
        napi::napi_get_value_uint32(env, batch_size, &mut size);
        let timeout = if timeout_ms > 0.0 {
            std::time::Duration::from_secs_f64(timeout_ms / 1000.0)
        } else {
            std::time::Duration::MAX
        };
        let mut max = -1f64;
        napi::napi_get_value_double(env, max_size, &mut max);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a byte count JS gave"
        )]
        let max_size = (max >= 0.0).then_some(max as u64);
        let endpoint = Arc::new(Endpoint {
            url,
            headers: list,
            timeout,
            batch_size: size as usize,
            max_size,
        });
        let index = match rpc.free_endpoints.pop() {
            Some(index) => {
                rpc.schedules[index as usize] = Schedule::new(size as usize);
                rpc.endpoints[index as usize] = endpoint;
                index
            }
            None => {
                rpc.schedules.push(Schedule::new(size as usize));
                rpc.endpoints.push(endpoint);
                u32::try_from(rpc.endpoints.len() - 1).unwrap_or(u32::MAX)
            }
        };
        napi::number(env, f64::from(index))
    }
}

/// `rpcEndpointDrop(endpoint)`: JS holds `endpoint` no more (its transport
/// was collected), so `rpcEndpoint` may reuse its index. Requests in flight
/// keep the endpoint they were sent with. One with calls still queued,
/// which JS's timers would have kept alive, stays.
pub(crate) unsafe extern "C" fn rpc_endpoint_drop(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let [endpoint] = unsafe { napi::args::<1>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let mut index = 0u32;
        if napi::napi_get_value_uint32(env, endpoint, &mut index) == napi::NAPI_OK
            && rpc
                .schedules
                .get(index as usize)
                .is_some_and(Schedule::is_idle)
            && !rpc.free_endpoints.contains(&index)
        {
            rpc.free_endpoints.push(index);
        }
        napi::undefined(env)
    }
}

/// Characters a JSON string can hold unescaped that hex data, addresses
/// and block tags use.
fn plain(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// `rpcCall(endpoint, to, data, block, plan, multicall, batchSize, client)`:
/// queues `eth_call` of `data` at `to`, at `block` (a tag or hex number),
/// through the multicall3 contract at `multicall` where that is a string,
/// in the multicall batch of the client whose `uid` is `client`.
/// Returns its id, with what JS does next (`START_REQUESTS_TIMER`, ...) in
/// the bits above it, or `undefined` where viem should make the call.
pub(crate) unsafe extern "C" fn rpc_call(env: napi_env, info: napi_callback_info) -> napi_value {
    let [
        endpoint,
        to,
        data,
        block,
        plan,
        multicall,
        batch_size,
        client,
    ] = unsafe { napi::args::<8>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let (mut endpoint_index, mut plan_id) = (0u32, 0u32);
        if napi::napi_get_value_uint32(env, endpoint, &mut endpoint_index) != napi::NAPI_OK
            || napi::napi_get_value_uint32(env, plan, &mut plan_id) != napi::NAPI_OK
            || endpoint_index as usize >= rpc.endpoints.len()
        {
            return napi::undefined(env);
        }
        let (Some(to), Some(data), Some(block)) =
            (string(env, to), string(env, data), string(env, block))
        else {
            return napi::undefined(env);
        };
        if !plain(&to) || !plain(&data) || !plain(&block) {
            return napi::undefined(env);
        }
        let multicall = if napi::is_string(env, multicall) {
            let Some(address) = string(env, multicall).filter(|address| plain(address)) else {
                return napi::undefined(env);
            };
            let mut size = 0u32;
            napi::napi_get_value_uint32(env, batch_size, &mut size);
            Some(Multicall {
                client: string(env, client).unwrap_or_default(),
                address,
                batch_size: size as usize,
            })
        } else {
            None
        };
        let id = rpc.next_id;
        rpc.next_id = rpc.next_id.wrapping_add(1);
        if rpc.pending == 0 {
            napi_ref_threadsafe_function(env, rpc.tsfn);
        }
        rpc.pending += 1;
        let flags = rpc.schedules[endpoint_index as usize].add(Queued {
            id,
            work: Work::Call {
                plan: plan_id,
                to,
                data,
                block,
                multicall,
            },
        });
        napi::number(env, scheduled(id, flags))
    }
}

/// One `eth_call` on the wire: a call of its own, or a multicall3
/// `aggregate3` of several.
struct Wire {
    method: String,
    /// Without brackets; `None` sends no `params`.
    params: Option<String>,
    /// What it answers, as (id, plan); several calls for an `aggregate3`.
    members: Vec<(u32, Option<u32>)>,
    kind: WireKind,
}

#[derive(Clone, Copy, PartialEq)]
enum WireKind {
    Call,
    Aggregate,
    Request,
    /// A request whose result is indexed, its address topics as given.
    IndexedRequest(TopicAddresses),
}

/// `aggregate3((address target, bool allowFailure, bytes callData)[])`,
/// every call allowed to fail: `calls` as (to, data).
fn aggregate3(calls: &[(&str, &str)]) -> Option<String> {
    let word = |out: &mut Vec<u8>, value: usize| {
        let mut bytes = [0u8; 32];
        bytes[24..].copy_from_slice(&(value as u64).to_be_bytes());
        out.extend_from_slice(&bytes);
    };
    let mut tails = Vec::with_capacity(calls.len());
    for (to, call_data) in calls {
        let mut target = Vec::with_capacity(20);
        let mut data = Vec::new();
        if !crate::hex::decode_digits_into(to.strip_prefix("0x")?.as_bytes(), &mut target)
            || target.len() != 20
            || !crate::hex::decode_digits_into(call_data.strip_prefix("0x")?.as_bytes(), &mut data)
        {
            return None;
        }
        let mut tail = vec![0u8; 12];
        tail.extend_from_slice(&target);
        word(&mut tail, 1);
        word(&mut tail, 0x60);
        word(&mut tail, data.len());
        tail.extend_from_slice(&data);
        tail.resize(tail.len().div_ceil(32) * 32, 0);
        tails.push(tail);
    }
    let mut out = vec![0x82, 0xad, 0x56, 0xcb];
    word(&mut out, 0x20);
    word(&mut out, calls.len());
    let mut offset = 32 * calls.len();
    for tail in &tails {
        word(&mut out, offset);
        offset += tail.len();
    }
    for tail in &tails {
        out.extend_from_slice(tail);
    }
    let mut hex = Vec::with_capacity(2 + out.len() * 2);
    crate::hex::encode_into(&mut hex, &out);
    String::from_utf8(hex).ok()
}

/// The `(bool success, bytes returnData)[]` an `aggregate3` returned: each
/// call's bytes where it succeeded with some, `None` where viem should
/// make it: anything this does not read as viem would, such as a `success`
/// word other than 0 or 1, which viem's decoder throws on.
fn aggregate3_results(data: &[u8], count: usize) -> Option<Vec<(bool, Vec<u8>)>> {
    // Offsets are the server's: added checked, never wrapped.
    let word = |at: usize| -> Option<usize> {
        let bytes = data.get(at..at.checked_add(32)?)?;
        if bytes[..24].iter().any(|&b| b != 0) {
            return None;
        }
        usize::try_from(u64::from_be_bytes(bytes[24..].try_into().ok()?)).ok()
    };
    let array = word(0)?;
    if word(array)? != count {
        return None;
    }
    let heads = array.checked_add(32)?;
    (0..count)
        .map(|i| {
            let tuple = heads.checked_add(word(heads.checked_add(32 * i)?)?)?;
            let success = match word(tuple)? {
                0 => false,
                1 => true,
                _ => return None,
            };
            let bytes = tuple.checked_add(word(tuple.checked_add(32)?)?)?;
            let start = bytes.checked_add(32)?;
            let returned = data.get(start..start.checked_add(word(bytes)?)?)?;
            Some((success, returned.to_vec()))
        })
        .collect()
}

/// What JS does after a call is queued or a timer fires, as bits above a
/// call's id in `rpcCall`'s and `rpcRequest`'s number, or `rpcFire`'s:
/// (re)start the JSON-RPC batch's timer, (re)start the multicall batch's
/// timer (its id in the bits from `BATCH_ID_SHIFT`), flush in a microtask.
const START_REQUESTS_TIMER: u32 = 1;
const START_BATCH_TIMER: u32 = 2;
const FLUSH: u32 = 4;
const BATCH_ID_SHIFT: u32 = 3;
/// Multicall batch ids fit in what a JS number holds above a u32 id.
const BATCH_IDS: u32 = 1 << 18;

fn scheduled(id: u32, flags: u32) -> f64 {
    f64::from(id) + f64::from(flags) * 4_294_967_296.0
}

/// A request the next HTTP requests carry: a call or request of its own,
/// or a multicall batch's calls, for one `aggregate3` call.
enum Pending {
    One(Queued),
    Aggregate {
        address: String,
        block: String,
        calls: Vec<Queued>,
    },
}

/// A multicall batch waiting for its timer: viem's scheduler of one
/// multicall3 contract and block.
struct Batch {
    key: BatchKey,
    /// `batchSize`, in hex digits of calldata.
    limit: usize,
    size: usize,
    calls: Vec<Queued>,
}

/// An endpoint's batches, as viem's schedulers keep them: the JSON-RPC
/// batch, sent when its timer fires or a request would take it past
/// `batch_size`, and the multicall batches, each queued in it as one
/// aggregate3 call when its timer fires or a call would take it past its
/// size. JS runs the timers (`setTimeout`, with viem's waits), so they fire
/// in viem's order.
struct Schedule {
    batch_size: usize,
    requests: Vec<Pending>,
    batches: std::collections::HashMap<u32, Batch>,
    batch_ids: std::collections::HashMap<BatchKey, u32>,
    next_batch_id: u32,
    /// The batch the last call joined: calls made together mostly share one.
    last_batch: Option<u32>,
    /// HTTP requests to send at the next flush, in order.
    ready: Vec<Vec<Pending>>,
}

impl Schedule {
    /// Nothing queued, waiting or ready to send.
    fn is_idle(&self) -> bool {
        self.requests.is_empty() && self.batches.is_empty() && self.ready.is_empty()
    }

    fn new(batch_size: usize) -> Self {
        Self {
            batch_size,
            requests: Vec::new(),
            batches: std::collections::HashMap::new(),
            batch_ids: std::collections::HashMap::new(),
            next_batch_id: 0,
            last_batch: None,
            ready: Vec::new(),
        }
    }

    /// Queues `pending` in the JSON-RPC batch, or alone where the endpoint
    /// doesn't batch.
    fn enqueue(&mut self, pending: Pending) -> u32 {
        // JS flushes once for what is ready by then.
        let flush = if self.ready.is_empty() { FLUSH } else { 0 };
        if self.batch_size == 0 {
            self.ready.push(vec![pending]);
            return flush;
        }
        let mut flags = 0;
        if self.requests.len() >= self.batch_size {
            self.ready.push(std::mem::take(&mut self.requests));
            flags |= flush;
        }
        if self.requests.is_empty() {
            flags |= START_REQUESTS_TIMER;
        }
        self.requests.push(pending);
        flags
    }

    fn add(&mut self, call: Queued) -> u32 {
        let (block, multicall, size) = match &call.work {
            Work::Call {
                block,
                multicall: Some(multicall),
                data,
                ..
            } => (block, multicall, data.len() - 2),
            _ => return self.enqueue(Pending::One(call)),
        };
        let last = self.last_batch.filter(|id| {
            self.batches.get(id).is_some_and(|batch| {
                batch.key.address == multicall.address
                    && batch.key.block == *block
                    && batch.key.client == multicall.client
            })
        });
        let key = || BatchKey {
            client: multicall.client.clone(),
            address: multicall.address.clone(),
            block: block.clone(),
        };
        let found = last.or_else(|| self.batch_ids.get(&key()).copied());
        let id = match found {
            Some(id) => id,
            None => {
                let key = key();
                while self.batches.contains_key(&self.next_batch_id) {
                    self.next_batch_id = (self.next_batch_id + 1) % BATCH_IDS;
                }
                let id = self.next_batch_id;
                self.next_batch_id = (id + 1) % BATCH_IDS;
                self.batch_ids.insert(key.clone(), id);
                self.batches.insert(
                    id,
                    Batch {
                        key,
                        limit: multicall.batch_size * 2,
                        size: 0,
                        calls: Vec::new(),
                    },
                );
                id
            }
        };
        let batch = self.batches.get_mut(&id).expect("just found or made");
        let mut flags = 0;
        // A call that would take the batch past its size sends the batch
        // now, and starts the next.
        if !batch.calls.is_empty() && batch.size + size > batch.limit {
            let calls = std::mem::take(&mut batch.calls);
            batch.size = 0;
            let BatchKey { address, block, .. } = batch.key.clone();
            flags |= self.enqueue(Pending::Aggregate {
                address,
                block,
                calls,
            });
        }
        self.last_batch = Some(id);
        let batch = self.batches.get_mut(&id).expect("still there");
        if batch.calls.is_empty() {
            flags |= START_BATCH_TIMER | (id << BATCH_ID_SHIFT);
        }
        batch.calls.push(call);
        batch.size += size;
        flags
    }

    /// The timer of multicall batch `id` fired, or the JSON-RPC batch's
    /// (`None`).
    fn fire(&mut self, id: Option<u32>) -> u32 {
        match id {
            None => {
                if !self.requests.is_empty() {
                    self.ready.push(std::mem::take(&mut self.requests));
                }
                0
            }
            Some(id) => {
                let Some(batch) = self.batches.remove(&id) else {
                    return 0;
                };
                self.batch_ids.remove(&batch.key);
                if batch.calls.is_empty() {
                    return 0;
                }
                let BatchKey { address, block, .. } = batch.key;
                self.enqueue(Pending::Aggregate {
                    address,
                    block,
                    calls: batch.calls,
                })
            }
        }
    }
}

/// `rpcFire(endpoint, batch)`: the timer of multicall batch `batch` (or,
/// for -1, the JSON-RPC batch's) fired. Returns the flags for JS, past
/// `FLUSH`: what is ready goes now.
pub(crate) unsafe extern "C" fn rpc_fire(env: napi_env, info: napi_callback_info) -> napi_value {
    let [endpoint, batch] = unsafe { napi::args::<2>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let mut index = 0u32;
        napi::napi_get_value_uint32(env, endpoint, &mut index);
        let mut id = -1f64;
        napi::napi_get_value_double(env, batch, &mut id);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a batch id this module gave JS"
        )]
        let id = (id >= 0.0).then_some(id as u32);
        let Some(schedule) = rpc.schedules.get_mut(index as usize) else {
            return napi::undefined(env);
        };
        let flags = schedule.fire(id);
        send_ready(rpc, index);
        napi::number(env, f64::from(flags & !FLUSH))
    }
}

/// `rpcFlush(endpoint)`: sends the HTTP requests ready for `endpoint`.
pub(crate) unsafe extern "C" fn rpc_flush(env: napi_env, info: napi_callback_info) -> napi_value {
    let [endpoint] = unsafe { napi::args::<1>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let mut index = 0u32;
        napi::napi_get_value_uint32(env, endpoint, &mut index);
        send_ready(rpc, index);
        napi::undefined(env)
    }
}

/// Sends the endpoint's ready HTTP requests, in order. Encoding and
/// sending run on the runtime thread: the JS thread hands them over and
/// wakes the runtime once.
fn send_ready(rpc: &mut Rpc, index: u32) {
    let (Some(schedule), Some(endpoint)) = (
        rpc.schedules.get_mut(index as usize),
        rpc.endpoints.get(index as usize).cloned(),
    ) else {
        return;
    };
    if schedule.ready.is_empty() {
        return;
    }
    let ready = std::mem::take(&mut schedule.ready);
    let shared = Arc::clone(&rpc.shared);
    runtime().spawn(async move {
        let batched = endpoint.batch_size > 0;
        for request in ready {
            let (chunk, fallbacks) = wires_of(request);
            shared.finish_all(fallbacks.into_iter().map(|(id, plan)| {
                Finished::Call(CallDone {
                    id,
                    plan,
                    data: None,
                    rpc_error: false,
                    whole_result: false,
                    reply: false,
                    index: None,
                })
            }));
            if chunk.is_empty() {
                continue;
            }
            let spread = !batched && chunk.iter().all(|wire| wire.kind != WireKind::Aggregate);
            let send = send_chunk(Arc::clone(&endpoint), Arc::clone(&shared), chunk, batched);
            // Single calls are independent requests: spread them over the
            // lanes. Batches and multicalls stay on this lane, so they go
            // out in the order they were made.
            if spread {
                runtime().spawn(send);
            } else {
                tokio::spawn(send);
            }
        }
    });
}

/// A call viem makes itself: its id and plan.
type Fallback = (u32, Option<u32>);

/// The wires of one HTTP request, aggregate3 calls encoded, and the calls
/// of those that could not be, for viem to make.
fn wires_of(request: Vec<Pending>) -> (Vec<Wire>, Vec<Fallback>) {
    let mut wires = Vec::with_capacity(request.len());
    let mut fallbacks = Vec::new();
    for pending in request {
        match pending {
            Pending::One(Queued { id, work }) => wires.push(match work {
                Work::Request {
                    method,
                    params,
                    indexing,
                } => Wire {
                    method,
                    params,
                    members: vec![(id, None)],
                    kind: match indexing {
                        Some(topic_addresses) => WireKind::IndexedRequest(topic_addresses),
                        None => WireKind::Request,
                    },
                },
                Work::Call {
                    plan,
                    to,
                    data,
                    block,
                    ..
                } => Wire {
                    method: "eth_call".to_owned(),
                    params: Some(format!(r#"{{"data":"{data}","to":"{to}"}},"{block}""#)),
                    members: vec![(id, Some(plan))],
                    kind: WireKind::Call,
                },
            }),
            Pending::Aggregate {
                address,
                block,
                calls,
            } => {
                let members: Vec<(u32, Option<u32>)> = calls
                    .iter()
                    .map(|call| match &call.work {
                        Work::Call { plan, .. } => (call.id, Some(*plan)),
                        Work::Request { .. } => (call.id, None),
                    })
                    .collect();
                let pairs: Vec<(&str, &str)> = calls
                    .iter()
                    .filter_map(|call| match &call.work {
                        Work::Call { to, data, .. } => Some((to.as_str(), data.as_str())),
                        Work::Request { .. } => None,
                    })
                    .collect();
                match aggregate3(&pairs) {
                    Some(data) => wires.push(Wire {
                        method: "eth_call".to_owned(),
                        params: Some(format!(r#"{{"to":"{address}","data":"{data}"}},"{block}""#)),
                        members,
                        kind: WireKind::Aggregate,
                    }),
                    None => fallbacks.extend(members),
                }
            }
        }
    }
    (wires, fallbacks)
}

/// Sends `chunk` in one HTTP request and finishes each of its calls.
async fn send_chunk(endpoint: Arc<Endpoint>, shared: Arc<Shared>, chunk: Vec<Wire>, batched: bool) {
    let results = match send_calls(&endpoint, &shared, &chunk, batched).await {
        Ok(results) => results,
        // Each call gets the response, for viem to read as its own.
        Err(response) => {
            shared.finish_all(chunk.iter().flat_map(|wire| &wire.members).map(|&(id, _)| {
                Finished::Fetch(Done {
                    id,
                    status: response.status,
                    content_type: response.content_type.clone(),
                    body: response.body.clone(),
                    headers: response.headers.clone(),
                    status_text: response.status_text.clone(),
                    content_encoding: response.content_encoding.clone(),
                })
            }));
            return;
        }
    };
    let mut finished = Vec::new();
    for (wire, data) in chunk.iter().zip(results) {
        let data = match data {
            // An indexed request answers one call.
            Some(Answer::Indexed(body, index)) => {
                finished.extend(wire.members.first().map(|&(id, plan)| {
                    Finished::Call(CallDone {
                        id,
                        plan,
                        data: Some(body),
                        rpc_error: false,
                        whole_result: false,
                        reply: false,
                        index: Some(index),
                    })
                }));
                continue;
            }
            data => data,
        };
        // An aggregate3 result that isn't one: each call gets it as the
        // reply, which viem's multicall of the same calls reads.
        let data = match (wire.kind, data) {
            (WireKind::Aggregate, Some(Answer::Result(data))) => {
                match aggregate3_results(&data, wire.members.len()) {
                    // A call's part that failed or returned nothing goes to
                    // viem's call as its part of the multicall's result.
                    Some(parts) => {
                        finished.extend(wire.members.iter().zip(parts).map(
                            |(&(id, plan), (success, returned))| {
                                let answered = success && !returned.is_empty();
                                Finished::Call(CallDone {
                                    id,
                                    plan,
                                    data: Some(if answered {
                                        returned
                                    } else {
                                        part_text(success, &returned)
                                    }),
                                    rpc_error: false,
                                    whole_result: false,
                                    reply: !answered,
                                    index: None,
                                })
                            },
                        ));
                        continue;
                    }
                    None => {
                        let mut text = br#"{"result":""#.to_vec();
                        crate::hex::encode_into(&mut text, &data);
                        text.extend_from_slice(br#""}"#);
                        Some(Answer::Reply(text))
                    }
                }
            }
            (_, data) => data,
        };
        let (answers, rpc_error) = match (wire.kind, data) {
            (WireKind::Request | WireKind::IndexedRequest(_), Some(Answer::Error(json))) => {
                (vec![Some(json)], true)
            }
            (_, Some(Answer::Result(data))) => (vec![Some(data)], false),
            // Each call of the wire gets the reply, to read as viem would.
            (_, Some(Answer::Reply(text))) => {
                finished.extend(wire.members.iter().map(|&(id, plan)| {
                    Finished::Call(CallDone {
                        id,
                        plan,
                        data: Some(text.clone()),
                        rpc_error: false,
                        whole_result: false,
                        reply: true,
                        index: None,
                    })
                }));
                continue;
            }
            (_, _) => (vec![None; wire.members.len()], false),
        };
        finished.extend(
            wire.members
                .iter()
                .zip(answers)
                .map(|(&(id, plan), mut data)| {
                    let index = match (&mut data, wire.kind, rpc_error) {
                        (Some(json), WireKind::IndexedRequest(topic_addresses), false) => {
                            crate::json_index::index(
                                json,
                                &mut shared.shapes.lock().expect("unpoisoned"),
                                topic_addresses,
                            )
                        }
                        _ => None,
                    };
                    Finished::Call(CallDone {
                        id,
                        plan,
                        data,
                        rpc_error,
                        whole_result: wire.kind == WireKind::Call,
                        reply: false,
                        index,
                    })
                }),
        );
    }
    shared.finish_all(finished);
}

/// A JSON-RPC reply's fields. `result` and `error` are `Some` when they
/// are there, `null` included: viem reads a reply with either key as an
/// answer. Read from a JSON object only, as viem reads one: serde's derive
/// would take an array's elements as the fields, in order.
struct Reply<'a> {
    id: Option<serde_json::Value>,
    result: Option<&'a serde_json::value::RawValue>,
    error: Option<&'a serde_json::value::RawValue>,
}

impl<'de> serde::Deserialize<'de> for Reply<'de> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectOnly;
        impl<'de> serde::de::Visitor<'de> for ObjectOnly {
            type Value = Reply<'de>;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("a JSON-RPC reply object")
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                map: A,
            ) -> Result<Reply<'de>, A::Error> {
                let ReplyFields { id, result, error } = serde::Deserialize::deserialize(
                    serde::de::value::MapAccessDeserializer::new(map),
                )?;
                Ok(Reply { id, result, error })
            }
        }
        deserializer.deserialize_map(ObjectOnly)
    }
}

#[derive(serde::Deserialize)]
struct ReplyFields<'a> {
    id: Option<serde_json::Value>,
    #[serde(borrow, default, deserialize_with = "present")]
    result: Option<&'a serde_json::value::RawValue>,
    #[serde(borrow, default, deserialize_with = "present")]
    error: Option<&'a serde_json::value::RawValue>,
}

/// A field that is there, as `Some`: serde's own `Option` reads `null` as
/// `None`.
fn present<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<&'de serde_json::value::RawValue>, D::Error> {
    serde::Deserialize::deserialize(deserializer).map(Some)
}

/// viem's JSON-RPC error for a request of a batch that no reply answers.
const MISSING_RESPONSE: &[u8] = br#"{"code":-32603,"message":"Missing response for request."}"#;

/// A wire call's answer: a call's bytes or a request's `result` JSON, or a
/// request's JSON-RPC `error` JSON.
enum Answer {
    Result(Vec<u8>),
    Error(Vec<u8>),
    /// A whole reply, with its result's `json_index::index_reply`.
    Indexed(Vec<u8>, Vec<i32>),
    /// A call's reply that only viem reads, as a JSON object of its
    /// `result` and `error`.
    Reply(Vec<u8>),
}

/// A call's part of an aggregate3 result, as the JSON object of viem's
/// decoded part.
fn part_text(success: bool, returned: &[u8]) -> Vec<u8> {
    let mut text = format!(r#"{{"success":{success},"returnData":""#).into_bytes();
    crate::hex::encode_into(&mut text, returned);
    text.extend_from_slice(br#""}"#);
    text
}

/// `reply`'s `result` and `error`, those it has, as a JSON object.
fn reply_text(reply: &Reply<'_>) -> Vec<u8> {
    let mut text = b"{".to_vec();
    for (name, value) in [("result", reply.result), ("error", reply.error)] {
        if let Some(value) = value {
            if text.len() > 1 {
                text.push(b',');
            }
            text.extend_from_slice(format!(r#""{name}":"#).as_bytes());
            text.extend_from_slice(value.get().as_bytes());
        }
    }
    text.push(b'}');
    text
}

/// What a request got that only viem knows how to read: an HTTP status
/// outside 200-299, a reply that isn't a JSON-RPC answer, no reply in time
/// (status 9), a reply past the size limit (status 1, its size as `body`),
/// or a connection lost after the request was sent (status 0, the error as
/// `body`). viem's request reads it as the response to its first attempt.
struct Unanswered {
    status: u16,
    content_type: Option<String>,
    body: Vec<u8>,
    headers: Option<Vec<(String, String)>>,
    status_text: Option<Box<str>>,
    content_encoding: Option<Box<str>>,
}

impl Unanswered {
    fn without_response(status: u16, body: String) -> Self {
        Self {
            status,
            content_type: None,
            body: body.into_bytes(),
            headers: None,
            status_text: None,
            content_encoding: None,
        }
    }
}

/// Each wire call's answer, `None` for any that viem should send again; or,
/// for the whole request, what viem should read as its response.
async fn send_calls(
    endpoint: &Endpoint,
    shared: &Shared,
    wires: &[Wire],
    batched: bool,
) -> Result<Vec<Option<Answer>>, Unanswered> {
    let mut body = String::with_capacity(
        wires
            .iter()
            .map(|wire| wire.params.as_ref().map_or(0, String::len) + 64)
            .sum(),
    );
    if batched {
        body.push('[');
    }
    let first_id = NEXT_REQUEST_ID.fetch_add(wires.len() as u64, Ordering::Relaxed);
    for (i, wire) in wires.iter().enumerate() {
        if i > 0 {
            body.push(',');
        }
        let id = first_id + i as u64;
        match &wire.params {
            Some(params) => body.push_str(&format!(
                r#"{{"jsonrpc":"2.0","id":{id},"method":"{}","params":[{params}]}}"#,
                wire.method
            )),
            None => body.push_str(&format!(
                r#"{{"jsonrpc":"2.0","id":{id},"method":"{}"}}"#,
                wire.method
            )),
        }
    }
    if batched {
        body.push(']');
    }
    let failed = || {
        std::iter::repeat_with(|| None)
            .take(wires.len())
            .collect::<Vec<_>>()
    };
    let mut request = client().post(&endpoint.url).body(body);
    for pair in endpoint.headers.as_chunks::<2>().0 {
        request = request.header(&pair[0], &pair[1]);
    }
    let response = async {
        let mut response = match request.send().await {
            Ok(response) => response,
            // Nothing was sent: viem sends it, through `fetch` where this
            // client can't connect.
            Err(error) if error.is_connect() => return Ok(None),
            Err(error) => return Err(Unanswered::without_response(0, fetch_failure_cause(&error))),
        };
        let status = response.status();
        let content_type = content_type_of(&response);
        let max = endpoint.max_size.unwrap_or(u64::MAX);
        let (body, content_encoding) = match crate::body::read(&mut response, max).await {
            Body::Text(text) => (text, None),
            Body::Encoded(encoding, bytes) => (bytes, Some(encoding)),
            Body::TooLarge(size) => return Err(Unanswered::without_response(1, size.to_string())),
            Body::Terminated(error) => return Err(Unanswered::without_response(10, error)),
        };
        let headers =
            (!status.is_success() || content_encoding.is_some()).then(|| header_pairs(&response));
        // An encoded body is JS's to decode, for viem to read.
        let encoded = content_encoding.is_some();
        let response = Unanswered {
            status: status.as_u16(),
            content_type,
            body,
            headers,
            status_text: (!status.is_success()).then(|| status_text_of(&response)),
            content_encoding,
        };
        if status.is_success() && !encoded {
            Ok(Some(response))
        } else {
            Err(response)
        }
    };
    let mut response = match tokio::time::timeout(endpoint.timeout, response).await {
        Ok(Ok(Some(response))) => response,
        Ok(Ok(None)) => return Ok(failed()),
        Ok(Err(unanswered)) => return Err(unanswered),
        Err(_) => return Err(Unanswered::without_response(9, String::new())),
    };
    let bytes = &mut response.body;
    // One request alone: index its result in place, one pass over the
    // reply and no copy of it.
    if let [wire] = wires
        && !batched
        && let WireKind::IndexedRequest(topic_addresses) = wire.kind
        && let Some(index) = crate::json_index::index_reply(
            bytes,
            &mut shared.shapes.lock().expect("unpoisoned"),
            topic_addresses,
        )
    {
        return Ok(vec![Some(Answer::Indexed(std::mem::take(bytes), index))]);
    }
    // A request's result or error as its JSON text; a call's result as the
    // bytes of its hex.
    let data_of = |reply: &Reply<'_>, kind: WireKind| {
        if matches!(kind, WireKind::Request | WireKind::IndexedRequest(_)) {
            // As viem: an `error` that is there fails the request.
            return match (reply.error, reply.result) {
                (Some(error), _) if error.get() != "null" => {
                    Some(Answer::Error(error.get().as_bytes().to_vec()))
                }
                (_, Some(result)) => Some(Answer::Result(result.get().as_bytes().to_vec())),
                // In a batch, viem's request reads it as a result of
                // `undefined`; alone, it is no JSON-RPC response.
                (_, None) if batched => Some(Answer::Reply(reply_text(reply))),
                (_, None) => None,
            };
        }
        let bytes = (|| {
            let digits = reply
                .result?
                .get()
                .strip_prefix("\"0x")?
                .strip_suffix('"')?;
            if digits.is_empty() || digits.len() % 2 != 0 {
                return None;
            }
            let mut out = Vec::with_capacity(digits.len() / 2);
            crate::hex::decode_digits_into(digits.as_bytes(), &mut out).then_some(out)
        })();
        // Anything else (an error, no result, a result that isn't data) is
        // viem's to read: the reply goes back whole.
        Some(match bytes {
            Some(bytes) => Answer::Result(bytes),
            None => Answer::Reply(reply_text(reply)),
        })
    };
    if batched {
        // Fewer replies than requests fail the whole batch, in viem's
        // HTTP client.
        let Ok(replies) = serde_json::from_slice::<Vec<Reply<'_>>>(bytes) else {
            return Err(response);
        };
        if replies.len() < wires.len() {
            return Err(response);
        }
        // As viem: a reply goes to the request of its id, which a server can
        // echo as a string; replies with no requested id fill the requests
        // left without one, in order.
        let mut replied: Vec<Option<&Reply<'_>>> = vec![None; wires.len()];
        let mut unattributed = Vec::new();
        for reply in &replies {
            let id = reply.id.as_ref().and_then(|id| match id {
                serde_json::Value::Number(number) => number.as_u64(),
                serde_json::Value::String(text) => text.parse().ok(),
                _ => None,
            });
            match id
                .and_then(|id| id.checked_sub(first_id))
                .and_then(|i| usize::try_from(i).ok())
                .filter(|&i| i < wires.len())
            {
                Some(i) => replied[i] = Some(reply),
                None => unattributed.push(reply),
            }
        }
        let mut unattributed = unattributed.into_iter();
        Ok(replied
            .into_iter()
            .zip(wires)
            .map(
                |(reply, wire)| match reply.or_else(|| unattributed.next()) {
                    Some(reply) => data_of(reply, wire.kind),
                    // viem's error for a request that no reply answers.
                    None => Some(match wire.kind {
                        WireKind::Request | WireKind::IndexedRequest(_) => {
                            Answer::Error(MISSING_RESPONSE.to_vec())
                        }
                        _ => Answer::Reply([br#"{"error":"#, MISSING_RESPONSE, b"}"].concat()),
                    }),
                },
            )
            .collect())
    } else {
        let answer = serde_json::from_slice::<Reply<'_>>(bytes)
            .ok()
            .and_then(|reply| data_of(&reply, wires[0].kind));
        match answer {
            Some(answer) => Ok(vec![Some(answer)]),
            None => Err(response),
        }
    }
}

/// `rpcRequest(endpoint, method, params, indexing)`: queues a read-only
/// JSON-RPC request (`params` as JSON); its `result` comes
/// back as JSON text (status 4), or its JSON-RPC `error` (status 5). With
/// `indexing` 1, or 2 to checksum its logs' address topics too, a result
/// `json_index` can index comes as status 6: its shapes, its text and its
/// index. A response only viem reads comes as `rpcSend`'s do, status 9
/// for none in time; status 3 has viem send it. Returns its id, with what
/// JS does next in the bits above it (as `rpcCall`'s), or `undefined` where
/// viem should send it.
pub(crate) unsafe extern "C" fn rpc_request(env: napi_env, info: napi_callback_info) -> napi_value {
    let [endpoint, method, params, indexing] = unsafe { napi::args::<4>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let mut endpoint_index = 0u32;
        if napi::napi_get_value_uint32(env, endpoint, &mut endpoint_index) != napi::NAPI_OK
            || endpoint_index as usize >= rpc.endpoints.len()
        {
            return napi::undefined(env);
        }
        let Some(method) = string(env, method) else {
            return napi::undefined(env);
        };
        // `params` is JSON.stringify's array, or `undefined` for none; the
        // wire takes its elements.
        let params = if napi::is_string(env, params) {
            let Some(params) = string(env, params) else {
                return napi::undefined(env);
            };
            let Some(inner) = params.strip_prefix('[').and_then(|p| p.strip_suffix(']')) else {
                return napi::undefined(env);
            };
            Some(inner.to_owned())
        } else {
            None
        };
        if !method
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            return napi::undefined(env);
        }
        let id = rpc.next_id;
        rpc.next_id = rpc.next_id.wrapping_add(1);
        if rpc.pending == 0 {
            napi_ref_threadsafe_function(env, rpc.tsfn);
        }
        rpc.pending += 1;
        let flags = rpc.schedules[endpoint_index as usize].add(Queued {
            id,
            work: Work::Request {
                method,
                params,
                indexing: match napi::uint32(env, indexing) {
                    Some(1) => Some(TopicAddresses::Skipped),
                    Some(2) => Some(TopicAddresses::Checksummed),
                    _ => None,
                },
            },
        });
        napi::number(env, scheduled(id, flags))
    }
}

/// Results this large go to JS as external strings: V8 reads the bytes in
/// place, and they leave the JS heap's young generation alone.
const EXTERNAL_FROM: usize = 4096;

/// Node passes the string's pointer as `data`; the owning `Box<Vec<u8>>`
/// travels as `hint`.
unsafe extern "C" fn free_external_string(env: napi_env, _data: *mut c_void, hint: *mut c_void) {
    let json = unsafe { Box::from_raw(hint.cast::<Vec<u8>>()) };
    let mut total = 0;
    unsafe {
        napi_adjust_external_memory(
            env,
            -i64::try_from(json.capacity()).unwrap_or(i64::MAX),
            &mut total,
        )
    };
}

/// As `free_external_string`, for a buffer: V8 counted its bytes itself.
unsafe extern "C" fn free_external_buffer(_env: napi_env, _data: *mut c_void, hint: *mut c_void) {
    drop(unsafe { Box::from_raw(hint.cast::<Vec<u8>>()) });
}

/// An indexed reply as a Node `Buffer`, external when large, copied
/// otherwise: JS copies each value out of it (`latin1Slice`), so a value an
/// app keeps does not keep the reply alive, as a slice of a string would.
unsafe fn json_buffer(env: napi_env, json: Vec<u8>) -> napi_value {
    let mut result = ptr::null_mut();
    unsafe {
        if json.len() >= EXTERNAL_FROM {
            // No `napi_adjust_external_memory`: V8 counts an array buffer's
            // bytes as external memory itself, and counted twice they made
            // it collect the old generation twice as often.
            let boxed = Box::new(json);
            let (pointer, length) = (boxed.as_ptr().cast_mut(), boxed.len());
            let data = Box::into_raw(boxed);
            if napi_create_external_buffer(
                env,
                length,
                pointer.cast(),
                Some(free_external_buffer),
                data.cast(),
                &mut result,
            ) == napi::NAPI_OK
            {
                return result;
            }
            // External buffers are not allowed (a sandboxed V8): Node did
            // not take the bytes, so they are copied.
            let json = Box::from_raw(data);
            napi_create_buffer_copy(
                env,
                json.len(),
                json.as_ptr().cast(),
                ptr::null_mut(),
                &mut result,
            );
            return result;
        }
        napi_create_buffer_copy(
            env,
            json.len(),
            json.as_ptr().cast(),
            ptr::null_mut(),
            &mut result,
        );
    }
    result
}

/// `json` as a JS string: external when large and ASCII, copied otherwise.
unsafe fn json_string(env: napi_env, json: Vec<u8>) -> napi_value {
    unsafe {
        if json.len() < EXTERNAL_FROM || !json.is_ascii() {
            return if json.is_ascii() {
                napi::latin1(env, &json)
            } else {
                napi::utf8(env, &json)
            };
        }
        // V8 does not see the buffer: report it, or GC runs too rarely and RSS grows.
        let mut total = 0;
        napi_adjust_external_memory(
            env,
            i64::try_from(json.capacity()).unwrap_or(i64::MAX),
            &mut total,
        );
        let boxed = Box::new(json);
        let (pointer, length) = (boxed.as_ptr().cast_mut(), boxed.len());
        let data = Box::into_raw(boxed);
        let mut result = ptr::null_mut();
        let mut copied = false;
        let status = node_api_create_external_string_latin1(
            env,
            pointer.cast(),
            length,
            Some(free_external_string),
            data.cast(),
            &mut result,
            &mut copied,
        );
        // When `copied`, Node has already run the finalizer.
        if status != napi::NAPI_OK {
            free_external_string(env, ptr::null_mut(), data.cast());
            return napi::undefined(env);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::aggregate3_results;

    /// `words` as 32-byte big-endian words.
    fn abi(words: &[u128]) -> Vec<u8> {
        words
            .iter()
            .flat_map(|&word| {
                let mut bytes = [0u8; 32];
                bytes[16..].copy_from_slice(&word.to_be_bytes());
                bytes
            })
            .collect()
    }

    /// One `(bool, bytes)` result: its array's offset, length, the tuple's
    /// offset, then the tuple: `success`, the bytes' offset, their length,
    /// and one word of them.
    fn one(success: u128, tuple_offset: u128, bytes_offset: u128) -> Vec<u8> {
        abi(&[0x20, 1, tuple_offset, success, bytes_offset, 32, 7])
    }

    #[test]
    fn reads_only_what_viem_decodes_and_never_wraps_an_offset() {
        let near_end = u128::from(u64::MAX) - 16;
        let results = [
            one(1, 0x20, 0x40),
            one(0, 0x20, 0x40),
            // viem's decoder throws on a bool word other than 0 or 1.
            one(2, 0x20, 0x40),
            // Offsets that would wrap past `usize::MAX` once added.
            one(1, near_end, 0x40),
            one(1, 0x20, near_end),
        ]
        .map(|data| aggregate3_results(&data, 1));
        let returned = abi(&[7]);
        assert_eq!(
            results,
            [
                Some(vec![(true, returned.clone())]),
                Some(vec![(false, returned)]),
                None,
                None,
                None,
            ]
        );
    }
}

//! The HTTP client behind `envio/viem`'s `http` transport: viem's own
//! transport with its `fetchFn` answered here. Requests run on a small tokio
//! runtime; each finished one is queued, and one thread-safe-function call
//! per event-loop turn hands JS every finished response at once.
//!
//! JS calls `rpcInit(deliver)` once, then `rpcSend(url, headers, body,
//! maxSize)`, which returns the request's id at once. Later `deliver(id,
//! status, contentType, body, headers, statusText)` runs on the JS thread
//! for each response. `status` is the HTTP status; 0 for a request that
//! failed before one, with the error message as `body`; 1 for a body past
//! `maxSize` bytes (-1: no limit), with its size as `body`. `headers`
//! (`[name, value, ...]`) and `statusText` come only for a status outside
//! 200-299, where viem reads them.

use crate::napi::{self, napi_callback_info, napi_env, napi_value};
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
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
    status_text: Option<&'static str>,
}

/// One finished `eth_call` from `rpcCall`: the bytes it returned, or `None`
/// where viem should make the call instead (any failure).
struct CallDone {
    id: u32,
    plan: u32,
    data: Option<Vec<u8>>,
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
}

/// A call waiting for `rpcFlush`.
struct Queued {
    id: u32,
    endpoint: u32,
    plan: u32,
    /// `{"data":...,"to":...},"block"`: the params, without brackets.
    params: String,
}

/// What the runtime's threads share with the JS thread.
struct Shared {
    done: Mutex<Vec<Finished>>,
    /// Set while a wake-up is queued, so finished requests between two
    /// event-loop turns cost one wake-up.
    woken: AtomicBool,
    tsfn: usize,
}

/// One per Node-API environment (the main thread and each worker).
pub(crate) struct Rpc {
    shared: Arc<Shared>,
    next_id: u32,
    pending: u32,
    endpoints: Vec<Arc<Endpoint>>,
    queued: Vec<Queued>,
    /// Scratch for decoding on the JS thread.
    hex: Vec<u8>,
}

/// One thread runs every request: a current-thread runtime, so a finished
/// read wakes no other thread to steal work (55µs of CPU per request with
/// one worker of a multi-thread runtime, 86µs with two).
fn runtime() -> &'static tokio::runtime::Handle {
    static RUNTIME: OnceLock<tokio::runtime::Handle> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("the RPC runtime starts");
        let handle = runtime.handle().clone();
        std::thread::Builder::new()
            .name("envio-viem-rpc".to_owned())
            .spawn(move || runtime.block_on(std::future::pending::<()>()))
            .expect("the RPC thread starts");
        handle
    })
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .build()
            .expect("the RPC client builds")
    })
}

impl Shared {
    fn finish(&self, done: Finished) {
        self.finish_all(std::iter::once(done));
    }

    fn finish_all(&self, done: impl IntoIterator<Item = Finished>) {
        self.done.lock().expect("unpoisoned").extend(done);
        if !self.woken.swap(true, Ordering::AcqRel) {
            // `napi_closing` once the environment is gone: nothing to deliver.
            unsafe {
                napi_call_threadsafe_function(
                    self.tsfn as napi_threadsafe_function,
                    ptr::null_mut(),
                    0,
                )
            };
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
        unsafe { napi_unref_threadsafe_function(env, rpc.shared.tsfn as napi_threadsafe_function) };
    }
    for done in finished {
        let done = match done {
            Finished::Fetch(done) => done,
            Finished::Call(call) => {
                unsafe {
                    let value = match &call.data {
                        Some(data) => crate::decode_with_plan(env, call.plan, data, &mut rpc.hex),
                        None => napi::undefined(env),
                    };
                    let mut kind = 0i32;
                    napi::napi_typeof(env, value, &mut kind);
                    // 0 is napi_undefined.
                    let decoded = kind != 0;
                    let argv = [
                        napi::number(env, f64::from(call.id)),
                        napi::number(env, if decoded { 2.0 } else { 3.0 }),
                        napi::undefined(env),
                        value,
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
            let body = if done.body.is_ascii() {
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
                    .map_or_else(|| napi::undefined(env), |t| napi::latin1(env, t.as_bytes())),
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

/// `rpcInit(deliver)`.
pub(crate) unsafe extern "C" fn rpc_init(env: napi_env, info: napi_callback_info) -> napi_value {
    let [deliver] = unsafe { napi::args::<1>(env, info) };
    unsafe {
        let state = crate::instance(env);
        if state.rpc.is_none() {
            let mut tsfn = ptr::null_mut();
            let name = napi::latin1(env, b"envio/viem rpc");
            napi_create_threadsafe_function(
                env,
                deliver,
                ptr::null_mut(),
                name,
                0,
                1,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                Some(deliver_all),
                &mut tsfn,
            );
            napi_unref_threadsafe_function(env, tsfn);
            state.rpc = Some(Rpc {
                shared: Arc::new(Shared {
                    done: Mutex::new(Vec::new()),
                    woken: AtomicBool::new(false),
                    tsfn: tsfn as usize,
                }),
                next_id: 0,
                pending: 0,
                endpoints: Vec::new(),
                queued: Vec::new(),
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
            napi_ref_threadsafe_function(env, rpc.shared.tsfn as napi_threadsafe_function);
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
    };
    let mut request = client().post(url).body(body);
    for pair in headers.as_chunks::<2>().0 {
        request = request.header(&pair[0], &pair[1]);
    }
    let mut response = match request.send().await {
        Ok(response) => response,
        Err(error) => return failed(0, error.to_string()),
    };
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let headers = (!status.is_success()).then(|| {
        response
            .headers()
            .iter()
            .map(|(name, value)| {
                (
                    name.as_str().to_owned(),
                    String::from_utf8_lossy(value.as_bytes()).into_owned(),
                )
            })
            .collect()
    });
    // As viem's readResponseBody: a declared length past the limit fails
    // before the body is read, a body that grows past it fails once it does.
    if let (Some(max), Some(length)) = (max_size, response.content_length())
        && length > max
    {
        return failed(1, length.to_string());
    }
    let mut bytes =
        Vec::with_capacity(usize::try_from(response.content_length().unwrap_or(0)).unwrap_or(0));
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                bytes.extend_from_slice(&chunk);
                if let Some(max) = max_size
                    && bytes.len() as u64 > max
                {
                    return failed(1, bytes.len().to_string());
                }
            }
            Ok(None) => break,
            Err(error) => return failed(0, error.to_string()),
        }
    }
    Done {
        id,
        status: status.as_u16(),
        content_type,
        body: bytes,
        headers,
        status_text: (!status.is_success()).then(|| status.canonical_reason().unwrap_or("")),
    }
}

/// Reads a JS string as UTF-8, or `None`.
unsafe fn string(env: napi_env, value: napi_value) -> Option<String> {
    let mut text = Vec::new();
    unsafe { napi::read_utf8(env, value, &mut text) }
        .then(|| String::from_utf8_lossy(&text).into_owned())
}

/// `rpcEndpoint(url, headers, timeoutMs, batchSize)`: registers where
/// `rpcCall` sends, and returns its index.
pub(crate) unsafe extern "C" fn rpc_endpoint(
    env: napi_env,
    info: napi_callback_info,
) -> napi_value {
    let [url, headers, timeout, batch_size] = unsafe { napi::args::<4>(env, info) };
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
        rpc.endpoints.push(Arc::new(Endpoint {
            url,
            headers: list,
            timeout,
            batch_size: size as usize,
        }));
        napi::number(
            env,
            f64::from(u32::try_from(rpc.endpoints.len() - 1).unwrap_or(u32::MAX)),
        )
    }
}

/// Characters a JSON string can hold unescaped that hex data, addresses
/// and block tags use.
fn plain(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// `rpcCall(endpoint, to, data, block, plan)`: queues `eth_call` of `data`
/// at `to`, at `block` (a tag or hex number), for `rpcFlush` to send.
/// Returns its id, or `undefined` where viem should make the call.
pub(crate) unsafe extern "C" fn rpc_call(env: napi_env, info: napi_callback_info) -> napi_value {
    let [endpoint, to, data, block, plan] = unsafe { napi::args::<5>(env, info) };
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
        let id = rpc.next_id;
        rpc.next_id = rpc.next_id.wrapping_add(1);
        if rpc.pending == 0 {
            napi_ref_threadsafe_function(env, rpc.shared.tsfn as napi_threadsafe_function);
        }
        rpc.pending += 1;
        rpc.queued.push(Queued {
            id,
            endpoint: endpoint_index,
            plan: plan_id,
            params: format!(r#"{{"data":"{data}","to":"{to}"}},"{block}""#),
        });
        napi::number(env, f64::from(id))
    }
}

/// `rpcFlush(endpoint)`: sends the calls queued for `endpoint`, in
/// JSON-RPC batches where it batches.
pub(crate) unsafe extern "C" fn rpc_flush(env: napi_env, info: napi_callback_info) -> napi_value {
    let [endpoint] = unsafe { napi::args::<1>(env, info) };
    unsafe {
        let Some(rpc) = crate::instance(env).rpc.as_mut() else {
            return napi::undefined(env);
        };
        let mut index = 0u32;
        napi::napi_get_value_uint32(env, endpoint, &mut index);
        let (queued, kept): (Vec<Queued>, Vec<Queued>) = std::mem::take(&mut rpc.queued)
            .into_iter()
            .partition(|call| call.endpoint == index);
        rpc.queued = kept;
        for group in queued.chunk_by(|a, b| a.endpoint == b.endpoint) {
            let endpoint = &rpc.endpoints[group[0].endpoint as usize];
            let size = endpoint.batch_size.max(1);
            for chunk in group.chunks(size) {
                let calls: Vec<(u32, u32, String)> = chunk
                    .iter()
                    .map(|call| (call.id, call.plan, call.params.clone()))
                    .collect();
                let endpoint = Arc::clone(endpoint);
                let shared = Arc::clone(&rpc.shared);
                let batched = endpoint.batch_size > 0;
                runtime().spawn(async move {
                    let results = send_calls(&endpoint, &calls, batched).await;
                    shared.finish_all(
                        calls.iter().zip(results).map(|(&(id, plan, _), data)| {
                            Finished::Call(CallDone { id, plan, data })
                        }),
                    );
                });
            }
        }
        napi::undefined(env)
    }
}

#[derive(serde::Deserialize)]
struct Reply<'a> {
    id: Option<serde_json::Value>,
    #[serde(borrow)]
    result: Option<&'a str>,
}

/// The returned bytes of each call, `None` for any that viem should make.
async fn send_calls(
    endpoint: &Endpoint,
    calls: &[(u32, u32, String)],
    batched: bool,
) -> Vec<Option<Vec<u8>>> {
    let mut body = String::with_capacity(calls.len() * 200);
    if batched {
        body.push('[');
    }
    for (i, (_, _, params)) in calls.iter().enumerate() {
        if i > 0 {
            body.push(',');
        }
        body.push_str(&format!(
            r#"{{"jsonrpc":"2.0","id":{i},"method":"eth_call","params":[{params}]}}"#
        ));
    }
    if batched {
        body.push(']');
    }
    let failed = || vec![None; calls.len()];
    let mut request = client()
        .post(&endpoint.url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body);
    for pair in endpoint.headers.as_chunks::<2>().0 {
        request = request.header(&pair[0], &pair[1]);
    }
    let response = async {
        let response = request.send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        response.bytes().await.ok()
    };
    let Ok(Some(bytes)) = tokio::time::timeout(endpoint.timeout, response).await else {
        return failed();
    };
    let data_of = |reply: &Reply<'_>| {
        let digits = reply.result?.strip_prefix("0x")?;
        if digits.is_empty() || digits.len() % 2 != 0 {
            return None;
        }
        let mut out = Vec::with_capacity(digits.len() / 2);
        crate::hex::decode_digits_into(digits.as_bytes(), &mut out).then_some(out)
    };
    if batched {
        let Ok(replies) = serde_json::from_slice::<Vec<Reply<'_>>>(&bytes) else {
            return failed();
        };
        let mut out = failed();
        for reply in &replies {
            let Some(index) = reply.id.as_ref().and_then(serde_json::Value::as_u64) else {
                continue;
            };
            if let Some(slot) = usize::try_from(index).ok().and_then(|i| out.get_mut(i)) {
                *slot = data_of(reply);
            }
        }
        out
    } else {
        let Ok(reply) = serde_json::from_slice::<Reply<'_>>(&bytes) else {
            return failed();
        };
        vec![data_of(&reply)]
    }
}

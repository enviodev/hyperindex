//! The native half of `envio/viem`. Every export takes JavaScript values
//! straight from Node-API and returns `undefined` for an input it doesn't
//! handle, so envio/viem's JavaScript takes that input on its general path,
//! which returns or throws exactly what viem does.

mod abi;
mod body;
mod hash;
mod hex;
mod json_index;
mod keccak_x;
mod napi;
mod rpc;
mod signature;
mod typed_data;

use napi::{napi_callback_info, napi_env, napi_value};
use std::cell::RefCell;

/// Buffers reused across calls on a thread, so a call allocates nothing.
#[derive(Default)]
struct Scratch {
    text: Vec<u8>,
    bytes: Vec<u8>,
    out: Vec<u8>,
    units: Vec<u16>,
    typed_data: typed_data::Work,
}

thread_local! {
    static SCRATCH: RefCell<Scratch> = RefCell::new(Scratch::default());
}

/// Reads a hash input the way viem's `keccak256` does: a `0x` string is hex
/// (an odd digit count reads as if a `0` led), a `Uint8Array` is its bytes.
/// `false` for anything else, a non-digit included.
unsafe fn read_input(
    env: napi_env,
    value: napi_value,
    text: &mut Vec<u8>,
    bytes: &mut Vec<u8>,
) -> bool {
    bytes.clear();
    if let Some(b) = unsafe { napi::bytes_of(env, value) } {
        bytes.extend_from_slice(b);
        return true;
    }
    if !unsafe { napi::read_utf8(env, value, text) } {
        return false;
    }
    match hex::digits(text) {
        Some(digits) => hex::decode_digits_into(digits, bytes),
        None => false,
    }
}

/// `bytes` as hex text, or as a `Uint8Array` when `to_bytes` is one or true.
/// `to_bytes` value that asks for the digest in the scratch buffer.
const SCRATCH_OUT: u32 = 2;

unsafe fn output(
    env: napi_env,
    bytes: &[u8],
    to_bytes: napi_value,
    out: &mut Vec<u8>,
) -> napi_value {
    // `to_bytes` is `SCRATCH_OUT` for the scratch buffer, `true` for a fresh
    // `Uint8Array`, else hex.
    let mut mode = 0u32;
    if unsafe { napi::napi_get_value_uint32(env, to_bytes, &mut mode) } == napi::NAPI_OK
        && mode == SCRATCH_OUT
    {
        let state = unsafe { instance(env) };
        if bytes.len() <= state.scratch_len {
            // The buffer's memory stays put: `scratch_ref` keeps it alive and
            // a non-resizable `ArrayBuffer` never moves its backing store.
            unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), state.scratch, bytes.len()) };
            return unsafe { napi::boolean(env, true) };
        }
        return unsafe { napi::uint8_array(env, bytes) };
    }
    if unsafe { napi::truthy_bool(env, to_bytes) } {
        return unsafe { napi::uint8_array(env, bytes) };
    }
    out.clear();
    hex::encode_into(out, bytes);
    unsafe { napi::latin1(env, out) }
}

/// Reads what viem's `keccak256`, `sha256` and `ripemd160` hash: a `0x`
/// string of hex digits is their bytes (an odd count reads as if a `0` led),
/// any other string its UTF-8 bytes, a `Uint8Array` its bytes. `false` for
/// anything else, which noble refuses.
unsafe fn read_digest_input(
    env: napi_env,
    value: napi_value,
    text: &mut Vec<u8>,
    bytes: &mut Vec<u8>,
) -> bool {
    bytes.clear();
    if let Some(b) = unsafe { napi::bytes_of(env, value) } {
        bytes.extend_from_slice(b);
        return true;
    }
    if !unsafe { napi::read_utf8(env, value, text) } {
        return false;
    }
    if let Some(digits) = hex::digits(text)
        && hex::decode_digits_into(digits, bytes)
    {
        return true;
    }
    bytes.clear();
    bytes.extend_from_slice(text);
    true
}

macro_rules! digest_export {
    ($name:ident, $digest:path) => {
        unsafe extern "C" fn $name(env: napi_env, info: napi_callback_info) -> napi_value {
            let [value, to_bytes] = unsafe { napi::args::<2>(env, info) };
            SCRATCH.with_borrow_mut(|s| unsafe {
                if !read_digest_input(env, value, &mut s.text, &mut s.bytes) {
                    return napi::undefined(env);
                }
                let digest = $digest(&s.bytes);
                output(env, &digest, to_bytes, &mut s.out)
            })
        }
    };
}

digest_export!(keccak256, hash::keccak);
digest_export!(sha256, hash::sha256);
digest_export!(ripemd160, hash::ripemd160);

/// `hashTypedData` from a job program that JS wrote (see `typed_data`):
/// the `0x` hex of the digest, or `undefined` where the program is malformed
/// or an address in it fails viem's strict `isAddress`.
unsafe extern "C" fn typed_data_hash(env: napi_env, info: napi_callback_info) -> napi_value {
    let [program] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf16(env, program, &mut s.units) {
            return napi::undefined(env);
        }
        match typed_data::run(&s.units, &mut s.typed_data) {
            Some(digest) => {
                s.out.clear();
                hex::encode_into(&mut s.out, &digest);
                napi::latin1(env, &s.out)
            }
            None => napi::undefined(env),
        }
    })
}

/// `0x` and 40 hex digits of any case, checksummed; `undefined` otherwise.
unsafe extern "C" fn checksum_address(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, value, &mut s.text) {
            return napi::undefined(env);
        }
        let mut out = [0u8; 42];
        match hex::digits(&s.text).and_then(|d| hash::checksum_into(d, &mut out)) {
            Some(()) => napi::latin1(env, &out),
            None => napi::undefined(env),
        }
    })
}

/// viem's `isAddress` in one call: 0 when `value` is not `0x` and 40 hex
/// digits, 1 when it has no uppercase digit, 2 when it is mixed case and
/// matches its checksum, 3 when mixed case and it doesn't.
unsafe extern "C" fn address_kind(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        let kind = if napi::read_utf8(env, value, &mut s.text) {
            hash::address_kind(&s.text)
        } else {
            0
        };
        napi::number(env, f64::from(kind))
    })
}

/// The ABI word of an address (`0x` first when `prefixed`): 24 zeros and its
/// lowercased digits, or `undefined` where viem's strict `isAddress` fails.
unsafe extern "C" fn address_word(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value, prefixed] = unsafe { napi::args::<2>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, value, &mut s.text)
            || !matches!(hash::address_kind(&s.text), 1 | 2)
        {
            return napi::undefined(env);
        }
        let mut word = [b'0'; 66];
        let start = if napi::truthy_bool(env, prefixed) {
            word[1] = b'x';
            0
        } else {
            2
        };
        for (out, digit) in word[26..].iter_mut().zip(&s.text[2..]) {
            *out = digit.to_ascii_lowercase();
        }
        napi::latin1(env, &word[start..])
    })
}

/// `topicAddress` of each topic of an array, hashed eight at a time, as an
/// array of strings, or `undefined` unless every one is an address topic.
/// Each address is a string of its own: a slice of one string of them all
/// would keep every address alive while any one is kept.
unsafe extern "C" fn topic_addresses(env: napi_env, info: napi_callback_info) -> napi_value {
    let [topics] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        let mut count = 0u32;
        if napi::napi_get_array_length(env, topics, &mut count) != 0 {
            return napi::undefined(env);
        }
        let mut lowers = vec![[0u8; 40]; count as usize];
        for (i, lower) in (0..count).zip(lowers.iter_mut()) {
            let mut topic = std::ptr::null_mut();
            napi::napi_get_element(env, topics, i, &mut topic);
            if !napi::read_utf8(env, topic, &mut s.text) {
                return napi::undefined(env);
            }
            // `0x` and 64 hex digits, the address in the last 40.
            match hex::digits(&s.text) {
                Some(digits)
                    if digits.len() == 64
                        && digits.iter().all(|&d| hex::DIGIT[usize::from(d)] != 0xff) =>
                {
                    for (l, d) in lower.iter_mut().zip(&digits[24..]) {
                        *l = d.to_ascii_lowercase();
                    }
                }
                _ => return napi::undefined(env),
            }
        }
        let mut out = vec![[0u8; 42]; lowers.len()];
        hash::checksums(&lowers, &mut out);
        let addresses = napi::array(env, out.len());
        for (i, address) in out.iter().enumerate() {
            napi::set_element(env, addresses, i, napi::latin1(env, address));
        }
        addresses
    })
}

/// The checksummed address in an event topic (its last 20 bytes), or
/// `undefined` unless the topic is `0x` and 64 hex digits.
unsafe extern "C" fn topic_address(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, value, &mut s.text) {
            return napi::undefined(env);
        }
        s.bytes.clear();
        let decoded = hex::digits(&s.text)
            .filter(|digits| digits.len() == 64)
            .is_some_and(|digits| hex::decode_digits_into(digits, &mut s.bytes));
        match s
            .bytes
            .get(12..32)
            .and_then(|tail| <&[u8; 20]>::try_from(tail).ok())
        {
            Some(address) if decoded => napi::latin1(env, &hash::checksum_bytes(address)),
            _ => napi::undefined(env),
        }
    })
}

macro_rules! text_hash_export {
    ($name:ident, $hash:path) => {
        unsafe extern "C" fn $name(env: napi_env, info: napi_callback_info) -> napi_value {
            let [value, to_bytes] = unsafe { napi::args::<2>(env, info) };
            SCRATCH.with_borrow_mut(|s| unsafe {
                if !napi::read_utf8(env, value, &mut s.text) {
                    return napi::undefined(env);
                }
                let digest = $hash(&s.text);
                output(env, &digest, to_bytes, &mut s.out)
            })
        }
    };
}

text_hash_export!(labelhash, hash::labelhash);

/// `toSignatureHash` of a signature string: keccak256 of its normalized
/// form, or `undefined` where viem's normalizer throws.
unsafe extern "C" fn signature_hash(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, value, &mut s.text) {
            return napi::undefined(env);
        }
        let Some(normalized) = hash::normalize_signature(&s.text) else {
            return napi::undefined(env);
        };
        s.out.clear();
        hex::encode_into(&mut s.out, &hash::keccak(&normalized));
        napi::latin1(env, &s.out)
    })
}
// keccak256 of a string's UTF-8 bytes: `keccak256(stringToHex(s))`.
text_hash_export!(keccak_utf8, hash::keccak);
text_hash_export!(namehash, hash::namehash);
// A string message is its UTF-8 bytes.
text_hash_export!(hash_message, hash::hash_message);

/// `hashMessage({ raw })`: the raw message as hex or bytes.
unsafe extern "C" fn hash_raw_message(env: napi_env, info: napi_callback_info) -> napi_value {
    let [value, to_bytes] = unsafe { napi::args::<2>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !read_input(env, value, &mut s.text, &mut s.bytes) {
            return napi::undefined(env);
        }
        let digest = hash::hash_message(&s.bytes);
        output(env, &digest, to_bytes, &mut s.out)
    })
}

/// 20 bytes of a `0x`-prefixed 40-digit address string.
unsafe fn read_address(env: napi_env, value: napi_value, text: &mut Vec<u8>) -> Option<[u8; 20]> {
    if !unsafe { napi::read_utf8(env, value, text) } {
        return None;
    }
    let digits = hex::digits(text)?;
    if digits.len() != 40 {
        return None;
    }
    let mut bytes = Vec::with_capacity(20);
    hex::decode_digits_into(digits, &mut bytes).then_some(())?;
    bytes.try_into().ok()
}

/// `getContractAddress` for CREATE: `from` and a non-negative bigint nonce.
unsafe extern "C" fn create_address(env: napi_env, info: napi_callback_info) -> napi_value {
    let [from, nonce] = unsafe { napi::args::<2>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        let Some(from) = read_address(env, from, &mut s.text) else {
            return napi::undefined(env);
        };
        let Some((false, words)) = napi::read_bigint(env, nonce) else {
            return napi::undefined(env);
        };
        let mut be: Vec<u8> = words.iter().rev().flat_map(|w| w.to_be_bytes()).collect();
        let lead = be.iter().take_while(|&&b| b == 0).count();
        be.drain(..lead);
        napi::latin1(env, &hash::create_address(&from, &be))
    })
}

/// `getContractAddress` for CREATE2: `from`, a salt of at most 32 bytes and
/// the bytecode hash, each hex or bytes.
unsafe extern "C" fn create2_address(env: napi_env, info: napi_callback_info) -> napi_value {
    let [from, salt, bytecode_hash] = unsafe { napi::args::<3>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        let Some(from) = read_address(env, from, &mut s.text) else {
            return napi::undefined(env);
        };
        if !read_input(env, salt, &mut s.text, &mut s.bytes) || s.bytes.len() > 32 {
            return napi::undefined(env);
        }
        let mut padded = [0u8; 32];
        padded[32 - s.bytes.len()..].copy_from_slice(&s.bytes);
        if !read_input(env, bytecode_hash, &mut s.text, &mut s.bytes) {
            return napi::undefined(env);
        }
        napi::latin1(env, &hash::create2_address(&from, &padded, &s.bytes))
    })
}

/// State an environment keeps between calls: the compiled ABI plans, whose
/// interned keys belong to it.
pub(crate) struct Instance {
    plans: Vec<abi::Plan>,
    /// `(...values) => values`, which builds decoded arrays.
    collect: napi::napi_ref,
    /// The decoder's value stack, reused across calls.
    stack: Vec<napi_value>,
    /// The `Uint8Array` digests are written to when JS asks for bytes, held
    /// by `scratch_ref`: JS copies the result out with `slice`, which is
    /// cheaper than any way of creating a `Uint8Array` from here.
    scratch_ref: napi::napi_ref,
    scratch: *mut u8,
    scratch_len: usize,
    /// The RPC client's state, once `rpcInit` ran.
    rpc: Option<rpc::Rpc>,
}

impl Default for Instance {
    fn default() -> Self {
        Instance {
            plans: Vec::new(),
            collect: std::ptr::null_mut(),
            stack: Vec::new(),
            scratch_ref: std::ptr::null_mut(),
            scratch: std::ptr::null_mut(),
            scratch_len: 0,
            rpc: None,
        }
    }
}

unsafe extern "C" fn drop_instance(
    _env: napi_env,
    data: *mut std::ffi::c_void,
    _hint: *mut std::ffi::c_void,
) {
    drop(unsafe { Box::from_raw(data.cast::<Instance>()) });
}

pub(crate) unsafe fn instance<'a>(env: napi_env) -> &'a mut Instance {
    let mut data = std::ptr::null_mut();
    unsafe {
        napi::napi_get_instance_data(env, &mut data);
        &mut *data.cast::<Instance>()
    }
}

/// Compiles a parameter list (`JSON.stringify(params, ["type", "name",
/// "components"])`) and returns its plan id, or -1 when viem has to decode it.
unsafe extern "C" fn abi_plan(env: napi_env, info: napi_callback_info) -> napi_value {
    let [json] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, json, &mut s.text) {
            return napi::number(env, -1.0);
        }
        let Some(plan) = abi::compile_params(&s.text) else {
            return napi::number(env, -1.0);
        };
        let plans = &mut instance(env).plans;
        plans.push(plan);
        napi::number(
            env,
            f64::from(u32::try_from(plans.len() - 1).unwrap_or(u32::MAX)),
        )
    })
}

/// The keys of a plan's named tuples: `abiPlanBuilders` takes one object
/// builder for each, in this order.
unsafe extern "C" fn abi_plan_keys(env: napi_env, info: napi_callback_info) -> napi_value {
    let [plan] = unsafe { napi::args::<1>(env, info) };
    unsafe {
        let mut id = 0u32;
        napi::napi_get_value_uint32(env, plan, &mut id);
        let Some(plan) = instance(env).plans.get(id as usize) else {
            return napi::undefined(env);
        };
        let out = napi::array(env, plan.tuple_keys.len());
        for (i, keys) in plan.tuple_keys.iter().enumerate() {
            let list = napi::array(env, keys.len());
            for (j, key) in keys.iter().enumerate() {
                napi::set_element(env, list, j, napi::utf8(env, key.as_bytes()));
            }
            napi::set_element(env, out, i, list);
        }
        out
    }
}

unsafe extern "C" fn abi_plan_builders(env: napi_env, info: napi_callback_info) -> napi_value {
    let [plan, builders] = unsafe { napi::args::<2>(env, info) };
    unsafe {
        let mut id = 0u32;
        napi::napi_get_value_uint32(env, plan, &mut id);
        let Some(plan) = instance(env).plans.get_mut(id as usize) else {
            return napi::undefined(env);
        };
        let mut count = 0u32;
        napi::napi_get_array_length(env, builders, &mut count);
        plan.builders = (0..count)
            .map(|i| {
                let mut f = std::ptr::null_mut();
                napi::napi_get_element(env, builders, i, &mut f);
                let mut r = std::ptr::null_mut();
                napi::napi_create_reference(env, f, 1, &mut r);
                r
            })
            .collect();
        napi::undefined(env)
    }
}

/// Takes the JS helpers the decoder calls: `(...values) => values`.
unsafe extern "C" fn init(env: napi_env, info: napi_callback_info) -> napi_value {
    let [collect, scratch] = unsafe { napi::args::<2>(env, info) };
    unsafe {
        let state = instance(env);
        napi::napi_create_reference(env, collect, 1, &mut state.collect);
        if let Some(bytes) = napi::bytes_of(env, scratch) {
            napi::napi_create_reference(env, scratch, 1, &mut state.scratch_ref);
            state.scratch = bytes.as_ptr().cast_mut();
            state.scratch_len = bytes.len();
        }
        napi::undefined(env)
    }
}

/// `decodeAbiParameters(plan, data)`, `data` hex or bytes, read from byte
/// `offset` on.
unsafe extern "C" fn abi_decode(env: napi_env, info: napi_callback_info) -> napi_value {
    let [plan, data, offset] = unsafe { napi::args::<3>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        let mut id = 0u32;
        if napi::napi_get_value_uint32(env, plan, &mut id) != napi::NAPI_OK
            || !read_input(env, data, &mut s.text, &mut s.bytes)
        {
            return napi::undefined(env);
        }
        let mut skip = 0u32;
        if !offset.is_null() {
            napi::napi_get_value_uint32(env, offset, &mut skip);
        }
        let Some(bytes) = s.bytes.get(skip as usize..) else {
            return napi::undefined(env);
        };
        decode_with_plan(env, id, bytes, &mut s.out)
    })
}

/// The values `bytes` decode to by plan `id`, or `undefined`. `hex` is a
/// scratch buffer.
pub(crate) unsafe fn decode_with_plan(
    env: napi_env,
    id: u32,
    bytes: &[u8],
    hex: &mut Vec<u8>,
) -> napi_value {
    unsafe {
        let state = instance(env);
        let Some(plan) = state.plans.get(id as usize) else {
            return napi::undefined(env);
        };
        if plan.builders.len() != plan.tuple_keys.len() {
            return napi::undefined(env);
        }
        let mut builder = abi::Builder {
            env,
            hex: std::mem::take(hex),
            stack: std::mem::take(&mut state.stack),
            collect: napi::reference_value(env, state.collect),
            builders: &plan.builders,
        };
        let result = abi::decode(&mut builder, &plan.params, bytes);
        *hex = builder.hex;
        builder.stack.clear();
        state.stack = builder.stack;
        result.unwrap_or_else(|abi::Bail| napi::undefined(env))
    }
}

/// The Node-API version this addon is written against: 10 lets a reference
/// hold a primitive, such as an interned property key. Node 22.14 has it.
/// The public key or address that signed: hex, or when `as_address` the
/// checksummed address.
/// The recovered key (or, `as_address`, its address) as hex; for a failure,
/// `undefined` where the signature is invalid, 1 where `r` is no point's
/// x-coordinate and 2 where the point is at infinity.
unsafe fn recovered(
    env: napi_env,
    key: Result<[u8; 65], signature::RecoverFailure>,
    as_address: napi_value,
    out: &mut Vec<u8>,
) -> napi_value {
    let key = match key {
        Ok(key) => key,
        Err(signature::RecoverFailure::Invalid) => return unsafe { napi::undefined(env) },
        Err(signature::RecoverFailure::NotOnCurve) => return unsafe { napi::number(env, 1.0) },
        Err(signature::RecoverFailure::Infinity) => return unsafe { napi::number(env, 2.0) },
    };
    if unsafe { napi::truthy_bool(env, as_address) } {
        return unsafe { napi::latin1(env, &hash::checksum_bytes(&signature::address_of(&key))) };
    }
    out.clear();
    hex::encode_into(out, &key);
    unsafe { napi::latin1(env, out) }
}

/// 32 bytes from exactly 64 hex digits of either case, no `0x`.
fn digits32(text: &[u8], bytes: &mut Vec<u8>) -> Option<[u8; 32]> {
    bytes.clear();
    if text.len() != 64 || !hex::decode_digits_into(text, bytes) {
        return None;
    }
    <[u8; 32]>::try_from(bytes.as_slice()).ok()
}

/// viem's `sign` of a hash with a private key, each 64 hex digits without
/// `0x`: `r` and `s` as 128 lowercase hex digits, then the recovery bit as
/// `0` or `1`. `undefined` where noble's `sign` must decide (and maybe throw).
unsafe extern "C" fn sign(env: napi_env, info: napi_callback_info) -> napi_value {
    let [hash, private_key] = unsafe { napi::args::<2>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, hash, &mut s.text) {
            return napi::undefined(env);
        }
        let Some(hash) = digits32(&s.text, &mut s.bytes) else {
            return napi::undefined(env);
        };
        if !napi::read_utf8(env, private_key, &mut s.text) {
            return napi::undefined(env);
        }
        let Some((r_s, bit)) =
            digits32(&s.text, &mut s.bytes).and_then(|key| signature::sign(&hash, &key))
        else {
            return napi::undefined(env);
        };
        s.out.clear();
        hex::encode_into(&mut s.out, &r_s);
        s.out.push(b'0' + bit);
        napi::latin1(env, &s.out[2..])
    })
}

/// The `0x`-prefixed uncompressed public key of a private key of 64 hex
/// digits without `0x`, then its checksummed address: 174 characters.
/// `undefined` where noble's `getPublicKey` must decide (and maybe throw).
unsafe extern "C" fn public_key(env: napi_env, info: napi_callback_info) -> napi_value {
    let [private_key] = unsafe { napi::args::<1>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !napi::read_utf8(env, private_key, &mut s.text) {
            return napi::undefined(env);
        }
        let Some(key) = digits32(&s.text, &mut s.bytes).and_then(|key| signature::public_key(&key))
        else {
            return napi::undefined(env);
        };
        s.out.clear();
        hex::encode_into(&mut s.out, &key);
        s.out
            .extend_from_slice(&hash::checksum_bytes(&signature::address_of(&key)));
        napi::latin1(env, &s.out)
    })
}

/// `recoverPublicKey` for a 32-byte hash and a 65-byte signature (hex or
/// bytes) whose last byte is 0, 1, 27 or 28.
unsafe extern "C" fn recover(env: napi_env, info: napi_callback_info) -> napi_value {
    let [hash, sig, as_address] = unsafe { napi::args::<3>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !read_input(env, hash, &mut s.text, &mut s.bytes) {
            return napi::undefined(env);
        }
        let Ok(hash) = <[u8; 32]>::try_from(s.bytes.as_slice()) else {
            return napi::undefined(env);
        };
        if !read_input(env, sig, &mut s.text, &mut s.bytes) || s.bytes.len() != 65 {
            return napi::undefined(env);
        }
        let bit = match s.bytes[64] {
            0 | 27 => 0,
            1 | 28 => 1,
            _ => return napi::undefined(env),
        };
        let Ok(r_s) = <[u8; 64]>::try_from(&s.bytes[..64]) else {
            return napi::undefined(env);
        };
        let key = signature::recover(&hash, &r_s, bit);
        recovered(env, key, as_address, &mut s.out)
    })
}

/// `recoverPublicKey` for a 32-byte hash, `r` and `s` as hex of at most 32
/// bytes, and a recovery bit of 0 or 1.
unsafe extern "C" fn recover_parts(env: napi_env, info: napi_callback_info) -> napi_value {
    let [hash, r, s_value, bit, as_address] = unsafe { napi::args::<5>(env, info) };
    SCRATCH.with_borrow_mut(|s| unsafe {
        if !read_input(env, hash, &mut s.text, &mut s.bytes) {
            return napi::undefined(env);
        }
        let Ok(hash) = <[u8; 32]>::try_from(s.bytes.as_slice()) else {
            return napi::undefined(env);
        };
        let mut r_s = [0u8; 64];
        for (half, value) in [(0, r), (32, s_value)] {
            if !napi::is_string(env, value)
                || !read_input(env, value, &mut s.text, &mut s.bytes)
                || s.bytes.len() > 32
            {
                return napi::undefined(env);
            }
            r_s[half + 32 - s.bytes.len()..half + 32].copy_from_slice(&s.bytes);
        }
        let mut b = 2u32;
        napi::napi_get_value_uint32(env, bit, &mut b);
        let Ok(b) = u8::try_from(b) else {
            return napi::undefined(env);
        };
        if b > 1 {
            return napi::undefined(env);
        }
        let key = signature::recover(&hash, &r_s, b);
        recovered(env, key, as_address, &mut s.out)
    })
}

#[unsafe(no_mangle)]
extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    10
}

#[unsafe(no_mangle)]
unsafe extern "C" fn napi_register_module_v1(env: napi_env, exports: napi_value) -> napi_value {
    let exports_list: &[(&str, napi::napi_callback)] = &[
        ("keccak256", keccak256),
        ("sha256", sha256),
        ("ripemd160", ripemd160),
        ("checksumAddress", checksum_address),
        ("topicAddress", topic_address),
        ("topicAddresses", topic_addresses),
        ("addressKind", address_kind),
        ("addressWord", address_word),
        ("labelhash", labelhash),
        ("signatureHash", signature_hash),
        ("keccakUtf8", keccak_utf8),
        ("typedDataHash", typed_data_hash),
        ("namehash", namehash),
        ("hashMessage", hash_message),
        ("hashRawMessage", hash_raw_message),
        ("createAddress", create_address),
        ("create2Address", create2_address),
        ("abiPlan", abi_plan),
        ("abiDecode", abi_decode),
        ("abiPlanKeys", abi_plan_keys),
        ("abiPlanBuilders", abi_plan_builders),
        ("init", init),
        ("sign", sign),
        ("publicKey", public_key),
        ("recover", recover),
        ("recoverParts", recover_parts),
        ("rpcInit", rpc::rpc_init),
        ("rpcSend", rpc::rpc_send),
        ("rpcEndpoint", rpc::rpc_endpoint),
        ("rpcEndpointDrop", rpc::rpc_endpoint_drop),
        ("rpcCall", rpc::rpc_call),
        ("rpcFire", rpc::rpc_fire),
        ("rpcFlush", rpc::rpc_flush),
        ("rpcRequest", rpc::rpc_request),
    ];
    let state = Box::into_raw(Box::<Instance>::default());
    unsafe { napi::napi_set_instance_data(env, state.cast(), drop_instance, std::ptr::null_mut()) };
    for &(name, f) in exports_list {
        unsafe { napi::export(env, exports, name, f) };
    }
    exports
}

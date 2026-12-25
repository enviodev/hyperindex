//! The Node-API calls this addon makes, declared directly: each hot call is
//! one C call into Node, with no conversion layer between.
#![expect(non_camel_case_types, reason = "Node-API's own C names")]

use std::ffi::{c_char, c_void};
use std::ptr;

pub(crate) type napi_env = *mut c_void;
pub(crate) type napi_value = *mut c_void;
pub(crate) type napi_callback_info = *mut c_void;
pub(crate) type napi_status = i32;
pub(crate) type napi_callback = unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value;

pub(crate) const NAPI_OK: napi_status = 0;
// napi_valuetype
pub(crate) const NAPI_STRING: i32 = 4;
// napi_typedarray_type
pub(crate) const NAPI_UINT8_ARRAY: i32 = 1;
pub(crate) const NAPI_INT32_ARRAY: i32 = 5;

unsafe extern "C" {
    pub(crate) fn napi_get_cb_info(
        env: napi_env,
        info: napi_callback_info,
        argc: *mut usize,
        argv: *mut napi_value,
        this_arg: *mut napi_value,
        data: *mut *mut c_void,
    ) -> napi_status;
    pub(crate) fn napi_typeof(env: napi_env, value: napi_value, result: *mut i32) -> napi_status;
    pub(crate) fn napi_get_value_string_utf8(
        env: napi_env,
        value: napi_value,
        buf: *mut c_char,
        bufsize: usize,
        result: *mut usize,
    ) -> napi_status;
    pub(crate) fn napi_get_value_string_utf16(
        env: napi_env,
        value: napi_value,
        buf: *mut u16,
        bufsize: usize,
        result: *mut usize,
    ) -> napi_status;
    pub(crate) fn napi_create_string_latin1(
        env: napi_env,
        s: *const c_char,
        length: usize,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_create_string_utf8(
        env: napi_env,
        s: *const c_char,
        length: usize,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_typedarray_info(
        env: napi_env,
        typedarray: napi_value,
        kind: *mut i32,
        length: *mut usize,
        data: *mut *mut c_void,
        arraybuffer: *mut napi_value,
        byte_offset: *mut usize,
    ) -> napi_status;
    pub(crate) fn napi_create_arraybuffer(
        env: napi_env,
        byte_length: usize,
        data: *mut *mut c_void,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_create_typedarray(
        env: napi_env,
        kind: i32,
        length: usize,
        arraybuffer: napi_value,
        byte_offset: usize,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_create_bigint_words(
        env: napi_env,
        sign_bit: i32,
        word_count: usize,
        words: *const u64,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_value_bigint_words(
        env: napi_env,
        value: napi_value,
        sign_bit: *mut i32,
        word_count: *mut usize,
        words: *mut u64,
    ) -> napi_status;
    pub(crate) fn napi_get_value_double(
        env: napi_env,
        value: napi_value,
        result: *mut f64,
    ) -> napi_status;
    pub(crate) fn napi_get_value_uint32(
        env: napi_env,
        value: napi_value,
        result: *mut u32,
    ) -> napi_status;
    pub(crate) fn napi_get_value_bool(
        env: napi_env,
        value: napi_value,
        result: *mut bool,
    ) -> napi_status;
    pub(crate) fn napi_create_double(
        env: napi_env,
        value: f64,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_boolean(
        env: napi_env,
        value: bool,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_undefined(env: napi_env, result: *mut napi_value) -> napi_status;
    pub(crate) fn napi_create_array_with_length(
        env: napi_env,
        length: usize,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_set_element(
        env: napi_env,
        object: napi_value,
        index: u32,
        value: napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_element(
        env: napi_env,
        object: napi_value,
        index: u32,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_get_array_length(
        env: napi_env,
        value: napi_value,
        result: *mut u32,
    ) -> napi_status;
    pub(crate) fn napi_create_function(
        env: napi_env,
        utf8name: *const c_char,
        length: usize,
        cb: napi_callback,
        data: *mut c_void,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_set_named_property(
        env: napi_env,
        object: napi_value,
        utf8name: *const c_char,
        value: napi_value,
    ) -> napi_status;
}

/// Up to `N` arguments of the current call; missing ones are null pointers.
pub(crate) unsafe fn args<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
) -> [napi_value; N] {
    let mut argv = [ptr::null_mut(); N];
    let mut argc = N;
    unsafe {
        napi_get_cb_info(
            env,
            info,
            &mut argc,
            argv.as_mut_ptr(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    for slot in argv.iter_mut().skip(argc) {
        *slot = ptr::null_mut();
    }
    argv
}

pub(crate) unsafe fn undefined(env: napi_env) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_get_undefined(env, &mut out) };
    out
}

pub(crate) unsafe fn boolean(env: napi_env, value: bool) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_get_boolean(env, value, &mut out) };
    out
}

pub(crate) unsafe fn number(env: napi_env, value: f64) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_create_double(env, value, &mut out) };
    out
}

/// An ASCII (or Latin-1) string. Hex and decimal text always is.
pub(crate) unsafe fn latin1(env: napi_env, bytes: &[u8]) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_create_string_latin1(env, bytes.as_ptr().cast(), bytes.len(), &mut out) };
    out
}

pub(crate) unsafe fn utf8(env: napi_env, bytes: &[u8]) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_create_string_utf8(env, bytes.as_ptr().cast(), bytes.len(), &mut out) };
    out
}

/// A fresh `Uint8Array` holding `bytes`.
pub(crate) unsafe fn uint8_array(env: napi_env, bytes: &[u8]) -> napi_value {
    let mut data: *mut c_void = ptr::null_mut();
    let mut buffer = ptr::null_mut();
    let mut out = ptr::null_mut();
    unsafe {
        napi_create_arraybuffer(env, bytes.len(), &mut data, &mut buffer);
        if !bytes.is_empty() {
            ptr::copy_nonoverlapping(bytes.as_ptr(), data.cast::<u8>(), bytes.len());
        }
        napi_create_typedarray(env, NAPI_UINT8_ARRAY, bytes.len(), buffer, 0, &mut out);
    }
    out
}

/// A fresh `Int32Array` holding `values`.
pub(crate) unsafe fn int32_array(env: napi_env, values: &[i32]) -> napi_value {
    let mut data: *mut c_void = ptr::null_mut();
    let mut buffer = ptr::null_mut();
    let mut out = ptr::null_mut();
    unsafe {
        napi_create_arraybuffer(env, size_of_val(values), &mut data, &mut buffer);
        if !values.is_empty() {
            ptr::copy_nonoverlapping(values.as_ptr(), data.cast::<i32>(), values.len());
        }
        napi_create_typedarray(env, NAPI_INT32_ARRAY, values.len(), buffer, 0, &mut out);
    }
    out
}

/// The bytes of a `Uint8Array` (or `Buffer`), or `None` for anything else.
pub(crate) unsafe fn bytes_of<'a>(env: napi_env, value: napi_value) -> Option<&'a [u8]> {
    if value.is_null() {
        return None;
    }
    let mut kind = 0;
    let mut length = 0;
    let mut data: *mut c_void = ptr::null_mut();
    let status = unsafe {
        napi_get_typedarray_info(
            env,
            value,
            &mut kind,
            &mut length,
            &mut data,
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if status != NAPI_OK || kind != NAPI_UINT8_ARRAY {
        return None;
    }
    if length == 0 {
        return Some(&[]);
    }
    Some(unsafe { std::slice::from_raw_parts(data.cast::<u8>(), length) })
}

pub(crate) unsafe fn is_string(env: napi_env, value: napi_value) -> bool {
    let mut kind = 0;
    !value.is_null()
        && unsafe { napi_typeof(env, value, &mut kind) } == NAPI_OK
        && kind == NAPI_STRING
}

/// A JS string as UTF-8 into `out`, replacing what it held. `false` when
/// `value` is not a string. Hex and addresses are read this way too: any
/// character past ASCII arrives as bytes >= 0x80, which no hex parser
/// accepts, where a Latin-1 read would truncate U+0161 to `a`. One copy when
/// `out` already has room, which a reused buffer usually does.
pub(crate) unsafe fn read_utf8(env: napi_env, value: napi_value, out: &mut Vec<u8>) -> bool {
    out.clear();
    if value.is_null() {
        return false;
    }
    if out.capacity() < 256 {
        out.reserve(256);
    }
    let mut written = 0;
    if unsafe {
        napi_get_value_string_utf8(
            env,
            value,
            out.as_mut_ptr().cast(),
            out.capacity(),
            &mut written,
        )
    } != NAPI_OK
    {
        return false;
    }
    // A full buffer may have cut the string short: size it and read again.
    if written + 4 >= out.capacity() {
        let mut len = 0;
        unsafe { napi_get_value_string_utf8(env, value, ptr::null_mut(), 0, &mut len) };
        out.reserve(len + 1);
        unsafe {
            napi_get_value_string_utf8(env, value, out.as_mut_ptr().cast(), len + 1, &mut written)
        };
    }
    unsafe { out.set_len(written) };
    true
}

pub(crate) unsafe fn bigint_from_words(env: napi_env, negative: bool, words: &[u64]) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe {
        napi_create_bigint_words(
            env,
            i32::from(negative),
            words.len(),
            words.as_ptr(),
            &mut out,
        )
    };
    out
}

/// Registers `f` on `exports` as `name`.
pub(crate) unsafe fn export(env: napi_env, exports: napi_value, name: &str, f: napi_callback) {
    let mut c = Vec::with_capacity(name.len() + 1);
    c.extend_from_slice(name.as_bytes());
    c.push(0);
    let mut function = ptr::null_mut();
    unsafe {
        napi_create_function(
            env,
            c.as_ptr().cast(),
            name.len(),
            f,
            ptr::null_mut(),
            &mut function,
        );
        napi_set_named_property(env, exports, c.as_ptr().cast(), function);
    }
}

/// `true` only for the JS value `true`.
pub(crate) unsafe fn truthy_bool(env: napi_env, value: napi_value) -> bool {
    let mut out = false;
    !value.is_null() && unsafe { napi_get_value_bool(env, value, &mut out) } == NAPI_OK && out
}

/// A JS number as a `u32`, or `None` for anything else.
pub(crate) unsafe fn uint32(env: napi_env, value: napi_value) -> Option<u32> {
    let mut out = 0u32;
    (!value.is_null() && unsafe { napi_get_value_uint32(env, value, &mut out) } == NAPI_OK)
        .then_some(out)
}

/// A BigInt's sign (true when negative) and little-endian 64-bit words, or
/// `None` for anything else.
pub(crate) unsafe fn read_bigint(env: napi_env, value: napi_value) -> Option<(bool, Vec<u64>)> {
    if value.is_null() {
        return None;
    }
    let mut count = 0;
    let mut sign = 0;
    // Node reads only the count when both the sign and the words are null.
    if unsafe {
        napi_get_value_bigint_words(env, value, ptr::null_mut(), &mut count, ptr::null_mut())
    } != NAPI_OK
    {
        return None;
    }
    let mut words = vec![0u64; count];
    unsafe { napi_get_value_bigint_words(env, value, &mut sign, &mut count, words.as_mut_ptr()) };
    words.truncate(count);
    Some((sign != 0, words))
}

pub(crate) type napi_ref = *mut c_void;
pub(crate) type napi_finalize = unsafe extern "C" fn(napi_env, *mut c_void, *mut c_void);

unsafe extern "C" {
    pub(crate) fn napi_create_reference(
        env: napi_env,
        value: napi_value,
        initial: u32,
        result: *mut napi_ref,
    ) -> napi_status;
    pub(crate) fn napi_get_reference_value(
        env: napi_env,
        reference: napi_ref,
        result: *mut napi_value,
    ) -> napi_status;
    pub(crate) fn napi_set_instance_data(
        env: napi_env,
        data: *mut c_void,
        finalize_cb: napi_finalize,
        finalize_hint: *mut c_void,
    ) -> napi_status;
    pub(crate) fn napi_get_instance_data(env: napi_env, data: *mut *mut c_void) -> napi_status;
}

pub(crate) unsafe fn array(env: napi_env, length: usize) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_create_array_with_length(env, length, &mut out) };
    out
}

pub(crate) unsafe fn set_element(
    env: napi_env,
    array: napi_value,
    index: usize,
    value: napi_value,
) -> bool {
    match u32::try_from(index) {
        Ok(i) => unsafe { napi_set_element(env, array, i, value) == NAPI_OK },
        Err(_) => false,
    }
}

pub(crate) unsafe fn reference_value(env: napi_env, reference: napi_ref) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_get_reference_value(env, reference, &mut out) };
    out
}

/// `bytes` read as a JS number when it is a safe integer, else `None`.
pub(crate) fn safe_integer(negative: bool, magnitude: u64) -> Option<f64> {
    const MAX_SAFE: u64 = (1 << 53) - 1;
    if magnitude > MAX_SAFE {
        return None;
    }
    #[expect(
        clippy::cast_precision_loss,
        reason = "at most 2^53 - 1, exact in an f64"
    )]
    let value = magnitude as f64;
    Some(if negative { -value } else { value })
}

unsafe extern "C" {
    pub(crate) fn napi_call_function(
        env: napi_env,
        recv: napi_value,
        func: napi_value,
        argc: usize,
        argv: *const napi_value,
        result: *mut napi_value,
    ) -> napi_status;
}

/// `func(...args)` with `undefined` as `this`, or null when it threw.
pub(crate) unsafe fn call(env: napi_env, func: napi_value, args: &[napi_value]) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe {
        if napi_call_function(
            env,
            undefined(env),
            func,
            args.len(),
            args.as_ptr(),
            &mut out,
        ) != NAPI_OK
        {
            return ptr::null_mut();
        }
    }
    out
}

/// A JS string's UTF-16 code units into `out`, exactly (lone surrogates
/// included). `false` when `value` is not a string.
pub(crate) unsafe fn read_utf16(env: napi_env, value: napi_value, out: &mut Vec<u16>) -> bool {
    out.clear();
    let mut len = 0;
    if value.is_null()
        || unsafe { napi_get_value_string_utf16(env, value, ptr::null_mut(), 0, &mut len) }
            != NAPI_OK
    {
        return false;
    }
    out.reserve(len + 1);
    let mut written = 0;
    unsafe {
        napi_get_value_string_utf16(env, value, out.as_mut_ptr(), len + 1, &mut written);
        out.set_len(written);
    }
    true
}

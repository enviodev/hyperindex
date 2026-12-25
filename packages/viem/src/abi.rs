//! ABI decoding, as viem's `decodeAbiParameters` does it: the same cursor
//! walk, step for step, so a well-formed input decodes to the same values.
//! Every input viem would reject ends in `Err(Bail)` here instead, and
//! envio/viem's JavaScript codec (`packages/envio/viem/abi.js`) throws viem's
//! error. Some inputs viem accepts bail too (a tail read twice, invalid UTF-8
//! in a string); that codec decodes those.

use crate::napi::{self, napi_env, napi_ref, napi_value};
use serde_json::Value;

/// Not handled here: envio/viem's JavaScript codec takes the input.
#[derive(Debug)]
pub(crate) struct Bail;

pub(crate) type Result<T> = std::result::Result<T, Bail>;

#[derive(Debug)]
pub(crate) enum Kind {
    Address,
    Bool,
    /// An integer of at most 48 bits decodes to a JS number.
    SmallInt {
        signed: bool,
    },
    BigInt {
        signed: bool,
    },
    FixedBytes(usize),
    Bytes,
    String,
    Array {
        length: Option<usize>,
        child: Box<Param>,
    },
    /// `builder` indexes the plan's object builders; `None` for an unnamed
    /// tuple, which decodes to an array.
    Tuple {
        components: Vec<Param>,
        builder: Option<usize>,
    },
}

#[derive(Debug)]
pub(crate) struct Param {
    pub(crate) kind: Kind,
    pub(crate) dynamic: bool,
}

/// A compiled parameter list. Each named tuple decodes through an object
/// builder, a JS function `(a0, a1, ...) => ({ [name0]: a0, ... })` made from
/// `tuple_keys[i]` and stored in `builders[i]`.
pub(crate) struct Plan {
    pub(crate) params: Vec<Param>,
    pub(crate) tuple_keys: Vec<Vec<String>>,
    pub(crate) builders: Vec<napi_ref>,
}

/// A parameter list in the JSON that `JSON.stringify(params, ["type", "name",
/// "components"])` writes. `None` for anything outside the canonical ABI
/// types.
pub(crate) fn compile_params(json: &[u8]) -> Option<Plan> {
    let value: Value = serde_json::from_slice(json).ok()?;
    let mut tuple_keys = Vec::new();
    let params = value
        .as_array()?
        .iter()
        .map(|p| compile(p, &mut tuple_keys))
        .collect::<Option<_>>()?;
    Some(Plan {
        params,
        tuple_keys,
        builders: Vec::new(),
    })
}

/// `T[n]` or `T[]`: the length (`None` for dynamic) and `T`.
fn array_components(ty: &str) -> Option<(Option<usize>, &str)> {
    let inner = ty.strip_suffix(']')?;
    let open = inner.rfind('[')?;
    let digits = &inner[open + 1..];
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let length = if digits.is_empty() {
        None
    } else {
        Some(digits.parse().ok()?)
    };
    Some((length, &inner[..open]))
}

fn compile(param: &Value, tuple_keys: &mut Vec<Vec<String>>) -> Option<Param> {
    let object = param.as_object()?;
    let ty = object.get("type")?.as_str()?;
    compile_type(ty, object.get("components"), tuple_keys)
}

fn compile_type(
    ty: &str,
    components: Option<&Value>,
    tuple_keys: &mut Vec<Vec<String>>,
) -> Option<Param> {
    if let Some((length, inner)) = array_components(ty) {
        let child = compile_type(inner, components, tuple_keys)?;
        // Zero-width types decode by viem's read-limit accounting; leave
        // those to the JavaScript codec.
        if length == Some(0) {
            return None;
        }
        let dynamic = length.is_none() || child.dynamic;
        return Some(Param {
            kind: Kind::Array {
                length,
                child: Box::new(child),
            },
            dynamic,
        });
    }
    let (kind, dynamic) = match ty {
        "address" => (Kind::Address, false),
        "bool" => (Kind::Bool, false),
        "string" => (Kind::String, true),
        "bytes" => (Kind::Bytes, true),
        "tuple" => {
            let list = components?.as_array()?;
            if list.is_empty() {
                return None;
            }
            let mut params = Vec::with_capacity(list.len());
            let mut names = Vec::with_capacity(list.len());
            for component in list {
                let object = component.as_object()?;
                params.push(compile(component, tuple_keys)?);
                names.push(match object.get("name") {
                    None | Some(Value::Null) | Some(Value::Bool(false)) => None,
                    Some(Value::String(s)) if s.is_empty() => None,
                    // `__proto__` would set the prototype; numbers and other
                    // truthy names stringify in ways not worth mirroring.
                    Some(Value::String(s)) if s != "__proto__" => Some(s.clone()),
                    Some(_) => return None,
                });
            }
            let builder = if names.iter().all(Option::is_some) {
                tuple_keys.push(names.into_iter().flatten().collect());
                Some(tuple_keys.len() - 1)
            } else {
                None
            };
            let dynamic = params.iter().any(|p| p.dynamic);
            (
                Kind::Tuple {
                    components: params,
                    builder,
                },
                dynamic,
            )
        }
        _ => {
            if let Some(size) = ty.strip_prefix("bytes") {
                let size: usize = canonical_number(size)?;
                if !(1..=32).contains(&size) {
                    return None;
                }
                (Kind::FixedBytes(size), false)
            } else {
                let (signed, bits) = if let Some(bits) = ty.strip_prefix("uint") {
                    (false, bits)
                } else {
                    (true, ty.strip_prefix("int")?)
                };
                let bits: usize = if bits.is_empty() {
                    256
                } else {
                    canonical_number(bits)?
                };
                if bits == 0 || bits > 256 || !bits.is_multiple_of(8) {
                    return None;
                }
                let kind = if bits > 48 {
                    Kind::BigInt { signed }
                } else {
                    Kind::SmallInt { signed }
                };
                (kind, false)
            }
        }
    };
    Some(Param { kind, dynamic })
}

/// Decimal digits with no sign or leading zero.
fn canonical_number(digits: &str) -> Option<usize> {
    if digits.is_empty() || digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// viem's cursor: the same bounds, and any position read twice bails (viem
/// counts repeated reads toward a limit).
struct Cursor<'a> {
    bytes: &'a [u8],
    position: usize,
    read: Vec<u64>,
    budget_limit: usize,
    budget_used: usize,
}

impl Cursor<'_> {
    fn assert_position(&self, position: usize) -> Result<()> {
        if position < self.bytes.len() {
            Ok(())
        } else {
            Err(Bail)
        }
    }

    fn set_position(&mut self, position: usize) -> Result<()> {
        self.assert_position(position)?;
        self.position = position;
        Ok(())
    }

    fn touch(&mut self) -> Result<()> {
        let (word, bit) = (self.position / 64, 1u64 << (self.position % 64));
        if word >= self.read.len() {
            self.read.resize(word + 1, 0);
        }
        if self.read[word] & bit != 0 {
            return Err(Bail);
        }
        self.read[word] |= bit;
        Ok(())
    }

    /// `length` bytes from the position, which then moves `advance`.
    fn read_bytes(&mut self, length: usize, advance: usize) -> Result<&[u8]> {
        self.touch()?;
        let start = self.position;
        // viem asserts `position + length - 1` lies inside the data.
        let end = start.checked_add(length).ok_or(Bail)?;
        if end == 0 || end > self.bytes.len() {
            return Err(Bail);
        }
        self.position = start.checked_add(advance).ok_or(Bail)?;
        Ok(&self.bytes[start..end])
    }

    fn read_word(&mut self) -> Result<&[u8; 32]> {
        self.read_bytes(32, 32)?.try_into().map_err(|_| Bail)
    }

    /// An offset or a length: viem reads it as a safe integer.
    fn read_number(&mut self) -> Result<usize> {
        let word = self.read_word()?;
        if word[..24].iter().any(|&b| b != 0) {
            return Err(Bail);
        }
        let value = u64::from_be_bytes(word[24..].try_into().map_err(|_| Bail)?);
        if value >= 1 << 53 {
            return Err(Bail);
        }
        usize::try_from(value).map_err(|_| Bail)
    }

    fn spend(&mut self, length: usize) -> Result<()> {
        self.budget_used += length;
        if self.budget_used > self.budget_limit {
            Err(Bail)
        } else {
            Ok(())
        }
    }
}

/// Builds the decoded JS values. Arrays and objects are made by calling JS
/// (`collect(...values)` and the plan's object builders): one call per
/// container costs less than Node-API's per-element `napi_set_element`.
pub(crate) struct Builder<'p> {
    pub(crate) env: napi_env,
    pub(crate) hex: Vec<u8>,
    /// Values waiting for their container, innermost last.
    pub(crate) stack: Vec<napi_value>,
    pub(crate) collect: napi_value,
    pub(crate) builders: &'p [napi_ref],
}

/// Containers with more elements than this are filled element by element,
/// so a call never needs that many arguments on the stack.
const MAX_CALL_ARGS: usize = 4096;

impl Builder<'_> {
    unsafe fn hex(&mut self, bytes: &[u8]) -> napi_value {
        self.hex.clear();
        crate::hex::encode_into(&mut self.hex, bytes);
        unsafe { napi::latin1(self.env, &self.hex) }
    }

    /// The values pushed since `mark`, as an array, or as the object
    /// `builder` makes. Pops them.
    unsafe fn finish(&mut self, mark: usize, builder: Option<usize>) -> Result<napi_value> {
        let values = &self.stack[mark..];
        let out = match builder {
            Some(i) => unsafe {
                napi::call(
                    self.env,
                    napi::reference_value(self.env, *self.builders.get(i).ok_or(Bail)?),
                    values,
                )
            },
            None if values.len() <= MAX_CALL_ARGS => unsafe {
                napi::call(self.env, self.collect, values)
            },
            None => unsafe {
                let out = napi::array(self.env, values.len());
                for (i, &value) in values.iter().enumerate() {
                    napi::set_element(self.env, out, i, value);
                }
                out
            },
        };
        self.stack.truncate(mark);
        if out.is_null() { Err(Bail) } else { Ok(out) }
    }
}

/// Decodes `params` from `bytes` into a JS array of values.
pub(crate) unsafe fn decode(
    b: &mut Builder<'_>,
    params: &[Param],
    bytes: &[u8],
) -> Result<napi_value> {
    if bytes.is_empty() && !params.is_empty() {
        return Err(Bail);
    }
    if !bytes.is_empty() && bytes.len() < 32 {
        return Err(Bail);
    }
    let mut cursor = Cursor {
        bytes,
        position: 0,
        read: Vec::new(),
        budget_limit: bytes.len() * 32,
        budget_used: 0,
    };
    let mark = b.stack.len();
    let mut consumed = 0;
    for param in params {
        cursor.position = consumed;
        consumed += unsafe { decode_param(b, &mut cursor, param, 0) }?;
    }
    unsafe { b.finish(mark, None) }
}

/// Pushes one value and returns the head bytes it took (viem's `lastSize`).
unsafe fn decode_param(
    b: &mut Builder<'_>,
    c: &mut Cursor<'_>,
    param: &Param,
    static_position: usize,
) -> Result<usize> {
    let env = b.env;
    let value = match &param.kind {
        Kind::Address => {
            let word = c.read_word()?;
            let address: [u8; 20] = word[12..].try_into().map_err(|_| Bail)?;
            unsafe { napi::latin1(env, &crate::hash::checksum_bytes(&address)) }
        }
        Kind::Bool => {
            let word = c.read_word()?;
            if word[..31].iter().any(|&x| x != 0) || word[31] > 1 {
                return Err(Bail);
            }
            unsafe { napi::boolean(env, word[31] == 1) }
        }
        Kind::SmallInt { signed } => {
            let word = c.read_word()?;
            let negative = *signed && word[0] >= 0x80;
            let fill = if negative { 0xff } else { 0 };
            if word[..24].iter().any(|&x| x != fill) {
                return Err(Bail);
            }
            let low = u64::from_be_bytes(word[24..].try_into().map_err(|_| Bail)?);
            let value = if negative {
                // Two's complement: the magnitude is !low + 1; the high bytes
                // being all ones means it fits in 64 bits unless low is 0.
                if low == 0 {
                    return Err(Bail);
                }
                napi::safe_integer(true, (!low).wrapping_add(1))
            } else {
                napi::safe_integer(false, low)
            };
            unsafe { napi::number(env, value.ok_or(Bail)?) }
        }
        Kind::BigInt { signed } => {
            let word = c.read_word()?;
            let mut words = [0u64; 4];
            for (i, chunk) in word.as_chunks::<8>().0.iter().enumerate() {
                words[3 - i] = u64::from_be_bytes(*chunk);
            }
            let negative = *signed && word[0] >= 0x80;
            if negative {
                // The magnitude is !words + 1.
                let mut carry = true;
                for w in &mut words {
                    let (sum, overflow) = (!*w).overflowing_add(u64::from(carry));
                    *w = sum;
                    carry = overflow;
                }
            }
            let used = words.iter().rposition(|&w| w != 0).map_or(1, |i| i + 1);
            unsafe { napi::bigint_from_words(env, negative, &words[..used]) }
        }
        Kind::FixedBytes(size) => {
            let start = c.position;
            c.read_bytes(*size, 32)?;
            unsafe { b.hex(&c.bytes[start..start + size]) }
        }
        Kind::Bytes => {
            let offset = c.read_number()?;
            c.set_position(static_position.checked_add(offset).ok_or(Bail)?)?;
            let length = c.read_number()?;
            if length == 0 {
                c.set_position(static_position + 32)?;
                unsafe { napi::latin1(env, b"0x") }
            } else {
                let start = c.position;
                c.read_bytes(length, length)?;
                c.spend(length)?;
                c.set_position(static_position + 32)?;
                unsafe { b.hex(&c.bytes[start..start + length]) }
            }
        }
        Kind::String => {
            let offset = c.read_number()?;
            c.set_position(static_position.checked_add(offset).ok_or(Bail)?)?;
            let length = c.read_number()?;
            if length == 0 {
                c.set_position(static_position + 32)?;
                unsafe { napi::utf8(env, b"") }
            } else {
                let data = c.read_bytes(length, 32)?;
                // TextDecoder would replace invalid sequences; leave that to the JavaScript codec.
                let text = std::str::from_utf8(data).map_err(|_| Bail)?;
                let value = unsafe { napi::utf8(env, text.as_bytes()) };
                c.spend(length)?;
                c.set_position(static_position + 32)?;
                value
            }
        }
        Kind::Array {
            length: None,
            child,
        } => {
            let offset = c.read_number()?;
            let start = static_position.checked_add(offset).ok_or(Bail)?;
            let start_of_data = start + 32;
            c.set_position(start)?;
            let length = c.read_number()?;
            // Every element takes at least a word, so a longer array runs off
            // the end of the data.
            if length > c.bytes.len() / 32 {
                return Err(Bail);
            }
            let mark = b.stack.len();
            let mut consumed = 0;
            for i in 0..length {
                c.set_position(start_of_data + if child.dynamic { i * 32 } else { consumed })?;
                consumed += unsafe { decode_param(b, c, child, start_of_data) }?;
            }
            c.set_position(static_position + 32)?;
            let out = unsafe { b.finish(mark, None) }?;
            b.stack.push(out);
            return Ok(32);
        }
        Kind::Array {
            length: Some(length),
            child,
        } => {
            if *length > c.bytes.len() / 32 {
                return Err(Bail);
            }
            let mark = b.stack.len();
            if child.dynamic {
                let offset = c.read_number()?;
                let start = static_position.checked_add(offset).ok_or(Bail)?;
                for i in 0..*length {
                    c.set_position(start + i * 32)?;
                    unsafe { decode_param(b, c, child, start) }?;
                }
                c.set_position(static_position + 32)?;
                let out = unsafe { b.finish(mark, None) }?;
                b.stack.push(out);
                return Ok(32);
            }
            let mut consumed = 0;
            for _ in 0..*length {
                consumed += unsafe { decode_param(b, c, child, static_position + consumed) }?;
            }
            let out = unsafe { b.finish(mark, None) }?;
            b.stack.push(out);
            return Ok(consumed);
        }
        Kind::Tuple {
            components,
            builder,
        } => {
            let mark = b.stack.len();
            let mut consumed = 0;
            if param.dynamic {
                let offset = c.read_number()?;
                let start = static_position.checked_add(offset).ok_or(Bail)?;
                for component in components {
                    c.set_position(start + consumed)?;
                    consumed += unsafe { decode_param(b, c, component, start) }?;
                }
                c.set_position(static_position + 32)?;
                consumed = 32;
            } else {
                for component in components {
                    consumed += unsafe { decode_param(b, c, component, static_position) }?;
                }
            }
            let out = unsafe { b.finish(mark, *builder) }?;
            b.stack.push(out);
            return Ok(consumed);
        }
    };
    b.stack.push(value);
    Ok(32)
}

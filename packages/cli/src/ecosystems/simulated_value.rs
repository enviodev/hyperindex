//! Reading a `simulate` value a test wrote, as JavaScript forwards it: plain
//! JSON, with a bigint spelled as its decimal string and a byte array as `0x`
//! hex. An error names where in the value it sits, so the message points at
//! the field the test has to change.

use std::collections::BTreeMap;

use alloy_primitives::keccak256;
use ruint::aliases::U256;
use serde_json::Value;

/// A value that doesn't fit the type its place declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ValueError {
    /// Innermost last.
    path: Vec<String>,
    message: String,
}

pub(crate) type ValueResult<T> = Result<T, ValueError>;

impl ValueError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        ValueError {
            path: Vec::new(),
            message: message.into(),
        }
    }

    /// The error one object key further out.
    pub(crate) fn at_key(mut self, key: &str) -> Self {
        self.path.insert(0, format!(".{key}"));
        self
    }

    /// The error one array index further out.
    pub(crate) fn at_index(mut self, index: usize) -> Self {
        self.path.insert(0, format!("[{index}]"));
        self
    }

    /// `root` followed by the path to the value, then what is wrong with it.
    pub(crate) fn describe(&self, root: &str) -> String {
        format!("{root}{}: {}", self.path.concat(), self.message)
    }
}

/// Runs `read` on `value[key]`, an error then naming the key.
pub(crate) fn at_key<T>(key: &str, read: impl FnOnce() -> ValueResult<T>) -> ValueResult<T> {
    read().map_err(|error| error.at_key(key))
}

/// Runs `read` on `value[index]`, an error then naming the index.
pub(crate) fn at_index<T>(index: usize, read: impl FnOnce() -> ValueResult<T>) -> ValueResult<T> {
    read().map_err(|error| error.at_index(index))
}

pub(crate) fn kind_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "a boolean",
        Value::Number(_) => "a number",
        Value::String(_) => "a string",
        Value::Array(_) => "an array",
        Value::Object(_) => "an object",
    }
}

/// A value as an error shows it: a forwarded bigint without its quotes.
pub(crate) fn shown(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other @ (Value::Null
        | Value::Bool(_)
        | Value::Number(_)
        | Value::Array(_)
        | Value::Object(_)) => other.to_string(),
    }
}

pub(crate) fn expected(what: &str, value: &Value) -> ValueError {
    ValueError::new(format!("expected {what}, got {}", kind_of(value)))
}

/// An integer as a number, a decimal string (a forwarded bigint) or `0x` hex:
/// its sign and magnitude.
pub(crate) fn integer(value: &Value) -> ValueResult<(bool, U256)> {
    let not_integer = || expected("an integer", value);
    match value {
        Value::Number(number) => {
            if let Some(unsigned) = number.as_u64() {
                Ok((false, U256::from(unsigned)))
            } else if let Some(signed) = number.as_i64() {
                Ok((signed < 0, U256::from(signed.unsigned_abs())))
            } else if let Some(float) = number
                .as_f64()
                .filter(|float| float.fract() == 0.0 && float.abs() < 2f64.powi(64))
            {
                // A JS number is a double, so an integer may arrive as `5.0`.
                #[expect(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "an integral double below 2^64"
                )]
                let magnitude = float.abs() as u64;
                Ok((float < 0.0, U256::from(magnitude)))
            } else {
                Err(not_integer())
            }
        }
        Value::String(text) => {
            let (negative, digits) = match text.strip_prefix('-') {
                Some(digits) => (true, digits),
                None => (false, text.as_str()),
            };
            let magnitude = match digits
                .strip_prefix("0x")
                .or_else(|| digits.strip_prefix("0X"))
            {
                Some(hex) if !hex.is_empty() => U256::from_str_radix(hex, 16),
                Some(_) => return Err(not_integer()),
                None if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) => {
                    U256::from_str_radix(digits, 10)
                }
                None => return Err(not_integer()),
            }
            .map_err(|_| ValueError::new(format!("{text} is past 256 bits")))?;
            Ok((negative && !magnitude.is_zero(), magnitude))
        }
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => Err(not_integer()),
    }
}

/// An unsigned integer of at most `bits` bits.
pub(crate) fn unsigned(value: &Value, bits: usize) -> ValueResult<U256> {
    let (negative, magnitude) = integer(value)?;
    if negative {
        return Err(ValueError::new(format!(
            "expected an unsigned integer, got {}",
            shown(value)
        )));
    }
    if magnitude.bit_len() > bits {
        return Err(ValueError::new(format!(
            "{} does not fit in {bits} bits",
            shown(value)
        )));
    }
    Ok(magnitude)
}

pub(crate) fn unsigned_u64(value: &Value) -> ValueResult<u64> {
    Ok(unsigned(value, 64)?.to::<u64>())
}

/// A signed integer that fits `bits` bits in two's complement, as its sign
/// and magnitude.
pub(crate) fn signed(value: &Value, bits: usize) -> ValueResult<(bool, U256)> {
    let (negative, magnitude) = integer(value)?;
    let limit = U256::from(1u8) << (bits - 1);
    let fits = if negative {
        magnitude <= limit
    } else {
        magnitude < limit
    };
    if !fits {
        return Err(ValueError::new(format!(
            "{} does not fit in a signed {bits}-bit integer",
            shown(value)
        )));
    }
    Ok((negative, magnitude))
}

pub(crate) fn boolean(value: &Value) -> ValueResult<bool> {
    value.as_bool().ok_or_else(|| expected("a boolean", value))
}

pub(crate) fn text(value: &Value) -> ValueResult<&str> {
    value.as_str().ok_or_else(|| expected("a string", value))
}

pub(crate) fn array(value: &Value) -> ValueResult<&Vec<Value>> {
    value.as_array().ok_or_else(|| expected("an array", value))
}

pub(crate) fn object(value: &Value) -> ValueResult<&serde_json::Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| expected("an object", value))
}

/// Bytes as `0x` hex or an array of byte values.
pub(crate) fn bytes(value: &Value) -> ValueResult<Vec<u8>> {
    match value {
        Value::String(text) => {
            let digits = text
                .strip_prefix("0x")
                .or_else(|| text.strip_prefix("0X"))
                .ok_or_else(|| {
                    ValueError::new(format!("expected 0x-prefixed hex, got {text:?}"))
                })?;
            let mut decoded = vec![0u8; digits.len() / 2];
            faster_hex::hex_decode(digits.as_bytes(), &mut decoded)
                .map_err(|_| ValueError::new(format!("{text:?} is not valid hex")))?;
            Ok(decoded)
        }
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(index, item)| at_index(index, || Ok(unsigned(item, 8)?.to::<u8>())))
            .collect(),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::Object(_) => {
            Err(expected("bytes as 0x hex", value))
        }
    }
}

/// Exactly `len` bytes.
pub(crate) fn fixed_bytes(value: &Value, len: usize) -> ValueResult<Vec<u8>> {
    let decoded = bytes(value)?;
    if decoded.len() != len {
        return Err(ValueError::new(format!(
            "expected {len} bytes, got {}",
            decoded.len()
        )));
    }
    Ok(decoded)
}

/// What an address a test wrote reads as.
pub(crate) enum WrittenAddress {
    /// Hex: `len` bytes, or fewer padded on the left with zeros, as the
    /// handler API's filters read a short one.
    Hex(Vec<u8>),
    /// Text that isn't hex, such as `"0xalice"`.
    Placeholder(String),
}

/// `value` as a `len`-byte address: hex is an address, anything else a
/// placeholder.
pub(crate) fn written_address(value: &Value, len: usize) -> ValueResult<WrittenAddress> {
    let too_long = || {
        ValueError::new(format!(
            "expected a {len}-byte 0x-hex address, got {}",
            shown(value)
        ))
    };
    let text = value
        .as_str()
        .ok_or_else(|| expected("a 0x-hex address", value))?;
    let digits = text
        .strip_prefix("0x")
        .or_else(|| text.strip_prefix("0X"))
        .unwrap_or(text);
    if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(WrittenAddress::Placeholder(text.to_string()));
    }
    if digits.len() > len * 2 {
        return Err(too_long());
    }
    let padded = format!("{digits:0>width$}", width = len * 2);
    let mut address = vec![0; len];
    faster_hex::hex_decode(padded.as_bytes(), &mut address).map_err(|_| too_long())?;
    Ok(WrittenAddress::Hex(address))
}

/// Addresses a test wrote as placeholders, such as `"0xalice"`. Each stands
/// in as a real address made from its keccak256, so matching and decoding see
/// a real one, and turns back into the placeholder on its way to the handler.
#[derive(Debug, Default)]
pub(crate) struct PlaceholderAddresses {
    /// The stand-in, as lowercase `0x` hex, to the placeholder.
    by_stand_in: BTreeMap<String, String>,
}

impl PlaceholderAddresses {
    /// `value` as a `len`-byte address: itself when it is hex, otherwise the
    /// stand-in of the placeholder it spells.
    pub(crate) fn address(&mut self, value: &Value, len: usize) -> ValueResult<Vec<u8>> {
        match written_address(value, len)? {
            WrittenAddress::Hex(address) => Ok(address),
            WrittenAddress::Placeholder(placeholder) => {
                let stand_in = keccak256(placeholder.as_bytes())[..len].to_vec();
                self.by_stand_in.insert(
                    format!("0x{}", faster_hex::hex_string(&stand_in)),
                    placeholder,
                );
                Ok(stand_in)
            }
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.by_stand_in.is_empty()
    }

    /// The placeholder `rendered` stands in for, in any letter case.
    pub(crate) fn placeholder_of(&self, rendered: &str) -> Option<&String> {
        self.by_stand_in.get(&rendered.to_ascii_lowercase())
    }
}

#[cfg(test)]
pub(crate) mod test_json {
    use serde_json::{Value, json};

    use crate::js_value::test_value::JsValue;

    /// The JSON JavaScript forwards for a decoded value: a bigint as its
    /// decimal string, bytes as hex, `undefined` as null.
    pub(crate) fn of(value: &JsValue) -> Value {
        match value {
            JsValue::Undefined | JsValue::Null => Value::Null,
            JsValue::Bool(value) => json!(value),
            JsValue::Num(value) => json!(value),
            JsValue::BigInt {
                negative,
                magnitude,
            } => json!(format!("{}{magnitude}", if *negative { "-" } else { "" })),
            JsValue::Str(value) => json!(value),
            JsValue::Bytes(value) => json!(format!("0x{}", faster_hex::hex_string(value))),
            JsValue::Arr(items) => Value::Array(items.iter().map(of).collect()),
            JsValue::Obj(entries) => Value::Object(
                entries
                    .iter()
                    .map(|(key, value)| (key.clone(), of(value)))
                    .collect(),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_integers_in_every_spelling_and_names_the_path_of_a_bad_one() {
        let error = at_key("params", || {
            at_index(2, || at_key("amount", || unsigned_u64(&json!("ten"))))
        })
        .unwrap_err();
        assert_eq!(
            (
                unsigned_u64(&json!(7)),
                unsigned_u64(&json!("18446744073709551615")),
                unsigned_u64(&json!("0x10")),
                signed(&json!("-128"), 8),
                signed(&json!(128), 8).is_err(),
                unsigned(&json!(-1), 64).is_err(),
                error.describe("chains.1.simulate[3]"),
            ),
            (
                Ok(7),
                Ok(u64::MAX),
                Ok(16),
                Ok((true, U256::from(128))),
                true,
                true,
                "chains.1.simulate[3].params[2].amount: expected an integer, got a string"
                    .to_string(),
            )
        );
    }
}

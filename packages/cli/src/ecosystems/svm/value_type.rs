//! SVM values as a `where` writes them.

use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;

use crate::ecosystems::field_conditions::{ComparedValue, NumberRange, ValueType};
use crate::ecosystems::value_filter::{Word, WordOrder};

/// How a row holds a value the user writes as base58.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Base58Form {
    /// The text itself, as the tables keep it.
    Text,
    /// The 32 bytes it spells, as an instruction's data does.
    RawBytes,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum SvmValueType {
    UnsignedInteger {
        name: &'static str,
        bits: usize,
    },
    SignedInteger {
        name: &'static str,
        bits: usize,
    },
    Bool,
    Pubkey(Base58Form),
    /// A block or transaction hash, or a signature.
    Hash {
        bytes: usize,
    },
    Text,
    /// `Uint8Array`, which crosses as hex. `None` takes any length.
    Bytes {
        length: Option<usize>,
    },
    /// One of an enum's variants, none of which has fields, by its name. A row
    /// holds its position.
    Variant(Vec<String>),
}

pub(crate) const U64: SvmValueType = SvmValueType::UnsignedInteger {
    name: "u64",
    bits: 64,
};

/// `number` in two's complement, over a whole word.
pub(crate) fn signed_word(number: i128) -> Word {
    let mut word = [if number < 0 { 0xff } else { 0 }; 32];
    word[16..].copy_from_slice(&number.to_be_bytes());
    word
}

pub(crate) fn unsigned_word(number: u128) -> Word {
    let mut word = [0; 32];
    word[16..].copy_from_slice(&number.to_be_bytes());
    word
}

/// The digits of a JavaScript number, or of a bigint, which crosses as text.
fn digits(given: &Value) -> Option<String> {
    match given {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(match number.as_f64() {
            // JavaScript's integers past 32 bits cross as floats.
            Some(float) if number.is_f64() && float.fract() == 0.0 => format!("{float:.0}"),
            _ => number.to_string(),
        }),
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => None,
    }
}

impl ValueType for SvmValueType {
    fn name(&self) -> &str {
        match self {
            SvmValueType::UnsignedInteger { name, .. }
            | SvmValueType::SignedInteger { name, .. } => name,
            SvmValueType::Bool => "bool",
            SvmValueType::Pubkey(_) => "pubkey",
            SvmValueType::Hash { .. } => "base58 hash",
            SvmValueType::Text => "string",
            SvmValueType::Bytes { .. } => "bytes",
            SvmValueType::Variant(_) => "enum",
        }
    }

    fn number_range(&self) -> Option<NumberRange> {
        let all_ones = |bits: usize| u128::MAX >> (128 - bits);
        #[expect(clippy::cast_possible_wrap, reason = "one bit is left for the sign")]
        let highest_signed = |bits: usize| all_ones(bits - 1) as i128;
        let (order, lowest, highest) = match *self {
            SvmValueType::UnsignedInteger { bits, .. } => (
                WordOrder::Unsigned,
                unsigned_word(0),
                unsigned_word(all_ones(bits)),
            ),
            SvmValueType::SignedInteger { bits, .. } => (
                WordOrder::TwosComplement,
                signed_word(-highest_signed(bits) - 1),
                signed_word(highest_signed(bits)),
            ),
            SvmValueType::Bool
            | SvmValueType::Pubkey(_)
            | SvmValueType::Hash { .. }
            | SvmValueType::Text
            | SvmValueType::Bytes { .. }
            | SvmValueType::Variant(_) => return None,
        };
        Some(NumberRange {
            order,
            lowest,
            highest,
        })
    }

    /// A program's addresses come from config.yaml alone, so no `where` follows
    /// them.
    fn is_address(&self) -> bool {
        false
    }

    fn is_one_value(&self, _: &Value) -> bool {
        false
    }

    fn read(&self, given: &Value) -> Result<ComparedValue> {
        let not_a = |what: &str| format!("Expected {what}, received `{given}`");
        let text = |what: &str| given.as_str().with_context(|| not_a(what));
        Ok(match self {
            SvmValueType::UnsignedInteger { .. } => ComparedValue::Word(unsigned_word(
                digits(given)
                    .and_then(|digits| digits.parse().ok())
                    .with_context(|| not_a("a whole number from 0"))?,
            )),
            SvmValueType::SignedInteger { .. } => ComparedValue::Word(signed_word(
                digits(given)
                    .and_then(|digits| digits.parse().ok())
                    .with_context(|| not_a("a whole number"))?,
            )),
            SvmValueType::Bool => ComparedValue::Word(unsigned_word(u128::from(
                given
                    .as_bool()
                    .with_context(|| not_a("`true` or `false`"))?,
            ))),
            SvmValueType::Pubkey(form) => {
                let text = text("a base58 pubkey")?;
                let bytes: Word = decode_base58(text, 32)
                    .and_then(|bytes| bytes.try_into().ok())
                    .with_context(|| not_a("a base58 pubkey"))?;
                match form {
                    Base58Form::Text => ComparedValue::Bytes(text.into()),
                    Base58Form::RawBytes => ComparedValue::Word(bytes),
                }
            }
            SvmValueType::Hash { bytes } => {
                let what = format!("base58 text of {bytes} bytes");
                let text = text(&what)?;
                decode_base58(text, *bytes).with_context(|| not_a(&what))?;
                ComparedValue::Bytes(text.into())
            }
            SvmValueType::Text => ComparedValue::Bytes(text("a string")?.into()),
            SvmValueType::Bytes { length } => {
                let bytes = crate::hex::decode_prefixed(text("a Uint8Array")?, "a Uint8Array")
                    .map_err(|_| anyhow::anyhow!(not_a("a Uint8Array")))?;
                if let Some(length) = length {
                    ensure!(
                        bytes.len() == *length,
                        "Expected {length} bytes, received {}",
                        bytes.len()
                    );
                }
                ComparedValue::Bytes(bytes)
            }
            SvmValueType::Variant(names) => {
                let Some(position) = names.iter().position(|name| given == name) else {
                    bail!("Expected one of {}, received `{given}`", names.join(", "));
                };
                ComparedValue::Word(unsigned_word(position as u128))
            }
        })
    }
}

fn decode_base58(text: &str, length: usize) -> Option<Vec<u8>> {
    bs58::decode(text)
        .into_vec()
        .ok()
        .filter(|bytes| bytes.len() == length)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ecosystems::field_conditions::parse_value_filter;
    use serde_json::json;

    #[test]
    fn a_value_no_row_can_hold_says_what_to_write_instead() {
        const I32: SvmValueType = SvmValueType::SignedInteger {
            name: "i32",
            bits: 32,
        };
        let pubkey = SvmValueType::Pubkey(Base58Form::RawBytes);
        let errors: Vec<String> = [
            (&U64, json!({"_gt": "18446744073709551615"})),
            (&U64, json!(-1)),
            (&U64, json!(1.5)),
            (&I32, json!({"_lt": -2147483648i64})),
            (&I32, json!(null)),
            (&SvmValueType::Bool, json!(1)),
            (&SvmValueType::Bool, json!({"_gt": true})),
            // Base58, but not 32 bytes.
            (&pubkey, json!("So1111")),
            (&SvmValueType::Bytes { length: Some(2) }, json!("0x01")),
            (&SvmValueType::Bytes { length: None }, json!("abc")),
            (
                &SvmValueType::Variant(vec!["Bid".into(), "Ask".into()]),
                json!("bid"),
            ),
        ]
        .into_iter()
        .map(|(value_type, given)| {
            format!("{:#}", parse_value_filter(value_type, &given).unwrap_err())
        })
        .collect();
        const NOTHING: &str = "no value can match it, so the handler would never run. Leave it out \
                               to match any value, or return `false` from the `where` callback to \
                               skip a chain";
        assert_eq!(
            errors,
            [
                NOTHING,
                "invalid value for the type u64: Expected a whole number from 0, received `-1`",
                "invalid value for the type u64: Expected a whole number from 0, received `1.5`",
                NOTHING,
                "invalid value for the type i32: Expected a whole number, received `null`",
                "invalid value for the type bool: Expected `true` or `false`, received `1`",
                "`_gt` compares integers, and its type is bool. Use `_eq` or `_in`",
                "invalid value for the type pubkey: Expected a base58 pubkey, received `\"So1111\"`",
                "invalid value for the type bytes: Expected 2 bytes, received 1",
                "invalid value for the type bytes: Expected a Uint8Array, received `\"abc\"`",
                "invalid value for the type enum: Expected one of Bid, Ask, received `\"bid\"`",
            ]
        );
    }
}

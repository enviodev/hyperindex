//! The inverse of `log_decoder`: a logged value, as a handler would receive it,
//! back to the LogData bytes that decode to it. `simulate` builds receipts
//! with it, so a simulated log goes through the decoder a fetched one does.

use serde_json::Value;

use super::log_decoder::{Coder, LogDecoder};
use crate::ecosystems::simulated_value::{
    array, at_index, at_key, boolean, bytes, expected, fixed_bytes, object, text, unsigned,
    ValueError, ValueResult,
};

impl LogDecoder {
    /// The data a LogData receipt carries for `value`.
    pub(crate) fn encode(&self, value: &Value) -> ValueResult<Vec<u8>> {
        let mut out = Vec::new();
        self.0.encode(value, &mut out)?;
        Ok(out)
    }
}

fn length_prefix(len: usize, out: &mut Vec<u8>) {
    out.extend_from_slice(&(len as u64).to_be_bytes());
}

impl Coder {
    fn encode_seq<'a>(
        coders: impl Iterator<Item = &'a Coder>,
        values: &[Value],
        out: &mut Vec<u8>,
    ) -> ValueResult<()> {
        for (index, (coder, value)) in coders.zip(values).enumerate() {
            at_index(index, || coder.encode(value, out))?;
        }
        Ok(())
    }

    fn encode(&self, value: &Value, out: &mut Vec<u8>) -> ValueResult<()> {
        match self {
            Coder::Unit => {
                if !value.is_null() {
                    return Err(expected("nothing (a unit value)", value));
                }
            }
            Coder::Bool => out.push(u8::from(boolean(value)?)),
            Coder::Num(n) | Coder::BigInt(n) => {
                let number = unsigned(value, n * 8)?;
                out.extend_from_slice(&number.to_be_bytes::<32>()[32 - n..]);
            }
            Coder::Hex(n) => out.extend(fixed_bytes(value, *n)?),
            Coder::StrArray(n) => {
                let text = text(value)?;
                if text.len() != *n {
                    return Err(ValueError::new(format!(
                        "expected a string of {n} bytes, got {}",
                        text.len()
                    )));
                }
                out.extend_from_slice(text.as_bytes());
            }
            Coder::Str => {
                let text = text(value)?;
                length_prefix(text.len(), out);
                out.extend_from_slice(text.as_bytes());
            }
            Coder::Bytes | Coder::RawSlice => {
                let decoded = bytes(value)?;
                length_prefix(decoded.len(), out);
                out.extend(decoded);
            }
            Coder::Array(element, n) => {
                let values = array(value)?;
                if values.len() != *n {
                    return Err(ValueError::new(format!(
                        "expected an array of {n} items, got {}",
                        values.len()
                    )));
                }
                Self::encode_seq(std::iter::repeat_n(&**element, *n), values, out)?;
            }
            Coder::Vec(element) => {
                let values = array(value)?;
                length_prefix(values.len(), out);
                Self::encode_seq(std::iter::repeat_n(&**element, values.len()), values, out)?;
            }
            Coder::Tuple(items) => {
                let values = array(value)?;
                if values.len() != items.len() {
                    return Err(ValueError::new(format!(
                        "expected a tuple of {} items, got {}",
                        items.len(),
                        values.len()
                    )));
                }
                Self::encode_seq(items.iter(), values, out)?;
            }
            Coder::Struct(fields) => {
                let entries = object(value)?;
                for (key, coder) in fields {
                    let field = entries.get(key).unwrap_or(&Value::Null);
                    at_key(key, || coder.encode(field, out))?;
                }
            }
            Coder::Enum(variants) => {
                let entries = object(value)?;
                let case = at_key("case", || text(entries.get("case").unwrap_or(&Value::Null)))?;
                let (position, (_, payload)) = variants
                    .iter()
                    .enumerate()
                    .find(|(_, (name, _))| name == case)
                    .ok_or_else(|| {
                        let names: Vec<&str> =
                            variants.iter().map(|(name, _)| name.as_str()).collect();
                        ValueError::new(format!(
                            "{case:?} is not a case of this enum; its cases are {}",
                            names.join(", ")
                        ))
                        .at_key("case")
                    })?;
                out.extend_from_slice(&(position as u64).to_be_bytes());
                at_key("payload", || {
                    payload.encode(entries.get("payload").unwrap_or(&Value::Null), out)
                })?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use proptest::prelude::*;

    use super::super::log_decoder::tests::{abi_logging, decoder, shape_with_sample, LOG_ID};
    use crate::ecosystems::simulated_value::test_json;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2000))]

        // Beside `decodes_every_shape`: every value it decodes encodes back to
        // the bytes it came from.
        #[test]
        fn encodes_every_shape_back_to_its_bytes((shape, (bytes, value)) in shape_with_sample()) {
            let decoder = decoder(&abi_logging(&shape), LOG_ID).unwrap();
            prop_assert_eq!(decoder.encode(&test_json::of(&value)), Ok(bytes));
        }
    }

    #[test]
    fn names_the_field_a_value_does_not_fit() {
        use super::super::log_decoder::tests::Shape;
        let shape = Shape::Struct(vec![Shape::Bool, Shape::Vec(Box::new(Shape::U8))]);
        let decoder = decoder(&abi_logging(&shape), LOG_ID).unwrap();
        let error = decoder
            .encode(&serde_json::json!({"f0": true, "f1": [1, 256]}))
            .unwrap_err();
        assert_eq!(
            error.describe("params"),
            "params.f1[1]: 256 does not fit in 8 bits"
        );
    }
}

use std::borrow::Cow;
use std::sync::LazyLock;

use alloy_primitives::{Sign, I256, U256};
use anyhow::{anyhow, bail, Context, Result};
use bytes::Bytes;

use super::ch_type::{decimal_bytes, ChType, MAX_DECIMAL_PRECISION};
use super::table::Table;
use crate::storage::changes::ChangeSet;
use crate::storage::columnar::{self, ColumnKind};
use crate::storage::rows::{Cell, ReadKind};
use crate::storage::schema::iso_millis;
use crate::storage::schema::FieldType;
use crate::storage::types::{DELETE, SET};

fn put_varint(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7F) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

fn put_bytes(out: &mut Vec<u8>, value: &[u8]) {
    put_varint(out, value.len() as u64);
    out.extend_from_slice(value);
}

/// Without its NUL bytes: Postgres keeps none in text, and both stores have to
/// hold the same value for one entity.
pub(super) fn put_string(out: &mut Vec<u8>, value: &str) {
    if value.contains('\0') {
        put_bytes(out, value.replace('\0', "").as_bytes());
    } else {
        put_bytes(out, value.as_bytes());
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Rounding {
    /// As Postgres rounds a numeric(P, S): the entity lands in both stores, and
    /// ClickHouse's own cast, which truncates, would leave this one an ulp under
    /// the other.
    HalfAwayFromZero,
    Floor,
    Ceiling,
}

fn decimal_to_i256(text: &str, scale: u32) -> Result<I256> {
    decimal_at_scale(text, scale, Rounding::HalfAwayFromZero)
}

/// The integer a decimal is at `scale` places, the digits past them rounded
/// as `rounding` says.
pub(super) fn decimal_at_scale(text: &str, scale: u32, rounding: Rounding) -> Result<I256> {
    let text = text.trim();
    if text.is_empty() {
        bail!("a Decimal column cannot hold an empty value");
    }
    // BigDecimal's toString renders large or tiny magnitudes in exponential form.
    let (mantissa, exponent) = match text.find(['e', 'E']) {
        Some(i) => (&text[..i], text[i + 1..].parse::<i32>()?),
        None => (text, 0),
    };
    let (negative, mantissa) = match mantissa.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, mantissa.strip_prefix('+').unwrap_or(mantissa)),
    };
    let (int_part, frac_part) = match mantissa.split_once('.') {
        Some((i, f)) => (i, f),
        None => (mantissa, ""),
    };
    let wanted_frac = i64::from(scale) + i64::from(exponent);
    let kept_frac = usize::try_from(wanted_frac).map_or(0, |wanted| wanted.min(frac_part.len()));
    let overflow = || anyhow!("decimal `{text}` overflows Int256");
    // Digits are gathered in a u64 and folded into the 256-bit magnitude 19 at
    // a time: a 256-bit multiply per digit costs several times the whole parse
    // of the 18-digit amounts most columns hold.
    let fold = |magnitude: U256, chunk: u64, chunk_digits: usize| {
        magnitude
            .checked_mul(POWERS_OF_TEN[chunk_digits])
            .and_then(|shifted| shifted.checked_add(U256::from(chunk)))
    };
    let mut magnitude = U256::ZERO;
    let (mut chunk, mut chunk_digits) = (0u64, 0usize);
    let mut digits = 0usize;
    for (part, kept) in [(int_part, int_part.len()), (frac_part, kept_frac)] {
        for (index, byte) in part.bytes().enumerate() {
            if !byte.is_ascii_digit() {
                bail!("`{text}` is not a decimal");
            }
            digits += 1;
            if index >= kept {
                continue;
            }
            chunk = chunk * 10 + u64::from(byte - b'0');
            chunk_digits += 1;
            if chunk_digits == U64_DIGITS {
                magnitude = fold(magnitude, chunk, chunk_digits).ok_or_else(overflow)?;
                (chunk, chunk_digits) = (0, 0);
            }
        }
    }
    magnitude = fold(magnitude, chunk, chunk_digits).ok_or_else(overflow)?;
    if digits == 0 {
        bail!("`{text}` is not a decimal");
    }
    let shift = wanted_frac - i64::try_from(kept_frac).map_err(|_| overflow())?;
    // Half away from zero looks at the first dropped digit alone; a floor or a
    // ceiling at whether any dropped digit is other than zero.
    let mut half_or_more = frac_part
        .as_bytes()
        .get(kept_frac)
        .is_some_and(|d| *d >= b'5');
    let mut dropped_any = frac_part.as_bytes()[kept_frac..].iter().any(|d| *d != b'0');
    let ten = U256::from(10u8);
    match shift.cmp(&0) {
        std::cmp::Ordering::Greater if !magnitude.is_zero() => {
            magnitude = usize::try_from(shift)
                .ok()
                .and_then(|shift| POWERS_OF_TEN.get(shift))
                .and_then(|power| magnitude.checked_mul(*power))
                .context("decimal overflows the column's precision")?;
        }
        std::cmp::Ordering::Greater => {}
        std::cmp::Ordering::Less => {
            for _ in 0..-shift {
                if magnitude.is_zero() {
                    half_or_more = false;
                    break;
                }
                let digit = magnitude % ten;
                half_or_more = digit >= U256::from(5u8);
                dropped_any |= !digit.is_zero();
                magnitude /= ten;
            }
        }
        std::cmp::Ordering::Equal => {}
    }
    let away_from_zero = match rounding {
        Rounding::HalfAwayFromZero => half_or_more,
        Rounding::Floor => negative && dropped_any,
        Rounding::Ceiling => !negative && dropped_any,
    };
    if away_from_zero {
        magnitude = magnitude
            .checked_add(U256::from(1u8))
            .context("decimal overflows the column's precision")?;
    }
    let sign = if negative {
        Sign::Negative
    } else {
        Sign::Positive
    };
    I256::checked_from_sign_and_abs(sign, magnitude)
        .context("decimal overflows the column's precision")
}

fn put_int_raw(out: &mut Vec<u8>, value: i128, bytes: usize) {
    out.extend_from_slice(&value.to_le_bytes()[..bytes]);
}

/// The most decimal digits a u64 always holds.
const U64_DIGITS: usize = 19;

/// `10^n` for every `n` a Decimal's precision can be.
static POWERS_OF_TEN: LazyLock<Vec<U256>> = LazyLock::new(|| {
    std::iter::successors(Some(U256::from(1u8)), |power| {
        Some(*power * U256::from(10u8))
    })
    .take(MAX_DECIMAL_PRECISION as usize + 1)
    .collect()
});

/// RowBinary carries a Decimal as the integer at its scale, in the column's
/// width of two's complement. Nothing on the server checks the integer against
/// the precision, so a wider one would be stored as given.
fn put_decimal(out: &mut Vec<u8>, value: I256, precision: u32, scale: u32) -> Result<()> {
    let width = decimal_bytes(precision)?;
    if value.unsigned_abs() >= POWERS_OF_TEN[precision as usize] {
        bail!(
            "{} is out of range for a Decimal({precision},{scale}) column",
            decimal_text(value, scale)
        );
    }
    out.extend_from_slice(&value.into_raw().to_le_bytes::<32>()[..width]);
    Ok(())
}

/// What the column accepts. RowBinary is just the raw integer, so nothing on the
/// server side rejects an out-of-range value: it wraps into whatever the bytes
/// happen to mean. Checking here is the only check there is: without it an
/// `Int!` set to 3e9 lands as a negative number.
fn int_bounds(ch_type: &ChType) -> Result<(i128, i128)> {
    Ok(match ch_type {
        ChType::Int32 => (i32::MIN as i128, i32::MAX as i128),
        ChType::Int64 => (i64::MIN as i128, i64::MAX as i128),
        ChType::Bool => (0, 1),
        ChType::UInt32 => (0, u32::MAX as i128),
        ChType::UInt64 => (0, u64::MAX as i128),
        ChType::DateTime64 => (DATETIME64_MIN_MS, DATETIME64_MAX_MS),
        ChType::Enum { variants } => {
            let width_max = if ChType::enum_bytes(variants) == 1 {
                i8::MAX as i128
            } else {
                i16::MAX as i128
            };
            (1, (variants.len() as i128).min(width_max))
        }
        other @ (ChType::Float64
        | ChType::String
        | ChType::Bytes
        | ChType::Decimal { .. }
        | ChType::Nullable(_)
        | ChType::Array(_)) => bail!("{other:?} is not an integer column"),
    })
}

/// The column's Int64 tick holds far more than the dates ClickHouse gives
/// meaning to: outside 1900-01-01..2299-12-31 the server stores the tick as
/// given and its date functions read it back as some other date.
const DATETIME64_MIN_MS: i128 = -2_208_988_800_000;
const DATETIME64_MAX_MS: i128 = 10_413_791_999_999;

fn put_int(out: &mut Vec<u8>, value: i128, ch_type: &ChType) -> Result<()> {
    let (min, max) = int_bounds(ch_type)?;
    if value < min || value > max {
        if let (ChType::DateTime64, Ok(ticks)) = (ch_type, i64::try_from(value)) {
            bail!(
                "{} is outside the range a DateTime64 column can hold, 1900-01-01 through \
                 2299-12-31",
                iso_millis(ticks)
            );
        }
        bail!("{value} is out of range for a {ch_type:?} column");
    }
    put_int_raw(out, value, fixed_width(ch_type)?);
    Ok(())
}

fn encode_text_scalar(out: &mut Vec<u8>, ch_type: &ChType, text: &str) -> Result<()> {
    match ch_type {
        ChType::String => put_string(out, text),
        ChType::Decimal { precision, scale } => {
            put_decimal(out, decimal_to_i256(text, *scale)?, *precision, *scale)?
        }
        ChType::Enum { .. } => {
            let numeric = ch_type
                .enum_value(text)
                .with_context(|| format!("`{text}` is not a variant of the enum column"))?;
            put_int(out, numeric as i128, ch_type)?;
        }
        other @ (ChType::Int32
        | ChType::Int64
        | ChType::UInt32
        | ChType::UInt64
        | ChType::Float64
        | ChType::Bool
        | ChType::Bytes
        | ChType::DateTime64
        | ChType::Nullable(_)
        | ChType::Array(_)) => {
            let value = decimal_to_i256(text, 0)?;
            let value = i128::try_from(value)
                .map_err(|_| anyhow!("{value} is out of range for a {other:?} column"))?;
            put_int(out, value, other)?
        }
    }
    Ok(())
}

fn json_integer(number: &serde_json::Number, ch_type: &ChType) -> Result<i128> {
    if let Some(value) = number.as_i64() {
        return Ok(i128::from(value));
    }
    if let Some(value) = number.as_u64() {
        return Ok(i128::from(value));
    }
    let float = number
        .as_f64()
        .with_context(|| format!("`{number}` is not a number a {ch_type:?} column can hold"))?;
    float_integer(float, ch_type)
}

/// A whole float as the integer an integer column takes.
#[expect(
    clippy::cast_possible_truncation,
    reason = "one past i128 saturates, and `put_int` refuses it with every other value past \
              the column's bounds"
)]
fn float_integer(value: f64, ch_type: &ChType) -> Result<i128> {
    if !value.is_finite() || value.fract() != 0.0 {
        bail!("{value} is not an integer, which a {ch_type:?} column requires");
    }
    Ok(value as i128)
}

fn encode_json_value(out: &mut Vec<u8>, ch_type: &ChType, value: &serde_json::Value) -> Result<()> {
    use serde_json::Value;
    match (ch_type, value) {
        (ChType::Nullable(inner), _) => {
            if value.is_null() {
                out.push(1);
            } else {
                out.push(0);
                encode_json_value(out, inner, value)?;
            }
        }
        // Outside a Nullable column RowBinary has nowhere to put a null, and
        // writing the type's default would store a value the handler never set.
        (_, Value::Null) => bail!("null is not a value a {ch_type:?} element can hold"),
        (ChType::Array(inner), _) => {
            let items = value
                .as_array()
                .context("expected a JSON array for an Array column")?;
            put_varint(out, items.len() as u64);
            for item in items {
                encode_json_value(out, inner, item)?;
            }
        }
        (ChType::Bool, Value::Bool(bit)) => out.push(u8::from(*bit)),
        (ChType::Float64, Value::Number(number)) => {
            let float = number
                .as_f64()
                .context("a Float64 element must be a finite JSON number")?;
            out.extend_from_slice(&float.to_le_bytes())
        }
        (ChType::String, Value::String(text)) => put_string(out, text),
        (ChType::String, _) => put_string(out, &value.to_string()),
        // A Uint8Array inside a JSON document arrives as its byte values.
        (ChType::Bytes, Value::Array(items)) => {
            let bytes = items
                .iter()
                .map(|item| {
                    item.as_u64()
                        .and_then(|byte| u8::try_from(byte).ok())
                        .with_context(|| format!("`{item}` is not a byte"))
                })
                .collect::<Result<Vec<u8>>>()?;
            put_bytes(out, &bytes)
        }
        (ChType::Enum { .. } | ChType::Decimal { .. }, Value::String(text)) => {
            encode_text_scalar(out, ch_type, text)?
        }
        (ChType::Decimal { precision, scale }, Value::Number(number)) => put_decimal(
            out,
            decimal_to_i256(&number.to_string(), *scale)?,
            *precision,
            *scale,
        )?,
        (ChType::Enum { .. }, _) => {
            bail!("`{value}` is not a value a {ch_type:?} element can hold")
        }
        (_, Value::Number(number)) => put_int(out, json_integer(number, ch_type)?, ch_type)?,
        _ => bail!("`{value}` is not a value a {ch_type:?} element can hold"),
    }
    Ok(())
}

fn fixed_width(ch_type: &ChType) -> Result<usize> {
    Ok(match ch_type {
        ChType::Bool => 1,
        ChType::Int32 | ChType::UInt32 => 4,
        ChType::Int64 | ChType::UInt64 | ChType::DateTime64 => 8,
        ChType::Float64 => 8,
        ChType::Decimal { precision, .. } => decimal_bytes(*precision)?,
        ChType::Enum { variants } => ChType::enum_bytes(variants),
        other @ (ChType::String | ChType::Bytes | ChType::Nullable(_) | ChType::Array(_)) => {
            bail!("{other:?} has no fixed width")
        }
    })
}

fn put_default(out: &mut Vec<u8>, ch_type: &ChType) -> Result<()> {
    match ch_type {
        ChType::Nullable(_) => out.push(1),
        ChType::Array(_) => put_varint(out, 0),
        ChType::String | ChType::Bytes => put_varint(out, 0),
        ChType::Float64 => out.extend_from_slice(&0f64.to_le_bytes()),
        // An Enum's default is its first variant, numbered 1, which is how
        // ClickHouse fills an omitted enum column.
        ChType::Enum { variants } => put_int_raw(out, 1, ChType::enum_bytes(variants)),
        other @ (ChType::Int32
        | ChType::Int64
        | ChType::UInt32
        | ChType::UInt64
        | ChType::Bool
        | ChType::DateTime64
        | ChType::Decimal { .. }) => out.extend(std::iter::repeat_n(0u8, fixed_width(other)?)),
    }
    Ok(())
}

/// One staged cell, read straight out of the arena JavaScript filled.
fn encode_cell(
    out: &mut Vec<u8>,
    ch_type: &ChType,
    values: &columnar::Column,
    row: usize,
) -> Result<()> {
    let (ch_type, is_nullable) = match ch_type {
        ChType::Nullable(inner) => {
            if values.is_null(row) {
                out.push(1);
                return Ok(());
            }
            out.push(0);
            (inner.as_ref(), true)
        }
        other @ (ChType::Int32
        | ChType::Int64
        | ChType::UInt32
        | ChType::UInt64
        | ChType::Float64
        | ChType::Bool
        | ChType::String
        | ChType::Bytes
        | ChType::DateTime64
        | ChType::Decimal { .. }
        | ChType::Enum { .. }
        | ChType::Array(_)) => (other, false),
    };
    if !is_nullable && values.is_null(row) {
        return put_default(out, ch_type);
    }

    match (values.kind(), ch_type) {
        // Nothing registers one: a ClickHouse array is staged as the JSON text
        // of its elements.
        (ColumnKind::List, _) => bail!("a list column is not one this encoder writes yet"),
        (ColumnKind::F64, ChType::Float64) => {
            let value = values.f64_at(row);
            if !value.is_finite() {
                bail!(
                    "{value} is not a value a Float64 column can hold. Store a finite number, \
                     or keep it out of the entity."
                );
            }
            out.extend_from_slice(&value.to_le_bytes())
        }
        (ColumnKind::F64, other) => put_int(out, float_integer(values.f64_at(row), other)?, other)?,
        (ColumnKind::U64, ChType::Float64) => {
            out.extend_from_slice(&(values.u64_at(row) as f64).to_le_bytes())
        }
        (ColumnKind::U64, ChType::UInt64) => {
            out.extend_from_slice(&values.u64_at(row).to_le_bytes())
        }
        (ColumnKind::I64, ChType::Int64) => {
            out.extend_from_slice(&values.i64_at(row).to_le_bytes())
        }
        (ColumnKind::U64, other) => put_int(out, values.u64_at(row) as i128, other)?,
        (ColumnKind::I64, other) => put_int(out, values.i64_at(row) as i128, other)?,
        (ColumnKind::Text, ChType::Array(_)) => {
            let parsed: serde_json::Value =
                serde_json::from_slice(values.bytes_at(row)).context("value is not JSON")?;
            encode_json_value(out, ch_type, &parsed)?;
        }
        (ColumnKind::Text, other) => encode_text_scalar(out, other, values.str_at(row)?)?,
        (ColumnKind::Bytes, ChType::Bytes) => put_bytes(out, values.bytes_at(row)),
        (ColumnKind::Bytes, other) => {
            bail!("raw bytes are not a value a {other:?} column can hold")
        }
    }
    Ok(())
}

#[derive(Debug)]
pub(crate) struct EncodedRows {
    pub body: Bytes,
    pub row_offsets: Vec<usize>,
}

impl EncodedRows {
    pub(crate) fn rows(&self) -> usize {
        self.row_offsets.len()
    }

    pub(crate) fn slice(&self, start: usize, end: usize) -> Bytes {
        let from = self.row_offsets[start];
        let to = match self.row_offsets.get(end) {
            Some(offset) => *offset,
            None => self.body.len(),
        };
        self.body.slice(from..to)
    }
}

/// A value of one of the indexer's own tables, which Rust writes itself rather
/// than having JavaScript stage it.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Value {
    Null,
    Int(i128),
    Text(String),
    #[cfg(test)]
    Bool(bool),
    #[cfg(test)]
    Bytes(Vec<u8>),
    #[cfg(test)]
    Float(f64),
    #[cfg(test)]
    List(Vec<Value>),
}

fn encode_value(out: &mut Vec<u8>, ch_type: &ChType, value: &Value) -> Result<()> {
    match (ch_type, value) {
        (ChType::Nullable(_), Value::Null) => out.push(1),
        (ChType::Nullable(inner), value) => {
            out.push(0);
            encode_value(out, inner, value)?;
        }
        (_, Value::Null) => bail!("null is not a value a {ch_type:?} column can hold"),
        #[cfg(test)]
        (ChType::Array(inner), Value::List(items)) => {
            put_varint(out, items.len() as u64);
            for item in items {
                encode_value(out, inner, item)?;
            }
        }
        #[cfg(test)]
        (ChType::Float64, Value::Float(float)) => out.extend_from_slice(&float.to_le_bytes()),
        #[cfg(test)]
        (ChType::Bool, Value::Bool(bit)) => out.push(u8::from(*bit)),
        (ChType::String, Value::Text(text)) => put_string(out, text),
        #[cfg(test)]
        (ChType::Bytes | ChType::String, Value::Bytes(bytes)) => put_bytes(out, bytes),
        (ChType::Enum { .. } | ChType::Decimal { .. }, Value::Text(text)) => {
            encode_text_scalar(out, ch_type, text)?
        }
        (_, Value::Int(int)) => put_int(out, *int, ch_type)?,
        (_, value) => bail!("{value:?} is not a value a {ch_type:?} column can hold"),
    }
    Ok(())
}

pub(crate) fn encode_values(types: &[ChType], rows: &[Vec<Value>]) -> Result<EncodedRows> {
    let mut body = Vec::with_capacity(rows.len() * types.len() * 8);
    let mut row_offsets = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        if row.len() != types.len() {
            bail!(
                "row {index} has {} values for {} columns",
                row.len(),
                types.len()
            );
        }
        row_offsets.push(body.len());
        for (column, (ch_type, value)) in types.iter().zip(row).enumerate() {
            encode_value(&mut body, ch_type, value)
                .with_context(|| format!("encoding column {column} row {index}"))?;
        }
    }
    Ok(EncodedRows {
        body: body.into(),
        row_offsets,
    })
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Result<&'a [u8]> {
        let end = self
            .at
            .checked_add(length)
            .filter(|end| *end <= self.bytes.len())
            .with_context(|| {
                format!(
                    "the answer ended {} bytes into a value that needs {length}",
                    self.bytes.len().saturating_sub(self.at)
                )
            })?;
        let taken = &self.bytes[self.at..end];
        self.at = end;
        Ok(taken)
    }

    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn varint(&mut self) -> Result<u64> {
        let mut value = 0u64;
        let mut shift = 0u32;
        loop {
            let byte = self.byte()?;
            value |= u64::from(byte & 0x7F)
                .checked_shl(shift)
                .context("varint is wider than 64 bits")?;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
            shift += 7;
        }
    }

    fn signed(&mut self, width: usize) -> Result<i128> {
        let bytes = self.take(width)?;
        let mut padded = [0u8; 16];
        padded[..width].copy_from_slice(bytes);
        // Sign-extended from the width's own top bit.
        if bytes[width - 1] & 0x80 != 0 {
            padded[width..].fill(0xFF);
        }
        Ok(i128::from_le_bytes(padded))
    }

    fn decimal(&mut self, width: usize) -> Result<I256> {
        let bytes = self.take(width)?;
        let mut padded = [0u8; 32];
        padded[..width].copy_from_slice(bytes);
        if bytes[width - 1] & 0x80 != 0 {
            padded[width..].fill(0xFF);
        }
        Ok(I256::from_raw(U256::from_le_bytes(padded)))
    }

    fn unsigned(&mut self, width: usize) -> Result<u128> {
        let bytes = self.take(width)?;
        let mut padded = [0u8; 16];
        padded[..width].copy_from_slice(bytes);
        Ok(u128::from_le_bytes(padded))
    }

    fn is_done(&self) -> bool {
        self.at == self.bytes.len()
    }
}

/// A Decimal's integer at its scale, rendered the way Postgres renders a
/// `numeric(P, S)`: every one of its `scale` places written out.
pub(super) fn decimal_text(value: I256, scale: u32) -> String {
    let negative = value.is_negative();
    let digits = value.unsigned_abs().to_string();
    let scale = scale as usize;
    let mut rendered = String::with_capacity(digits.len() + scale + 2);
    if negative {
        rendered.push('-');
    }
    if scale == 0 {
        rendered.push_str(&digits);
        return rendered;
    }
    let padded = format!("{digits:0>width$}", width = scale + 1);
    let (whole, fraction) = padded.split_at(padded.len() - scale);
    rendered.push_str(whole);
    rendered.push('.');
    rendered.push_str(fraction);
    rendered
}

/// An integer as what it reads as: text where the column is wider than a
/// JavaScript number keeps exactly, a number otherwise.
fn integer_cell(value: i128, kind: ReadKind) -> Cell<'static> {
    match kind {
        ReadKind::Text => Cell::Str(Cow::Owned(value.to_string())),
        ReadKind::Bool => Cell::Bool(value != 0),
        ReadKind::Float
        | ReadKind::Timestamp
        | ReadKind::Bytes
        | ReadKind::List
        | ReadKind::Json
        | ReadKind::BigInt
        | ReadKind::Tape => Cell::Num(value as f64),
    }
}

fn decode_value<'a>(reader: &mut Reader<'a>, ch_type: &ChType, kind: ReadKind) -> Result<Cell<'a>> {
    Ok(match ch_type {
        ChType::Nullable(inner) => {
            if reader.byte()? != 0 {
                Cell::Null
            } else {
                decode_value(reader, inner, kind)?
            }
        }
        ChType::Array(inner) => {
            let length =
                usize::try_from(reader.varint()?).context("an array longer than memory")?;
            let mut items = Vec::with_capacity(length.min(4096));
            for _ in 0..length {
                items.push(decode_value(reader, inner, kind)?);
            }
            Cell::Arr(items)
        }
        ChType::Bool => Cell::Bool(reader.byte()? != 0),
        ChType::Int32 => integer_cell(reader.signed(4)?, kind),
        ChType::Int64 => integer_cell(reader.signed(8)?, kind),
        ChType::UInt32 => integer_cell(i128::try_from(reader.unsigned(4)?)?, kind),
        ChType::UInt64 => integer_cell(i128::try_from(reader.unsigned(8)?)?, kind),
        ChType::Float64 => Cell::Num(f64::from_le_bytes(
            reader.take(8)?.try_into().expect("took eight bytes"),
        )),
        ChType::DateTime64 => Cell::Timestamp(reader.signed(8)? as f64),
        ChType::Decimal { precision, scale } => Cell::Str(Cow::Owned(decimal_text(
            reader.decimal(decimal_bytes(*precision)?)?,
            *scale,
        ))),
        ChType::Enum { variants } => {
            let number = reader.signed(ChType::enum_bytes(variants))?;
            let variant = usize::try_from(number - 1)
                .ok()
                .and_then(|index| variants.get(index))
                .with_context(|| format!("{number} numbers no variant of {ch_type:?}"))?;
            Cell::Str(Cow::Owned(variant.clone()))
        }
        ChType::String | ChType::Bytes => {
            let length =
                usize::try_from(reader.varint()?).context("a string longer than memory")?;
            let bytes = reader.take(length)?;
            match kind {
                ReadKind::Bytes => Cell::Bytes(Cow::Borrowed(bytes)),
                ReadKind::Float
                | ReadKind::Bool
                | ReadKind::Timestamp
                | ReadKind::Text
                | ReadKind::List
                | ReadKind::Json
                | ReadKind::BigInt
                | ReadKind::Tape => Cell::Str(Cow::Borrowed(
                    std::str::from_utf8(bytes)
                        .context("a text column holds bytes that are not UTF-8")?,
                )),
            }
        }
    })
}

/// Reads a RowBinary answer whose columns are `columns`: each a type and what
/// its values read as (a list's elements, for an `Array`). Returns every row's
/// cells in turn.
pub(crate) fn decode<'a>(body: &'a [u8], columns: &[(ChType, ReadKind)]) -> Result<Vec<Cell<'a>>> {
    let mut reader = Reader { bytes: body, at: 0 };
    let mut cells = Vec::new();
    let mut row = 0usize;
    while !reader.is_done() {
        for (index, (ch_type, kind)) in columns.iter().enumerate() {
            cells.push(
                decode_value(&mut reader, ch_type, *kind)
                    .with_context(|| format!("reading column {index} of row {row}"))?,
            );
        }
        row += 1;
    }
    Ok(cells)
}

/// A list of documents, each its own text, where a missing one is the
/// document `null`: the column's elements can't hold nothing.
fn documents(list: &[u8]) -> Result<serde_json::Value> {
    let mut list: serde_json::Value =
        serde_json::from_slice(list).context("a list's value is not JSON")?;
    if let serde_json::Value::Array(documents) = &mut list {
        for document in documents.iter_mut().filter(|document| document.is_null()) {
            *document = serde_json::Value::String("null".to_string());
        }
    }
    Ok(list)
}

/// Appends every change of a change set to what `body` already holds as a row
/// of the table's history, so several change sets of one table go in one
/// insert.
///
/// A delete names the entity it removed and nothing else: every other field
/// is stored as its column's null or default. A document field a set left
/// empty is the document `null`, which is how the column says nothing.
pub(crate) fn encode_changes(
    body: &mut Vec<u8>,
    row_offsets: &mut Vec<usize>,
    table: &Table,
    changes: &ChangeSet,
) -> Result<()> {
    let fields = changes.fields();
    let change_type = super::ddl::change_type();
    for row in 0..changes.len() {
        row_offsets.push(body.len());
        let is_delete = changes.is_delete(row);
        for (index, column) in table.columns().iter().enumerate() {
            let ch_type = &column.ch_type;
            let encoded = match changes.entity.fields.get(index) {
                Some(field) => {
                    let values = &fields[index];
                    if is_delete && index != changes.id_index() {
                        match ch_type {
                            ChType::Nullable(_) => {
                                body.push(1);
                                Ok(())
                            }
                            other @ (ChType::Int32
                            | ChType::Int64
                            | ChType::UInt32
                            | ChType::UInt64
                            | ChType::Float64
                            | ChType::Bool
                            | ChType::String
                            | ChType::Bytes
                            | ChType::DateTime64
                            | ChType::Decimal { .. }
                            | ChType::Enum { .. }
                            | ChType::Array(_)) => put_default(body, other),
                        }
                    } else if field.field_type == FieldType::Json && !field.is_array {
                        if values.is_null(row) {
                            put_string(body, "null");
                            Ok(())
                        } else {
                            encode_cell(body, ch_type, values, row)
                        }
                    } else if field.field_type == FieldType::Json && !values.is_null(row) {
                        documents(values.bytes_at(row))
                            .and_then(|documents| encode_json_value(body, ch_type, &documents))
                    } else {
                        encode_cell(body, ch_type, values, row)
                    }
                }
                // Past the fields is the chain a per-chain entity appends.
                None => match changes.chain_id {
                    Some(chain_id) => put_int(body, i128::from(chain_id), ch_type),
                    None => Err(anyhow!("a per-chain entity's changes name no chain")),
                },
            };
            encoded
                .with_context(|| format!("encoding column `{}` row {row}", column.ch_column()))?;
        }
        put_int(body, i128::from(changes.checkpoint(row)), &ChType::UInt64)?;
        encode_text_scalar(body, &change_type, if is_delete { DELETE } else { SET })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::clickhouse::ch_type::test_support::parse_type;
    use pretty_assertions::assert_eq;

    /// Text and bytes are read in place rather than copied out of the answer.
    #[test]
    fn text_and_bytes_borrow_from_the_answer() {
        let body = b"\x02hi\x01\xff";
        let cells = decode(
            body,
            &[
                (ChType::String, ReadKind::Text),
                (ChType::Bytes, ReadKind::Bytes),
            ],
        )
        .unwrap();
        assert!(
            matches!(
                cells.as_slice(),
                [
                    Cell::Str(Cow::Borrowed("hi")),
                    Cell::Bytes(Cow::Borrowed([0xff]))
                ]
            ),
            "{cells:?}"
        );
    }

    /// A column and the arena backing it, so a test can keep owning the values
    /// a borrowed [`Column`] points at.
    struct TestColumn {
        name: String,
        ch_type: ChType,
        arena: columnar::Arena,
    }

    impl TestColumn {
        fn new(name: &str, ch_type: ChType, kind: ColumnKind, rows: usize) -> Self {
            Self {
                name: name.to_string(),
                ch_type,
                arena: columnar::Arena::new(rows.max(1), &[kind]).unwrap(),
            }
        }

        fn set_nulls(&mut self, nulls: &[u8]) {
            for (row, &null) in nulls.iter().enumerate() {
                if null != 0 {
                    self.arena.mark_null(0, row);
                }
            }
        }
    }

    fn encode(columns: &[TestColumn], rows: usize) -> Result<EncodedRows> {
        let (mut body, mut row_offsets) = (Vec::new(), Vec::new());
        for row in 0..rows {
            row_offsets.push(body.len());
            for column in columns {
                encode_cell(&mut body, &column.ch_type, &column.arena.columns()[0], row)
                    .with_context(|| format!("encoding column `{}` row {row}", column.name))?;
            }
        }
        Ok(EncodedRows {
            body: body.into(),
            row_offsets,
        })
    }

    fn text_column(name: &str, ty: &str, values: &[&str]) -> TestColumn {
        let mut column = TestColumn::new(name, parse_type(ty), ColumnKind::Text, values.len());
        for (row, value) in values.iter().enumerate() {
            column.arena.set_bytes(0, row, value.as_bytes());
        }
        column
    }

    fn f64_column(name: &str, ty: &str, values: &[f64]) -> TestColumn {
        let mut column = TestColumn::new(name, parse_type(ty), ColumnKind::F64, values.len());
        for (row, &value) in values.iter().enumerate() {
            column.arena.set_f64(0, row, value);
        }
        column
    }

    fn u64_column(name: &str, ty: &str, values: &[u64]) -> TestColumn {
        let mut column = TestColumn::new(name, parse_type(ty), ColumnKind::U64, values.len());
        for (row, &value) in values.iter().enumerate() {
            column.arena.set_u64(0, row, value);
        }
        column
    }

    fn bytes_column(name: &str, ty: ChType, values: &[&[u8]]) -> TestColumn {
        let mut column = TestColumn::new(name, ty, ColumnKind::Bytes, values.len());
        for (row, value) in values.iter().enumerate() {
            column.arena.set_bytes(0, row, value);
        }
        column
    }

    #[test]
    fn encodes_raw_bytes_with_a_varint_length() {
        let encoded = encode(
            &[bytes_column(
                "data",
                ChType::Bytes,
                &[&[0xff, 0x00, 0x10], &[]],
            )],
            2,
        )
        .unwrap();
        assert_eq!(
            (encoded.body, encoded.row_offsets),
            (vec![3, 0xff, 0x00, 0x10, 0].into(), vec![0, 4])
        );
    }

    #[test]
    fn a_null_bytes_cell_writes_the_null_marker() {
        let mut column = bytes_column("data", ChType::Nullable(Box::new(ChType::Bytes)), &[&[1]]);
        column.set_nulls(&[1]);
        let encoded = encode(&[column], 1).unwrap();
        assert_eq!(encoded.body, vec![1]);
    }

    #[test]
    fn a_bytes_list_arrives_as_json_byte_values() {
        let mut column = text_column("chunks", "Array(String)", &["[[1,255],[]]"]);
        column.ch_type = ChType::Array(Box::new(ChType::Bytes));
        let encoded = encode(&[column], 1).unwrap();
        assert_eq!(encoded.body, vec![2, 2, 1, 255, 0]);
    }

    #[test]
    fn a_bytes_list_element_past_a_byte_is_an_error() {
        let mut column = text_column("chunks", "Array(String)", &["[[256]]"]);
        column.ch_type = ChType::Array(Box::new(ChType::Bytes));
        let error = encode(&[column], 1).unwrap_err();
        assert_eq!(
            format!("{error:#}"),
            "encoding column `chunks` row 0: `256` is not a byte"
        );
    }

    #[test]
    fn encodes_multi_byte_characters_by_their_utf8_length() {
        let encoded = encode(&[text_column("id", "String", &["é😀"])], 1).unwrap();
        assert_eq!(encoded.body, "\u{6}é😀".as_bytes());
    }

    #[test]
    fn encodes_a_string_with_a_varint_length() {
        let encoded = encode(&[text_column("id", "String", &["abc"])], 1).unwrap();
        assert_eq!(encoded.body, vec![3, b'a', b'b', b'c']);
    }

    #[test]
    fn encodes_a_long_string_length_as_multi_byte_varint() {
        let long = "x".repeat(300);
        let encoded = encode(&[text_column("id", "String", &[&long])], 1).unwrap();
        assert_eq!(
            (&encoded.body[..2], encoded.body.len()),
            (&[0xAC, 0x02][..], 302)
        );
    }

    #[test]
    fn reads_back_the_varints_it_writes() {
        let mut out = Vec::new();
        for value in [0u64, 1, 127, 128, 300, u64::MAX] {
            put_varint(&mut out, value);
        }
        let mut reader = Reader { bytes: &out, at: 0 };
        let mut decoded = Vec::new();
        while !reader.is_done() {
            decoded.push(reader.varint().unwrap());
        }
        assert_eq!(decoded, vec![0, 1, 127, 128, 300, u64::MAX]);
    }

    #[test]
    fn encodes_fixed_width_integers_little_endian() {
        let encoded = encode(
            &[
                f64_column("a", "Int32", &[-2.0]),
                f64_column("b", "Bool", &[1.0]),
            ],
            1,
        )
        .unwrap();
        assert_eq!(encoded.body, vec![0xFE, 0xFF, 0xFF, 0xFF, 1]);
    }

    #[test]
    fn encodes_uint64_beyond_float_precision_exactly() {
        let column = u64_column("checkpoint", "UInt64", &[u64::MAX - 1]);
        let encoded = encode(&[column], 1).unwrap();
        assert_eq!(encoded.body, (u64::MAX - 1).to_le_bytes().to_vec());
    }

    #[test]
    fn encodes_decimal_by_scaling_the_literal() {
        let encoded = encode(
            &[
                text_column("a", "Decimal(9, 2)", &["1.5"]),
                text_column("b", "Decimal(38, 0)", &["-42"]),
            ],
            1,
        )
        .unwrap();
        let mut expected = 150i32.to_le_bytes().to_vec();
        expected.extend_from_slice(&(-42i128).to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn a_decimal_past_38_digits_takes_32_bytes_and_reads_back() {
        let widest = "9".repeat(76);
        let lowest = format!("-{widest}");
        let encoded = encode(
            &[text_column(
                "a",
                "Decimal(76, 0)",
                &["-2", widest.as_str(), lowest.as_str()],
            )],
            3,
        )
        .unwrap();
        let decoded = decode(
            &encoded.body,
            &[(parse_type("Decimal(76, 0)"), ReadKind::Text)],
        )
        .unwrap();
        assert_eq!(
            (&encoded.body[..32], decoded),
            (
                [[0xFEu8].as_slice(), &[0xFF; 31]].concat().as_slice(),
                vec![
                    Cell::Str(Cow::Borrowed("-2")),
                    Cell::Str(Cow::Owned(widest)),
                    Cell::Str(Cow::Owned(lowest)),
                ]
            )
        );
    }

    #[test]
    fn encodes_decimal_in_exponential_notation() {
        let encoded = encode(&[text_column("a", "Decimal(18, 4)", &["1.5e3"])], 1).unwrap();
        assert_eq!(encoded.body, 15_000_000i64.to_le_bytes().to_vec());
    }

    #[test]
    fn an_absurd_exponent_settles_instead_of_running_out_the_shift() {
        let tiny = encode(&[text_column("a", "Decimal(18, 4)", &["1e-1000000000"])], 1).unwrap();
        let huge = encode(&[text_column("a", "Decimal(18, 4)", &["1e1000000000"])], 1);
        assert_eq!(
            (tiny.body, huge.is_err()),
            (0i64.to_le_bytes().to_vec().into(), true)
        );
    }

    // Postgres rounds a numeric(P, S) half away from zero, and an entity lands
    // in both stores: the value ClickHouse holds has to be the one Postgres
    // holds, not one ulp under it.
    /// Digits are folded into the magnitude 19 at a time, so a length on
    /// either side of every fold has to come out as the number it spells.
    #[test]
    fn parses_a_decimal_of_every_length_around_each_fold() {
        let texts = [1, 18, 19, 20, 37, 38, 39, 57, 58, 76]
            .map(|length| format!("-{}", &"1234567890".repeat(8)[..length]));
        let parsed = texts
            .clone()
            .map(|text| decimal_to_i256(&text, 0).unwrap().to_string());
        let scaled = decimal_to_i256("1.2345678901234567890123", 20)
            .unwrap()
            .to_string();
        assert_eq!(
            (parsed, scaled),
            (texts, "123456789012345678901".to_string())
        );
    }

    #[test]
    fn rounds_a_decimal_below_the_column_scale_as_postgres_does() {
        let scaled: Vec<String> = [
            "1.29", "1.25", "-1.25", "1.24999", "0.05", "-0.05", "9.95", "2.5e-1", "1.25e-1",
            "5e-3",
        ]
        .into_iter()
        .map(|text| decimal_to_i256(text, 1).unwrap().to_string())
        .collect();
        assert_eq!(
            scaled,
            ["13", "13", "-13", "12", "1", "-1", "100", "3", "1", "0"]
        );
    }

    #[test]
    fn a_rounded_decimal_that_outgrows_the_column_is_refused() {
        let err = encode(&[text_column("a", "Decimal(3, 2)", &["9.995"])], 1).unwrap_err();
        assert!(
            format!("{err:#}").contains("out of range"),
            "expected a range error, got: {err:#}"
        );
    }

    #[test]
    fn rounds_a_decimal_array_element_as_postgres_does() {
        let encoded = encode(
            &[text_column(
                "xs",
                "Array(Decimal(18, 2))",
                &["[1.005,\"-1.005\"]"],
            )],
            1,
        )
        .unwrap();
        let mut expected = vec![2];
        for scaled in [101i64, -101] {
            expected.extend_from_slice(&scaled.to_le_bytes());
        }
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn encodes_an_enum_as_its_declared_value() {
        let encoded = encode(
            &[text_column(
                "envio_change",
                "Enum8('SET' = 1, 'DELETE' = 2)",
                &["DELETE"],
            )],
            1,
        )
        .unwrap();
        assert_eq!(encoded.body, vec![2]);
    }

    #[test]
    fn rejects_a_value_that_is_not_an_enum_variant() {
        let err = encode(&[text_column("e", "Enum8('SET' = 1)", &["NOPE"])], 1).unwrap_err();
        assert!(format!("{err:#}").contains("not a variant"));
    }

    #[test]
    fn rejects_an_enum_element_given_as_a_number() {
        let err = encode(
            &[text_column(
                "kinds",
                "Array(Enum8('SET' = 1, 'DELETE' = 2))",
                &["[1]"],
            )],
            1,
        )
        .unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `kinds` row 0: `1` is not a value a Enum { variants: [\"SET\", \
             \"DELETE\"] } element can hold"
        );
    }

    #[test]
    fn encodes_an_enum_element_that_names_its_variant() {
        let encoded = encode(
            &[text_column(
                "kinds",
                "Array(Enum8('SET' = 1, 'DELETE' = 2))",
                &["[\"DELETE\",\"SET\"]"],
            )],
            1,
        )
        .unwrap();
        assert_eq!(encoded.body, vec![2, 2, 1]);
    }

    #[test]
    fn rejects_a_discriminant_no_enum_variant_uses() {
        let ch_type = ChType::Enum {
            variants: vec!["SET".to_string(), "DELETE".to_string()],
        };
        let refused: Vec<bool> = [0i128, 1, 2, 3]
            .into_iter()
            .map(|value| put_int(&mut Vec::new(), value, &ch_type).is_err())
            .collect();
        assert_eq!(refused, vec![true, false, false, true]);
    }

    #[test]
    fn rejects_an_enum_discriminant_wider_than_its_storage() {
        let ch_type = ChType::Enum {
            variants: (0..=i16::MAX as usize + 1)
                .map(|index| index.to_string())
                .collect(),
        };
        let refused: Vec<bool> = [1i128, i16::MAX as i128, i16::MAX as i128 + 1]
            .into_iter()
            .map(|value| put_int(&mut Vec::new(), value, &ch_type).is_err())
            .collect();
        assert_eq!(refused, vec![false, false, true]);
    }

    #[test]
    fn encodes_nullable_with_a_leading_flag() {
        let mut column = text_column("s", "Nullable(String)", &["", "ab"]);
        column.set_nulls(&[1, 0]);
        let encoded = encode(&[column], 2).unwrap();
        assert_eq!(encoded.body, vec![1, 0, 2, b'a', b'b']);
    }

    #[test]
    fn encodes_an_array_from_json_text() {
        let encoded = encode(&[text_column("xs", "Array(UInt32)", &["[1,2,3]"])], 1).unwrap();
        let mut expected = vec![3];
        for v in [1u32, 2, 3] {
            expected.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn rejects_a_number_a_bool_column_cannot_hold() {
        let err = encode(&[text_column("flags", "Array(Bool)", &["[7]"])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `flags` row 0: 7 is out of range for a Bool column"
        );
    }

    #[test]
    fn rejects_a_scalar_number_a_bool_column_cannot_hold() {
        let err = encode(&[f64_column("flag", "Bool", &[7.0])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `flag` row 0: 7 is out of range for a Bool column"
        );
    }

    #[test]
    fn rejects_an_empty_decimal_string() {
        let err = encode(&[text_column("d", "Decimal(38, 0)", &[""])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `d` row 0: a Decimal column cannot hold an empty value"
        );
    }

    #[test]
    fn rejects_a_non_finite_float_for_a_bool_column() {
        let err = encode(&[f64_column("flag", "Bool", &[f64::NAN])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `flag` row 0: NaN is not an integer, which a Bool column requires"
        );
    }

    #[test]
    fn rejects_a_non_finite_float_for_a_float_column() {
        let refused: Vec<String> = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY]
            .into_iter()
            .map(|value| {
                let err = encode(&[f64_column("latest", "Float64", &[value])], 1).unwrap_err();
                format!("{err:#}")
            })
            .collect();
        assert_eq!(
            refused,
            ["NaN", "inf", "-inf"]
                .map(|value| format!(
                    "encoding column `latest` row 0: {value} is not a value a Float64 column can \
                     hold. Store a finite number, or keep it out of the entity."
                ))
                .to_vec()
        );
    }

    #[test]
    fn encodes_a_finite_float() {
        let encoded = encode(&[f64_column("latest", "Float64", &[1.5])], 1).unwrap();
        assert_eq!(encoded.body, 1.5f64.to_le_bytes().to_vec());
    }

    #[test]
    fn a_json_element_of_a_string_array_is_stored_as_its_text() {
        let encoded = encode(
            &[text_column(
                "xs",
                "Array(String)",
                &[r#"[{"a":1},2,true,"s"]"#],
            )],
            1,
        )
        .unwrap();
        let mut expected = vec![4];
        for value in [r#"{"a":1}"#, "2", "true", "s"] {
            expected.push(u8::try_from(value.len()).unwrap());
            expected.extend_from_slice(value.as_bytes());
        }
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn encodes_decimal_array_elements_given_as_json_numbers() {
        let encoded = encode(
            &[text_column("xs", "Array(Decimal(18, 2))", &["[10,-3,1.5]"])],
            1,
        )
        .unwrap();
        let mut expected = vec![3];
        for scaled in [1_000i64, -300, 150] {
            expected.extend_from_slice(&scaled.to_le_bytes());
        }
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn rejects_a_decimal_array_element_the_column_cannot_hold() {
        let encoded = encode(
            &[text_column("xs", "Array(Decimal(9, 2))", &["[99999999]"])],
            1,
        );
        assert!(
            encoded.is_err(),
            "expected the column's precision to refuse the value"
        );
    }

    #[test]
    fn encodes_an_array_of_decimal_strings() {
        let encoded = encode(
            &[text_column(
                "xs",
                "Array(Decimal(38, 0))",
                &["[\"10\",\"20\"]"],
            )],
            1,
        )
        .unwrap();
        let mut expected = vec![2];
        expected.extend_from_slice(&10i128.to_le_bytes());
        expected.extend_from_slice(&20i128.to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn encodes_a_uint64_array_element_past_float_precision() {
        let encoded = encode(
            &[text_column(
                "xs",
                "Array(UInt64)",
                &["[18446744073709551615]"],
            )],
            1,
        )
        .unwrap();
        let mut expected = vec![1];
        expected.extend_from_slice(&u64::MAX.to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn rejects_a_fractional_array_element_for_an_integer_column() {
        let err = encode(&[text_column("xs", "Array(Int32)", &["[1.5]"])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}").contains("is not an integer"),
            true,
            "expected an integrality error, got: {err:#}"
        );
    }

    // A null has no representation in a non-nullable element, so it has to be
    // refused rather than rendered: the text "null" would store verbatim in an
    // Array(String) and mean nothing anywhere else.
    #[test]
    fn rejects_a_null_element_for_a_non_nullable_inner_type() {
        let strings =
            encode(&[text_column("xs", "Array(String)", &["[\"a\",null]"])], 1).unwrap_err();
        let ints = encode(&[text_column("xs", "Array(Int32)", &["[null]"])], 1).unwrap_err();
        assert_eq!(
            (
                format!("{strings:#}").contains("null is not a value"),
                format!("{ints:#}").contains("null is not a value")
            ),
            (true, true),
            "expected null-element errors, got: {strings:#} / {ints:#}"
        );
    }

    #[test]
    fn encodes_a_null_element_where_the_inner_type_is_nullable() {
        let encoded = encode(
            &[text_column("xs", "Array(Nullable(UInt32))", &["[null,7]"])],
            1,
        )
        .unwrap();
        let mut expected = vec![2, 1, 0];
        expected.extend_from_slice(&7u32.to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn rejects_an_element_of_the_wrong_json_shape() {
        let err = encode(&[text_column("xs", "Array(Float64)", &["[true]"])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}").contains("is not a value a Float64 element can hold"),
            true,
            "expected a shape error, got: {err:#}"
        );
    }

    #[test]
    fn encodes_datetime64_as_millisecond_ticks() {
        let encoded = encode(
            &[f64_column("t", "DateTime64(3, 'UTC')", &[1234567890123.0])],
            1,
        )
        .unwrap();
        assert_eq!(encoded.body, 1234567890123i64.to_le_bytes().to_vec());
    }

    // RowBinary takes any Int64 tick, and ClickHouse stores one past its range
    // without complaint; the date it then reads back is a different one.
    #[test]
    fn rejects_a_date_outside_what_datetime64_represents() {
        let refused: Vec<String> = [253402214400000.0, -2208988800001.0]
            .into_iter()
            .map(|ticks| {
                let err =
                    encode(&[f64_column("t", "DateTime64(3, 'UTC')", &[ticks])], 1).unwrap_err();
                format!("{err:#}")
            })
            .collect();
        assert_eq!(
            refused,
            [
                "encoding column `t` row 0: 9999-12-31T00:00:00.000Z is outside the range a \
                 DateTime64 column can hold, 1900-01-01 through 2299-12-31",
                "encoding column `t` row 0: 1899-12-31T23:59:59.999Z is outside the range a \
                 DateTime64 column can hold, 1900-01-01 through 2299-12-31",
            ]
        );
    }

    #[test]
    fn accepts_the_exact_bounds_of_datetime64() {
        let encoded = encode(
            &[
                f64_column("min", "DateTime64(3, 'UTC')", &[-2208988800000.0]),
                f64_column("max", "DateTime64(3, 'UTC')", &[10413791999999.0]),
            ],
            1,
        )
        .unwrap();
        let mut expected = (-2208988800000i64).to_le_bytes().to_vec();
        expected.extend_from_slice(&10413791999999i64.to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn a_null_marker_on_a_required_column_writes_the_type_default() {
        let mut column = text_column("id", "String", &["", "ab"]);
        column.set_nulls(&[1, 0]);
        let encoded = encode(&[column], 2).unwrap();
        assert_eq!(encoded.body, vec![0, 2, b'a', b'b']);
    }

    #[test]
    fn a_null_marker_defaults_an_enum_to_its_first_variant() {
        let mut column = text_column("e", "Enum8('SET' = 1, 'DELETE' = 2)", &[""]);
        column.set_nulls(&[1]);
        let encoded = encode(&[column], 1).unwrap();
        assert_eq!(encoded.body, vec![1]);
    }

    #[test]
    fn row_offsets_allow_splitting_at_a_row_boundary() {
        let encoded = encode(&[text_column("id", "String", &["a", "bb", "ccc"])], 3).unwrap();
        assert_eq!(
            (
                encoded.rows(),
                encoded.slice(0, 1).to_vec(),
                encoded.slice(1, 3).to_vec()
            ),
            (3, vec![1, b'a'], vec![2, b'b', b'b', 3, b'c', b'c', b'c'])
        );
    }

    #[test]
    fn rejects_an_integer_wider_than_its_column() {
        let too_big = encode(&[f64_column("n", "Int32", &[3e9])], 1).unwrap_err();
        let negative_unsigned = encode(&[f64_column("n", "UInt32", &[-1.0])], 1).unwrap_err();
        assert_eq!(
            (
                format!("{too_big:#}").contains("out of range"),
                format!("{negative_unsigned:#}").contains("out of range")
            ),
            (true, true)
        );
    }

    #[test]
    fn rejects_an_array_element_wider_than_its_column() {
        let err = encode(&[text_column("xs", "Array(Int32)", &["[3000000000]"])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}").contains("out of range"),
            true,
            "expected a range error, got: {err:#}"
        );
    }

    #[test]
    fn accepts_the_exact_bounds_of_a_column() {
        let encoded = encode(
            &[
                f64_column("min", "Int32", &[f64::from(i32::MIN)]),
                f64_column("max", "UInt32", &[f64::from(u32::MAX)]),
            ],
            1,
        )
        .unwrap();
        let mut expected = i32::MIN.to_le_bytes().to_vec();
        expected.extend_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(encoded.body, expected);
    }

    #[test]
    fn rejects_a_decimal_past_the_columns_precision() {
        let err = encode(&[text_column("d", "Decimal(10, 8)", &["1e11"])], 1).unwrap_err();
        assert!(
            format!("{err:#}").contains("out of range"),
            "expected a range error, got: {err:#}"
        );
    }

    #[test]
    fn accepts_a_decimal_at_the_columns_precision() {
        let encoded = encode(&[text_column("d", "Decimal(10, 8)", &["99.99999999"])], 1).unwrap();
        assert_eq!(encoded.body, 9_999_999_999i64.to_le_bytes().to_vec());
    }

    #[test]
    fn rejects_a_decimal_that_overflows_while_scaling() {
        let err = encode(&[text_column("d", "Decimal(76, 8)", &["1e80"])], 1).unwrap_err();
        assert_eq!(
            format!("{err:#}"),
            "encoding column `d` row 0: decimal overflows the column's precision"
        );
    }

    #[test]
    fn a_decimal_padded_with_leading_zeros_keeps_its_value() {
        let padded = format!("{}42", "0".repeat(60));
        let encoded = encode(&[text_column("d", "Decimal(38, 0)", &[&padded])], 1).unwrap();
        assert_eq!(encoded.body, 42i128.to_le_bytes().to_vec());
    }

    #[test]
    fn a_decimal_with_more_fractional_digits_than_the_scale_keeps_its_value() {
        let value = format!("1.{}", "9".repeat(60));
        let encoded = encode(&[text_column("d", "Decimal(38, 2)", &[&value])], 1).unwrap();
        assert_eq!(encoded.body, 200i128.to_le_bytes().to_vec());
    }

    #[test]
    fn rejects_a_non_digit_among_the_truncated_digits_of_a_decimal() {
        let err = encode(&[text_column("d", "Decimal(38, 2)", &["1.23x"])], 1).unwrap_err();
        assert!(
            format!("{err:#}").contains("is not a decimal"),
            "expected a parse error, got: {err:#}"
        );
    }

    #[test]
    fn rejects_a_fractional_value_for_an_integer_column() {
        let err = encode(&[f64_column("n", "Int32", &[1.5])], 1).unwrap_err();
        assert!(
            format!("{err:#}").contains("is not an integer"),
            "expected an integrality error, got: {err:#}"
        );
    }

    /// Each value is read as what Postgres hands back for the same field: an
    /// integer wider than a JavaScript number as its digits, a Decimal at its
    /// scale, an enum by name.
    #[test]
    fn reads_back_every_type_the_encoder_writes() {
        let columns = [
            ("Int32", ReadKind::Float, Value::Int(-7)),
            ("UInt32", ReadKind::Text, Value::Int(4_000_000_000)),
            ("UInt64", ReadKind::Text, Value::Int(9_007_199_254_740_993)),
            ("Int64", ReadKind::Text, Value::Int(-3)),
            ("Float64", ReadKind::Float, Value::Float(1.5)),
            ("Bool", ReadKind::Bool, Value::Bool(true)),
            (
                "DateTime64(3, 'UTC')",
                ReadKind::Timestamp,
                Value::Int(1_700_000_000_123),
            ),
            (
                "Decimal(18, 2)",
                ReadKind::Text,
                Value::Text("-12.5".to_string()),
            ),
            (
                "Decimal(38, 0)",
                ReadKind::Text,
                Value::Text("123456789012345678901234567890".to_string()),
            ),
            ("Nullable(String)", ReadKind::Text, Value::Null),
            (
                "Array(Int32)",
                ReadKind::Float,
                Value::List(vec![Value::Int(1), Value::Int(-1)]),
            ),
            (
                "Enum8('SET' = 1, 'DELETE' = 2)",
                ReadKind::Text,
                Value::Text("DELETE".to_string()),
            ),
        ]
        .map(|(ty, kind, value)| (parse_type(ty), kind, value));
        let types = columns
            .iter()
            .map(|(ty, _, _)| ty.clone())
            .collect::<Vec<_>>();
        let encoded = encode_values(
            &types,
            &[columns.iter().map(|(_, _, value)| value.clone()).collect()],
        )
        .unwrap();
        let reads = columns
            .iter()
            .map(|(ty, kind, _)| (ty.clone(), *kind))
            .collect::<Vec<_>>();

        assert_eq!(
            decode(&encoded.body, &reads).unwrap(),
            vec![
                Cell::Num(-7.0),
                Cell::Str("4000000000".into()),
                Cell::Str("9007199254740993".into()),
                Cell::Str("-3".into()),
                Cell::Num(1.5),
                Cell::Bool(true),
                Cell::Timestamp(1_700_000_000_123.0),
                Cell::Str("-12.50".into()),
                Cell::Str("123456789012345678901234567890".into()),
                Cell::Null,
                Cell::Arr(vec![Cell::Num(1.0), Cell::Num(-1.0)]),
                Cell::Str("DELETE".into()),
            ]
        );
    }

    #[test]
    fn a_decimal_reads_with_every_place_its_scale_declares() {
        assert_eq!(
            [(0, 2), (5, 2), (-5, 2), (150, 2), (-12345, 0)]
                .map(|(value, scale)| decimal_text(I256::try_from(value).unwrap(), scale)),
            ["0.00", "0.05", "-0.05", "1.50", "-12345"].map(str::to_string)
        );
    }

    #[test]
    fn bytes_read_back_as_bytes_and_text_as_text() {
        let encoded = encode_values(
            &[ChType::Bytes, ChType::String],
            &[vec![
                Value::Bytes(vec![0, 255]),
                Value::Text("é".to_string()),
            ]],
        )
        .unwrap();
        assert_eq!(
            decode(
                &encoded.body,
                &[
                    (ChType::Bytes, ReadKind::Bytes),
                    (ChType::String, ReadKind::Json)
                ]
            )
            .unwrap(),
            vec![Cell::Bytes(vec![0, 255].into()), Cell::Str("é".into())]
        );
    }

    #[test]
    fn an_answer_that_ends_inside_a_value_is_an_error_not_a_panic() {
        assert_eq!(
            format!(
                "{:#}",
                decode(&[5, b'a'], &[(ChType::String, ReadKind::Text)]).unwrap_err()
            ),
            "reading column 0 of row 0: the answer ended 1 bytes into a value that needs 5"
        );
    }

    /// A delete row carries no entity, so the chain a per-chain entity's row
    /// belongs to comes from the change set's scope, for sets and deletes
    /// alike, and a cross-chain entity's rows carry none.
    #[test]
    fn every_history_row_carries_its_change_sets_chain() {
        use crate::storage::changes::test_support::{change_set, Change};
        use crate::storage::clickhouse::table::test_support::{account, per_chain_account};

        let history = |table: &Table, chain_id: Option<i64>| {
            let entity = std::sync::Arc::new(crate::storage::schema::Entity {
                chain_id: chain_id.map(|_| crate::storage::schema::ChainIdColumn {
                    pg_column: "chainId".to_string(),
                    ch_column: "chain_id".to_string(),
                }),
                ..crate::storage::clickhouse::table::test_support::entity_input(
                    "Account",
                    table
                        .columns()
                        .iter()
                        .filter(|column| column.field.name != "chainId")
                        .map(|column| column.field.clone())
                        .collect(),
                )
            });
            let width = entity.fields.len();
            let mut set = vec![Some("a")];
            set.resize(width, Some("1"));
            let changes = change_set(
                entity,
                chain_id,
                true,
                &[Change::Set(&set, 3), Change::Delete("b", 4)],
            );
            let (mut body, mut offsets) = (Vec::new(), Vec::new());
            encode_changes(&mut body, &mut offsets, table, &changes).unwrap();
            let types = table
                .entity
                .history_columns()
                .into_iter()
                .map(|(_, ch_type)| (ch_type, ReadKind::Text))
                .collect::<Vec<_>>();
            decode(&body, &types)
                .unwrap()
                .chunks(types.len())
                .map(|row| {
                    row.iter()
                        .map(|cell| match cell {
                            Cell::Str(text) => text.to_string(),
                            Cell::Num(number) => number.to_string(),
                            Cell::Null => "null".to_string(),
                            other @ (Cell::Bool(_)
                            | Cell::Bytes(_)
                            | Cell::Timestamp(_)
                            | Cell::Arr(_)) => format!("{other:?}"),
                        })
                        .collect::<Vec<_>>()
                })
                .collect::<Vec<_>>()
        };
        let strings = |cells: &[&str]| {
            cells
                .iter()
                .map(|cell| cell.to_string())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            (
                history(&per_chain_account(), Some(137)),
                history(&account(), None),
            ),
            (
                vec![
                    strings(&["a", "137", "3", "SET"]),
                    strings(&["b", "137", "4", "DELETE"]),
                ],
                vec![
                    strings(&["a", "1", "1", "3", "SET"]),
                    strings(&["b", "", "", "4", "DELETE"]),
                ],
            )
        );
    }
}

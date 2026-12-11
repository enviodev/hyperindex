//! Turning a result row into the JavaScript values the storage layer expects.
//!
//! `tokio_postgres` asks the server for binary (its Bind always sends result
//! format 1), while the schemas on the other side are written against each
//! type's text form. So each type is decoded from binary here and rendered into
//! the JavaScript value its text form parses to. Where the two could differ
//! (`numeric` above all), the text rendering is reproduced digit for digit
//! rather than approximated through a float.
//!
//! `int8` and `numeric` arrive as strings: only int2, int4, oid, float4 and
//! float8 become numbers.

use anyhow::{bail, Context, Result};
use std::borrow::Cow;
use tokio_postgres::types::{FromSql, Kind, Type};
use tokio_postgres::Row;

use super::client::Column;
use crate::storage::rows::{Cell, ColumnRead, Decoded, ReadKind, ResultSet};

/// Days between 2000-01-01, which Postgres counts from, and the Unix epoch.
const POSTGRES_EPOCH_DAYS: i64 = 10957;
const MILLIS_PER_DAY: i64 = 86_400_000;

/// The OIDs decoded as something other than text. The ones absent here are the
/// reason `int8` and `numeric` come back as strings.
mod oid {
    pub(super) const BOOL: u32 = 16;
    pub(super) const BYTEA: u32 = 17;
    pub(super) const INT8: u32 = 20;
    pub(super) const INT2: u32 = 21;
    pub(super) const INT4: u32 = 23;
    pub(super) const JSON: u32 = 114;
    pub(super) const OID: u32 = 26;
    pub(super) const FLOAT4: u32 = 700;
    pub(super) const FLOAT8: u32 = 701;
    pub(super) const DATE: u32 = 1082;
    pub(super) const TIMESTAMP: u32 = 1114;
    pub(super) const TIMESTAMPTZ: u32 = 1184;
    pub(super) const NUMERIC: u32 = 1700;
    pub(super) const JSONB: u32 = 3802;
}
use oid::*;

const NUMERIC_POSITIVE: u16 = 0x0000;
const NUMERIC_NEGATIVE: u16 = 0x4000;
const NUMERIC_NAN: u16 = 0xC000;
const NUMERIC_POSITIVE_INFINITY: u16 = 0xD000;
const NUMERIC_NEGATIVE_INFINITY: u16 = 0xF000;

fn be_i16(raw: &[u8], at: usize) -> Result<i16> {
    let bytes = raw
        .get(at..at + 2)
        .with_context(|| format!("a value ended before its 16 bits at byte {at}"))?;
    Ok(i16::from_be_bytes([bytes[0], bytes[1]]))
}

fn be_i32(raw: &[u8], at: usize) -> Result<i32> {
    let bytes = raw
        .get(at..at + 4)
        .with_context(|| format!("a value ended before its 32 bits at byte {at}"))?;
    Ok(i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn be_i64(raw: &[u8], at: usize) -> Result<i64> {
    let bytes = raw
        .get(at..at + 8)
        .with_context(|| format!("a value ended before its 64 bits at byte {at}"))?;
    Ok(i64::from_be_bytes([
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
    ]))
}

/// Renders `numeric` exactly as Postgres writes it in text.
///
/// The wire form is base-10000: a count of digits, the power of 10000 the first
/// of them sits at, a sign, and how many decimal places the value was declared
/// to carry. That last one is why this cannot go through a float: `1.50` and
/// `1.5` are the same number and different values, and the column stores which
/// one it was.
pub(crate) fn numeric_to_string(raw: &[u8]) -> Result<String> {
    let digit_count = be_i16(raw, 0)?;
    let digit_count =
        usize::try_from(digit_count).with_context(|| format!("{digit_count} numeric digits"))?;
    let weight = i32::from(be_i16(raw, 2)?);
    let sign = be_i16(raw, 4)?.cast_unsigned();
    let scale = be_i16(raw, 6)?;
    let scale = usize::try_from(scale).with_context(|| format!("a numeric scale of {scale}"))?;

    match sign {
        NUMERIC_NAN => return Ok("NaN".to_string()),
        NUMERIC_POSITIVE_INFINITY => return Ok("Infinity".to_string()),
        NUMERIC_NEGATIVE_INFINITY => return Ok("-Infinity".to_string()),
        NUMERIC_POSITIVE | NUMERIC_NEGATIVE => {}
        other => bail!("`{other:#06x}` is not a numeric sign"),
    }

    let digits = (0..digit_count)
        .map(|index| be_i16(raw, 8 + index * 2))
        .collect::<Result<Vec<_>>>()?;
    let digit_at = |index: i32| -> i16 {
        usize::try_from(index)
            .ok()
            .and_then(|index| digits.get(index).copied())
            .unwrap_or(0)
    };

    let mut rendered = String::new();
    if sign == NUMERIC_NEGATIVE {
        rendered.push('-');
    }

    // A negative weight puts every digit after the point, so there is no
    // integer part to write but the leading zero is still part of the number.
    if weight < 0 {
        rendered.push('0');
    } else {
        for index in 0..=weight {
            if index == 0 {
                rendered.push_str(&digit_at(index).to_string());
            } else {
                rendered.push_str(&format!("{:04}", digit_at(index)));
            }
        }
    }

    if scale > 0 {
        rendered.push('.');
        // Four decimal places arrive per digit, so the last one is usually cut
        // part way through, and a value can end before its declared scale
        // does, which is what the zero padding is for.
        let mut fraction = String::new();
        let mut index = weight + 1;
        while fraction.len() < scale {
            fraction.push_str(&format!("{:04}", digit_at(index)));
            index += 1;
        }
        rendered.push_str(&fraction[..scale]);
    }

    Ok(rendered)
}

fn decode_array<'a>(raw: &'a [u8], element: &Type) -> Result<Cell<'a>> {
    match be_i32(raw, 0)? {
        0 => return Ok(Cell::Arr(Vec::new())),
        1 => {}
        dimensions => bail!("a {dimensions}-dimensional array has no column to be read into"),
    }
    let total = be_i32(raw, 12)?;
    let total = usize::try_from(total).with_context(|| format!("an array of {total} elements"))?;
    let mut at = 20;
    let mut flat = Vec::with_capacity(total);
    for _ in 0..total {
        let length = be_i32(raw, at)?;
        at += 4;
        let Ok(length) = usize::try_from(length) else {
            flat.push(Cell::Null);
            continue;
        };
        let bytes = raw
            .get(at..at + length)
            .context("an array element ran past the end of the value")?;
        flat.push(decode(element, bytes)?);
        at += length;
    }
    Ok(Cell::Arr(flat))
}

pub(crate) fn decode<'a>(ty: &Type, raw: &'a [u8]) -> Result<Cell<'a>> {
    if let Kind::Array(element) = ty.kind() {
        return decode_array(raw, element);
    }
    Ok(match ty.oid() {
        BOOL => Cell::Bool(raw.first().copied().unwrap_or(0) != 0),
        BYTEA => Cell::Bytes(Cow::Borrowed(raw)),
        INT2 => Cell::Num(f64::from(be_i16(raw, 0)?)),
        INT4 | OID => Cell::Num(f64::from(be_i32(raw, 0)?)),
        FLOAT4 => Cell::Num(f64::from(f32::from_bits(be_i32(raw, 0)?.cast_unsigned()))),
        FLOAT8 => Cell::Num(f64::from_bits(be_i64(raw, 0)?.cast_unsigned())),
        // Not a number: a 64-bit integer does not fit one.
        INT8 => Cell::Str(Cow::Owned(be_i64(raw, 0)?.to_string())),
        NUMERIC => Cell::Str(Cow::Owned(numeric_to_string(raw)?)),
        TIMESTAMP | TIMESTAMPTZ => {
            let micros = be_i64(raw, 0)?;
            // Floored, not truncated. Before 2000 the count is negative, and
            // truncating toward zero would land a sub-millisecond value a
            // millisecond later than its text form, which always rounds the
            // same way whichever side of the epoch it is on.
            Cell::Timestamp((micros.div_euclid(1000) + POSTGRES_EPOCH_DAYS * MILLIS_PER_DAY) as f64)
        }
        DATE => {
            let days = i64::from(be_i32(raw, 0)?);
            Cell::Timestamp(((days + POSTGRES_EPOCH_DAYS) * MILLIS_PER_DAY) as f64)
        }
        // The document's own text; parsing stays on the other side.
        JSON => Cell::Str(Cow::Borrowed(
            str::from_utf8(raw).context("a json column is not UTF-8")?,
        )),
        JSONB => {
            // One version byte, then the same text a `json` column holds.
            let (version, document) = raw.split_first().context("a jsonb column is empty")?;
            if *version != 1 {
                bail!("jsonb version {version} is not one this can read");
            }
            Cell::Str(Cow::Borrowed(
                str::from_utf8(document).context("a jsonb column is not UTF-8")?,
            ))
        }
        // Text, and every type an enum or a domain resolves to.
        _ => Cell::Str(Cow::Borrowed(
            str::from_utf8(raw).context("a text column is not UTF-8")?,
        )),
    })
}

impl<'a> FromSql<'a> for Cell<'a> {
    fn from_sql(
        ty: &Type,
        raw: &'a [u8],
    ) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(decode(ty, raw)?)
    }

    fn from_sql_null(_ty: &Type) -> Result<Self, Box<dyn std::error::Error + Sync + Send>> {
        Ok(Cell::Null)
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }
}

/// What a scalar of this type becomes. `int8` and `numeric` are text: a float
/// would lose digits the schemas on the other side keep.
fn read_kind(ty: &Type) -> ReadKind {
    match ty.oid() {
        BOOL => ReadKind::Bool,
        BYTEA => ReadKind::Bytes,
        DATE | TIMESTAMP | TIMESTAMPTZ => ReadKind::Timestamp,
        INT2 | INT4 | OID | FLOAT4 | FLOAT8 => ReadKind::Float,
        JSON | JSONB => ReadKind::Json,
        _ => ReadKind::Text,
    }
}

/// What JavaScript makes of a column: a list of its elements' reading where
/// the type is an array, the scalar's own reading otherwise.
#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "`Kind` is non-exhaustive, and every kind but an array is read as a scalar"
)]
fn column_read(column: &Column) -> ColumnRead {
    match column.ty.kind() {
        Kind::Array(element) => ColumnRead::list(&column.name, read_kind(element)),
        _ => ColumnRead::scalar(&column.name, read_kind(&column.ty)),
    }
}

/// Lays a result set out for JavaScript to read.
///
/// The columns come from the statement rather than from the rows, so an empty
/// result still describes them.
pub(crate) fn decode_rows<'a>(rows: &'a [Row], columns: &[Column]) -> Result<Decoded<'a>> {
    // One run of cells for the whole result rather than a `Vec` per row: the
    // cells borrow the bytes the rows already hold, so this is the only
    // allocation the decode makes, and `int8` and `numeric` the only values in
    // it that own anything.
    let width = columns.len();
    let mut decoded = Vec::with_capacity(rows.len() * width);
    for row in rows {
        for column in 0..width {
            decoded.push(
                row.try_get::<_, Cell>(column)
                    .with_context(|| format!("Failed reading column {column}"))?,
            );
        }
    }
    Ok(Decoded {
        cells: decoded,
        columns: columns.iter().map(column_read).collect(),
    })
}

pub(crate) fn into_result(rows: &[Row], columns: &[Column]) -> Result<ResultSet> {
    decode_rows(rows, columns)?.lay_out()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds the wire form of a numeric, so the renderer can be checked
    /// against values whose text Postgres is known to produce.
    fn numeric(weight: i16, sign: u16, scale: i16, digits: &[i16]) -> Vec<u8> {
        let mut raw = Vec::new();
        raw.extend_from_slice(&i16::try_from(digits.len()).unwrap().to_be_bytes());
        raw.extend_from_slice(&weight.to_be_bytes());
        raw.extend_from_slice(&sign.to_be_bytes());
        raw.extend_from_slice(&scale.to_be_bytes());
        for digit in digits {
            raw.extend_from_slice(&digit.to_be_bytes());
        }
        raw
    }

    #[test]
    fn a_numeric_renders_the_digits_postgres_stored() {
        let rendered = [
            numeric(0, NUMERIC_POSITIVE, 0, &[]),              // 0
            numeric(0, NUMERIC_POSITIVE, 0, &[100]),           // 100
            numeric(1, NUMERIC_POSITIVE, 0, &[1]),             // 10000
            numeric(0, NUMERIC_POSITIVE, 2, &[1, 2500]),       // 1.25
            numeric(-1, NUMERIC_POSITIVE, 1, &[5000]),         // 0.5
            numeric(-1, NUMERIC_POSITIVE, 4, &[1]),            // 0.0001
            numeric(1, NUMERIC_POSITIVE, 4, &[1, 2345, 6789]), // 12345.6789
            numeric(0, NUMERIC_NEGATIVE, 2, &[1, 2500]),       // -1.25
        ]
        .iter()
        .map(|raw| numeric_to_string(raw).unwrap())
        .collect::<Vec<_>>();

        assert_eq!(
            rendered,
            [
                "0",
                "100",
                "10000",
                "1.25",
                "0.5",
                "0.0001",
                "12345.6789",
                "-1.25"
            ]
        );
    }

    /// The scale is part of the value, not of how it is shown: a column
    /// declared to two places keeps both, and a float round trip would lose
    /// them.
    #[test]
    fn a_numeric_keeps_the_zeros_its_scale_declares() {
        assert_eq!(
            (
                numeric_to_string(&numeric(0, NUMERIC_POSITIVE, 2, &[])).unwrap(),
                numeric_to_string(&numeric(0, NUMERIC_POSITIVE, 2, &[1, 5000])).unwrap(),
                numeric_to_string(&numeric(0, NUMERIC_POSITIVE, 8, &[12, 1])).unwrap(),
            ),
            (
                "0.00".to_string(),
                "1.50".to_string(),
                "12.00010000".to_string(),
            )
        );
    }

    #[test]
    fn a_numeric_carries_the_values_that_are_not_numbers() {
        assert_eq!(
            (
                numeric_to_string(&numeric(0, NUMERIC_NAN, 0, &[])).unwrap(),
                numeric_to_string(&numeric(0, NUMERIC_POSITIVE_INFINITY, 0, &[])).unwrap(),
                numeric_to_string(&numeric(0, NUMERIC_NEGATIVE_INFINITY, 0, &[])).unwrap(),
            ),
            (
                "NaN".to_string(),
                "Infinity".to_string(),
                "-Infinity".to_string(),
            )
        );
    }

    /// Both are wide enough to lose digits as a double, so they stay text.
    #[test]
    fn the_wide_integer_types_stay_text() {
        assert_eq!(
            (
                decode(&Type::INT8, &9_007_199_254_740_993i64.to_be_bytes()).unwrap(),
                decode(&Type::INT4, &42i32.to_be_bytes()).unwrap(),
                decode(&Type::INT2, &(-7i16).to_be_bytes()).unwrap(),
            ),
            (
                Cell::Str("9007199254740993".into()),
                Cell::Num(42.0),
                Cell::Num(-7.0),
            )
        );
    }

    /// A time before 2000 counts down from it, and a fraction of a millisecond
    /// belongs to the millisecond below rather than the one nearer zero.
    #[test]
    fn a_fraction_of_a_millisecond_rounds_the_same_way_on_both_sides_of_the_epoch() {
        assert_eq!(
            (
                decode(&Type::TIMESTAMPTZ, &(-500i64).to_be_bytes()).unwrap(),
                decode(&Type::TIMESTAMPTZ, &500i64.to_be_bytes()).unwrap(),
                decode(&Type::TIMESTAMPTZ, &(-1500i64).to_be_bytes()).unwrap(),
            ),
            (
                Cell::Timestamp(946_684_800_000.0 - 1.0),
                Cell::Timestamp(946_684_800_000.0),
                Cell::Timestamp(946_684_800_000.0 - 2.0),
            )
        );
    }

    #[test]
    fn the_epoch_postgres_counts_from_is_not_the_one_javascript_does() {
        assert_eq!(
            (
                decode(&Type::TIMESTAMPTZ, &0i64.to_be_bytes()).unwrap(),
                decode(&Type::DATE, &0i32.to_be_bytes()).unwrap(),
            ),
            (
                // 2000-01-01T00:00:00Z
                Cell::Timestamp(946_684_800_000.0),
                Cell::Timestamp(946_684_800_000.0),
            )
        );
    }

    #[test]
    fn a_jsonb_document_skips_its_version_byte() {
        let mut raw = vec![1u8];
        raw.extend_from_slice(br#"{"a":[1,true,null],"b":"x"}"#);
        assert_eq!(
            decode(&Type::JSONB, &raw).unwrap(),
            Cell::Str(r#"{"a":[1,true,null],"b":"x"}"#.into())
        );
    }

    #[test]
    fn a_jsonb_version_this_cannot_read_is_refused() {
        assert_eq!(
            decode(&Type::JSONB, &[2u8, b'{', b'}'])
                .unwrap_err()
                .to_string(),
            "jsonb version 2 is not one this can read"
        );
    }

    fn array(element_oid: u32, elements: &[Option<&[u8]>]) -> Vec<u8> {
        let mut raw = Vec::new();
        raw.extend_from_slice(&1i32.to_be_bytes()); // one dimension
        raw.extend_from_slice(&0i32.to_be_bytes()); // no nulls flag
        raw.extend_from_slice(&element_oid.to_be_bytes());
        raw.extend_from_slice(&i32::try_from(elements.len()).unwrap().to_be_bytes());
        raw.extend_from_slice(&1i32.to_be_bytes()); // lower bound
        for element in elements {
            match element {
                None => raw.extend_from_slice(&(-1i32).to_be_bytes()),
                Some(bytes) => {
                    raw.extend_from_slice(&i32::try_from(bytes.len()).unwrap().to_be_bytes());
                    raw.extend_from_slice(bytes);
                }
            }
        }
        raw
    }

    #[test]
    fn an_array_decodes_its_elements_and_keeps_the_gaps() {
        let raw = array(
            23,
            &[Some(&1i32.to_be_bytes()), None, Some(&3i32.to_be_bytes())],
        );
        assert_eq!(
            decode(&Type::INT4_ARRAY, &raw).unwrap(),
            Cell::Arr(vec![Cell::Num(1.0), Cell::Null, Cell::Num(3.0)])
        );
    }

    #[test]
    fn an_empty_array_has_no_dimensions() {
        let mut raw = Vec::new();
        raw.extend_from_slice(&0i32.to_be_bytes());
        raw.extend_from_slice(&0i32.to_be_bytes());
        raw.extend_from_slice(&23u32.to_be_bytes());
        assert_eq!(decode(&Type::INT4_ARRAY, &raw).unwrap(), Cell::Arr(vec![]));
    }

    #[test]
    fn a_text_array_holds_its_strings() {
        let raw = array(25, &[Some(b"a"), Some(b""), Some("\u{e9}".as_bytes())]);
        assert_eq!(
            decode(&Type::TEXT_ARRAY, &raw).unwrap(),
            Cell::Arr(vec![
                Cell::Str("a".into()),
                Cell::Str("".into()),
                Cell::Str("\u{e9}".into()),
            ])
        );
    }

    #[test]
    fn bytes_come_back_whole() {
        assert_eq!(
            decode(&Type::BYTEA, &[0xde, 0xad, 0x00, 0xbe]).unwrap(),
            Cell::Bytes(vec![0xde, 0xad, 0x00, 0xbe].into())
        );
    }

    #[test]
    fn a_value_that_ends_early_is_an_error_not_a_panic() {
        assert!(decode(&Type::INT8, &[0, 1]).is_err());
        assert!(numeric_to_string(&[0, 1]).is_err());
    }
}

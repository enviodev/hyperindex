//! Turning staged rows into the parameters their insert binds: one array
//! literal per column, for an insert that unnests them.

use anyhow::{bail, Context, Result};
use bytes::BytesMut;
use serde_json::Value;
use std::fmt::Write;
use tokio_postgres::types::{to_sql_checked, Format, IsNull, ToSql, Type};

use super::param::Param;
use crate::storage::columnar::{Column, ColumnKind};
use crate::storage::schema::{iso_millis, Encoding};

/// How a staged column's cells become text, beyond what their slot says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Render {
    Plain,
    /// Milliseconds, which a timestamp column reads as an ISO instant.
    Date,
    /// A list's JSON, which becomes the row's own array literal; its elements
    /// are encoded as the list's element type says.
    List(Encoding),
}

impl Render {
    pub(crate) fn of(encoding: Encoding, element: Encoding) -> Self {
        match encoding {
            Encoding::Date => Render::Date,
            Encoding::List => Render::List(element),
            Encoding::Number
            | Encoding::Bool
            | Encoding::Text
            | Encoding::Digits
            | Encoding::Decimal
            | Encoding::Document
            | Encoding::Bytes => Render::Plain,
        }
    }
}

/// Where one bound column's values come from.
pub(crate) enum Source<'a> {
    Staged {
        column: &'a Column,
        render: Render,
    },
    /// The same value on every row.
    Repeated(&'a str),
}

/// Text as it reads inside a quoted array element, where only the quote and
/// the backslash mean anything. A NUL byte is left out: Postgres takes none in
/// a text-format value, and one arrives whenever a contract's bytes are read as
/// text.
fn push_escaped(into: &mut BytesMut, text: &[u8]) {
    let mut start = 0;
    for (index, &byte) in text.iter().enumerate() {
        if matches!(byte, b'"' | b'\\' | 0) {
            into.extend_from_slice(&text[start..index]);
            if byte != 0 {
                into.extend_from_slice(&[b'\\', byte]);
            }
            start = index + 1;
        }
    }
    into.extend_from_slice(&text[start..]);
}

fn push_hex(into: &mut BytesMut, bytes: impl IntoIterator<Item = u8>) {
    for byte in bytes {
        let _ = write!(into, "{byte:02x}");
    }
}

/// A list as Postgres spells an array, each element quoted: inside quotes only
/// the quote and the backslash mean anything, so nothing here has to know what
/// the element type treats as special. A sub-list is written unquoted, which is
/// how Postgres spells a further dimension.
fn list_literal(into: &mut BytesMut, list: &[Value], element: Encoding) -> Result<()> {
    into.extend_from_slice(b"{");
    for (index, item) in list.iter().enumerate() {
        if index > 0 {
            into.extend_from_slice(b",");
        }
        match item {
            Value::Null => into.extend_from_slice(b"NULL"),
            Value::Array(bytes)
                if element == Encoding::Bytes && bytes.iter().all(Value::is_number) =>
            {
                into.extend_from_slice(b"\"\\\\x");
                push_hex(
                    into,
                    bytes
                        .iter()
                        .map(|byte| {
                            byte.as_u64()
                                .and_then(|byte| u8::try_from(byte).ok())
                                .with_context(|| format!("`{byte}` is not a byte"))
                        })
                        .collect::<Result<Vec<u8>>>()?,
                );
                into.extend_from_slice(b"\"");
            }
            Value::Array(items) => list_literal(into, items, element)?,
            Value::Bool(flag) => into.extend_from_slice(if *flag { b"\"t\"" } else { b"\"f\"" }),
            Value::Number(number) if element == Encoding::Date => {
                let ms = number
                    .as_i64()
                    .with_context(|| format!("`{number}` is not a timestamp"))?;
                let _ = write!(into, "\"{}\"", iso_millis(ms));
            }
            Value::Number(number) => {
                let _ = write!(into, "\"{number}\"");
            }
            Value::String(text) => {
                into.extend_from_slice(b"\"");
                push_escaped(into, text.as_bytes());
                into.extend_from_slice(b"\"");
            }
            Value::Object(_) => bail!("a list element can't be an object"),
        }
    }
    into.extend_from_slice(b"}");
    Ok(())
}

/// Writes one cell into the literal being built, escaped as an element of it.
///
/// The element is already inside its quotes, where only the quote and the
/// backslash still mean anything. A number goes through Rust's `Display`,
/// which never switches to exponent notation: Postgres refuses that for an
/// integer column.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a JavaScript Date holds whole milliseconds within ±8.64e15, and staging refuses an \
              Invalid Date's NaN before the write"
)]
fn write_cell(into: &mut BytesMut, column: &Column, render: Render, row: usize) -> Result<()> {
    match (render, column.kind()) {
        (Render::Date, ColumnKind::F64) => {
            into.extend_from_slice(iso_millis(column.f64_at(row) as i64).as_bytes())
        }
        (Render::List(element), ColumnKind::Text) => {
            let list: Vec<Value> = serde_json::from_slice(column.bytes_at(row))
                .context("a list's value is not a JSON array")?;
            let mut literal = BytesMut::new();
            list_literal(&mut literal, &list, element)?;
            push_escaped(into, &literal);
        }
        (_, ColumnKind::F64) => {
            let _ = write!(into, "{}", column.f64_at(row));
        }
        (_, ColumnKind::U64) => {
            let _ = write!(into, "{}", column.u64_at(row));
        }
        (_, ColumnKind::I64) => {
            let _ = write!(into, "{}", column.i64_at(row));
        }
        (_, ColumnKind::Text) => push_escaped(into, column.str_at(row)?.as_bytes()),
        // `\x` then the bytes in hex, with the backslash escaped because the
        // element is inside quotes.
        (_, ColumnKind::Bytes) => {
            into.extend_from_slice(b"\\\\x");
            push_hex(into, column.bytes_at(row).iter().copied());
        }
        (_, ColumnKind::List) => bail!("a list column has no single value to render"),
    }
    Ok(())
}

/// One column's values over `rows`, as the array literal an insert unnests.
///
/// Rendered as the statement is bound, straight into the message that carries
/// it: a column is never held as a literal of its own beside that message.
pub(crate) struct UnnestArray<'a> {
    pub source: &'a Source<'a>,
    pub rows: &'a [usize],
}

impl UnnestArray<'_> {
    fn render(&self, into: &mut BytesMut) -> Result<()> {
        into.extend_from_slice(b"{");
        for (index, &row) in self.rows.iter().enumerate() {
            if index > 0 {
                into.extend_from_slice(b",");
            }
            match self.source {
                Source::Repeated(value) => {
                    into.extend_from_slice(b"\"");
                    push_escaped(into, value.as_bytes());
                    into.extend_from_slice(b"\"");
                }
                // Quoted, it would be the four-character string instead
                // of the absence of a value.
                Source::Staged { column, .. } if column.is_null(row) => {
                    into.extend_from_slice(b"NULL")
                }
                Source::Staged { column, render } => {
                    into.extend_from_slice(b"\"");
                    write_cell(into, column, *render, row)?;
                    into.extend_from_slice(b"\"");
                }
            }
        }
        into.extend_from_slice(b"}");
        Ok(())
    }
}

impl std::fmt::Debug for UnnestArray<'_> {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "an array of {} rows", self.rows.len())
    }
}

/// Text format, typed by the statement's own cast, as [`Param`] is.
impl ToSql for UnnestArray<'_> {
    fn to_sql(
        &self,
        _ty: &Type,
        out: &mut BytesMut,
    ) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        self.render(out)?;
        Ok(IsNull::No)
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }

    fn encode_format(&self, _ty: &Type) -> Format {
        Format::Text
    }

    to_sql_checked!();
}

/// What one row adds to its statement's message, never less than it renders
/// to: each cell, its quotes and the comma after it.
fn row_bytes(sources: &[Source], row: usize) -> usize {
    sources
        .iter()
        .map(|source| {
            3 + match source {
                Source::Repeated(value) => escaped_bytes(value.as_bytes()),
                Source::Staged { column, .. } if column.is_null(row) => "NULL".len(),
                Source::Staged { column, render } => cell_bytes(column, *render, row),
            }
        })
        .sum()
}

/// Text once `push_escaped` has put a backslash before each quote and
/// backslash.
fn escaped_bytes(text: &[u8]) -> usize {
    // This runs over every text byte a write carries. Counted in `u8` over
    // chunks of 255, which the compiler vectorizes (a `usize` count runs about
    // four times slower); a byte matches at most one of the two, so a chunk's
    // count fits.
    text.len()
        + text
            .chunks(usize::from(u8::MAX))
            .map(|chunk| {
                usize::from(chunk.iter().fold(0u8, |count, &byte| {
                    count + u8::from(byte == b'"') + u8::from(byte == b'\\')
                }))
            })
            .sum::<usize>()
}

/// The most an ISO instant renders to: a signed 19-digit year and the rest.
const MAX_DATE_BYTES: usize = 40;

/// What `write_cell` writes for one cell, or more.
fn cell_bytes(column: &Column, render: Render, row: usize) -> usize {
    match (render, column.kind()) {
        (Render::Date, ColumnKind::F64) => MAX_DATE_BYTES,
        // A list's elements are quoted and escaped twice, so its JSON says
        // little about its size: a date list renders at several times it.
        // Measured by rendering, which only lists pay.
        (Render::List(_), ColumnKind::Text) => {
            let mut rendered = BytesMut::new();
            match write_cell(&mut rendered, column, render, row) {
                Ok(()) => rendered.len(),
                // Refused again when the statement is bound, with the reason.
                Err(_) => 0,
            }
        }
        (_, ColumnKind::F64) => float_bytes(column.f64_at(row)),
        // `u64::MAX` and `i64::MIN` both take 20.
        (_, ColumnKind::U64 | ColumnKind::I64) => 20,
        (_, ColumnKind::Text) => escaped_bytes(column.bytes_at(row)),
        // `\\x` then two hex digits a byte.
        (_, ColumnKind::Bytes) => 3 + 2 * column.bytes_at(row).len(),
        (_, ColumnKind::List) => 0,
    }
}

/// What `Display` writes for a float. It never uses an exponent, so a very
/// large or very small one takes hundreds of digits; between those, 17
/// significant digits, a sign, a point and a few leading zeros fit in 26.
fn float_bytes(value: f64) -> usize {
    if value == 0.0 || (1e-6..1e16).contains(&value.abs()) {
        return 26;
    }
    struct Counter(usize);
    impl Write for Counter {
        fn write_str(&mut self, text: &str) -> std::fmt::Result {
            self.0 += text.len();
            Ok(())
        }
    }
    let mut counter = Counter(0);
    let _ = write!(counter, "{value}");
    counter.0
}

/// `rows` in runs whose statements carry about `budget` bytes each, in order.
/// Each run holds at least one row, however large.
///
/// The statement is encoded whole before it is sent, and each copy of it the
/// client keeps (the bind message, the connection's write buffer) is as large
/// as the largest statement it has sent: splitting is what bounds them.
pub(crate) fn runs<'r>(sources: &[Source], rows: &'r [usize], budget: usize) -> Vec<&'r [usize]> {
    let mut runs = Vec::new();
    let (mut start, mut bytes) = (0, 0);
    for (index, &row) in rows.iter().enumerate() {
        let size = row_bytes(sources, row);
        if index > start && bytes + size > budget {
            runs.push(&rows[start..index]);
            (start, bytes) = (index, 0);
        }
        bytes += size;
    }
    if start < rows.len() {
        runs.push(&rows[start..]);
    }
    runs
}

/// The parameters for an insert that unnests one array per column, taking the
/// `rows` of the staged columns in that order, as text.
pub(crate) fn unnest_params(sources: &[Source], rows: &[usize]) -> Result<Vec<Param>> {
    sources
        .iter()
        .map(|source| {
            let mut literal = BytesMut::new();
            UnnestArray { source, rows }.render(&mut literal)?;
            Ok(Param::Text(String::from_utf8(Vec::from(literal))?))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::columnar::{Arena, ColumnSpec};

    fn arena_of(kind: ColumnKind, fill: impl Fn(&mut Arena), rows: usize) -> Arena {
        let mut arena = Arena::new_filled(rows, &[ColumnSpec::Scalar(kind)]);
        fill(&mut arena);
        arena.seal(&["c".to_string()]).unwrap();
        arena
    }

    fn text_column(values: &[Option<&str>]) -> Arena {
        arena_of(
            ColumnKind::Text,
            |arena| {
                for (row, value) in values.iter().enumerate() {
                    match value {
                        None => arena.mark_null(0, row),
                        Some(value) => arena.set_bytes(0, row, value.as_bytes()),
                    }
                }
            },
            values.len(),
        )
    }

    fn params(arena: &Arena, render: Render) -> Vec<Param> {
        let rows = (0..arena.rows()).collect::<Vec<_>>();
        unnest_params(
            &[Source::Staged {
                column: &arena.columns()[0],
                render,
            }],
            &rows,
        )
        .unwrap()
    }

    fn text(literal: &str) -> Vec<Param> {
        vec![Param::Text(literal.to_string())]
    }

    #[test]
    fn a_column_becomes_one_array_literal() {
        assert_eq!(
            params(&text_column(&[Some("a"), None, Some("b")]), Render::Plain),
            text("{\"a\",NULL,\"b\"}")
        );
    }

    #[test]
    fn only_the_rows_asked_for_are_bound_in_their_order_beside_a_repeated_value() {
        let arena = text_column(&[Some("a"), Some("b"), Some("c")]);
        assert_eq!(
            unnest_params(
                &[
                    Source::Staged {
                        column: &arena.columns()[0],
                        render: Render::Plain,
                    },
                    Source::Repeated("SET"),
                ],
                &[2, 0],
            )
            .unwrap(),
            vec![
                Param::Text("{\"c\",\"a\"}".to_string()),
                Param::Text("{\"SET\",\"SET\"}".to_string()),
            ]
        );
    }

    /// What a run is split by never comes out smaller than what the row
    /// renders to, so a run holds no more than the budget unless one row alone
    /// is larger: escaping doubles quotes and backslashes, a list's are escaped
    /// twice, and a float can render to hundreds of digits.
    #[test]
    fn a_rows_estimate_covers_what_it_renders_to() {
        let text = text_column(&[
            Some(r#""""""""""#),
            Some(r#"\\\\\\\\"#),
            Some(r#"{"k":"a \"b\" \\c","n":[1,2]}"#),
        ]);
        let lists = text_column(&[
            Some("[1,2,3,4,5,6,7,8,9]"),
            Some(r#"["\"","\\","a\"b"]"#),
            Some("[[1],[2,3]]"),
        ]);
        let dates = text_column(&[Some("[1700000000123,0,-1]")]);
        let bytes = text_column(&[Some("[[0,1],[255]]")]);
        let floats = arena_of(
            ColumnKind::F64,
            |arena| {
                for (row, value) in [1e300, -1e-300, 0.1, -123456.789, f64::MAX]
                    .iter()
                    .enumerate()
                {
                    arena.set_f64(0, row, *value);
                }
            },
            5,
        );
        let cases: Vec<(&str, Source, usize)> = vec![
            (
                "text",
                Source::Staged {
                    column: &text.columns()[0],
                    render: Render::Plain,
                },
                3,
            ),
            (
                "list",
                Source::Staged {
                    column: &lists.columns()[0],
                    render: Render::List(Encoding::Number),
                },
                3,
            ),
            (
                "strings",
                Source::Staged {
                    column: &lists.columns()[0],
                    render: Render::List(Encoding::Text),
                },
                3,
            ),
            (
                "dates",
                Source::Staged {
                    column: &dates.columns()[0],
                    render: Render::List(Encoding::Date),
                },
                1,
            ),
            (
                "bytes",
                Source::Staged {
                    column: &bytes.columns()[0],
                    render: Render::List(Encoding::Bytes),
                },
                1,
            ),
            (
                "floats",
                Source::Staged {
                    column: &floats.columns()[0],
                    render: Render::Plain,
                },
                5,
            ),
            ("repeated", Source::Repeated(r#"a"b\c"#), 1),
        ];
        let under = cases
            .iter()
            .flat_map(|(name, source, rows)| {
                (0..*rows).filter_map(move |row| {
                    let mut rendered = BytesMut::new();
                    UnnestArray {
                        source,
                        rows: &[row],
                    }
                    .render(&mut rendered)
                    .unwrap();
                    // The array's own braces are the statement's, not the row's.
                    let rendered = rendered.len() - 2;
                    let estimated = row_bytes(std::slice::from_ref(source), row);
                    (rendered > estimated)
                        .then(|| format!("{name} row {row}: {rendered} > {estimated}"))
                })
            })
            .collect::<Vec<_>>();
        assert_eq!(under, Vec::<String>::new());
    }

    /// A row past the budget still goes, alone, rather than being dropped or
    /// holding up the rows after it.
    #[test]
    fn rows_split_into_runs_of_about_the_budget_and_none_is_empty() {
        let (short, long) = ("x".repeat(10), "y".repeat(100));
        let arena = text_column(&[Some(&long), Some(&short), Some("z"), Some("w")]);
        let sources = [Source::Staged {
            column: &arena.columns()[0],
            render: Render::Plain,
        }];
        let rows = [0, 1, 2, 3];
        assert_eq!(
            runs(&sources, &rows, 20),
            vec![&rows[0..1], &rows[1..3], &rows[3..4]]
        );
    }

    #[test]
    fn bytes_render_as_a_hex_literal() {
        let arena = arena_of(
            ColumnKind::Bytes,
            |arena| {
                arena.set_bytes(0, 0, &[0xde, 0xad]);
                arena.mark_null(0, 1);
            },
            2,
        );
        assert_eq!(params(&arena, Render::Plain), text("{\"\\\\xdead\",NULL}"));
    }

    /// A whole number is written without a point: the column it goes into is an
    /// integer one, and `1.0` is not something it takes.
    #[test]
    fn a_whole_number_keeps_no_decimal_point() {
        let arena = arena_of(
            ColumnKind::F64,
            |arena| {
                for (row, value) in [1.0, -7.0, 1.5, 9007199254740991.0].iter().enumerate() {
                    arena.set_f64(0, row, *value);
                }
            },
            4,
        );
        assert_eq!(
            params(&arena, Render::Plain),
            text("{\"1\",\"-7\",\"1.5\",\"9007199254740991\"}")
        );
    }

    #[test]
    fn a_date_is_written_as_the_instant_its_milliseconds_name() {
        let arena = arena_of(
            ColumnKind::F64,
            |arena| arena.set_f64(0, 0, 1_700_000_000_123.0),
            1,
        );
        assert_eq!(
            params(&arena, Render::Date),
            text("{\"2023-11-14T22:13:20.123Z\"}")
        );
    }

    /// Unquoted, each of these would end the element early or be read as
    /// something other than itself.
    #[test]
    fn an_element_survives_the_characters_an_array_reads() {
        let arena = text_column(&[
            Some("a,b"),
            Some("{nested}"),
            Some("has \"quotes\""),
            Some("back\\slash"),
            Some(""),
            Some("NULL"),
        ]);
        assert_eq!(
            params(&arena, Render::Plain),
            text("{\"a,b\",\"{nested}\",\"has \\\"quotes\\\"\",\"back\\\\slash\",\"\",\"NULL\"}")
        );
    }

    #[test]
    fn the_word_null_is_not_the_absence_of_a_value() {
        assert_eq!(
            (
                params(&text_column(&[Some("NULL")]), Render::Plain),
                params(&text_column(&[None]), Render::Plain),
                params(&text_column(&[]), Render::Plain),
            ),
            (text("{\"NULL\"}"), text("{NULL}"), text("{}"))
        );
    }

    /// The row's array literal is itself an element of the column's, so its
    /// own quoting is escaped once more.
    #[test]
    fn a_list_becomes_its_rows_own_array_literal() {
        let lists = [
            r#"["a\"b",null,"c"]"#,
            "[[1,2],[3]]",
            "[[222,173],[]]",
            "[true,false]",
            "[1700000000123]",
        ];
        let rendered = [
            Encoding::Text,
            Encoding::Number,
            Encoding::Bytes,
            Encoding::Bool,
            Encoding::Date,
        ]
        .iter()
        .zip(lists)
        .map(|(element, list)| params(&text_column(&[Some(list)]), Render::List(*element)))
        .collect::<Vec<_>>();
        assert_eq!(
            rendered,
            vec![
                text(r#"{"{\"a\\\"b\",NULL,\"c\"}"}"#),
                text(r#"{"{{\"1\",\"2\"},{\"3\"}}"}"#),
                text(r#"{"{\"\\\\xdead\",\"\\\\x\"}"}"#),
                text(r#"{"{\"t\",\"f\"}"}"#),
                text(r#"{"{\"2023-11-14T22:13:20.123Z\"}"}"#),
            ]
        );
    }
}

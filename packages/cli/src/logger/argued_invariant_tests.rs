//! Executable checks of the batch layout and the pipe writes the logger
//! relies on without a type to enforce them. Ids (`A2`, `A3`) name the
//! invariants in the audit report.

use proptest::prelude::*;

use super::{ABSENT, Batch, Level, line_chunks};

/// A line as decoded: level value, millis, message and its fields in order.
type Decoded = (u32, i64, String, Vec<(String, String)>);

/// A line as expected: level value, message and its fields in order.
type Expected = (u32, String, Vec<(String, String)>);

fn decoded(batch: &Batch) -> Vec<Decoded> {
    let mut lines = Vec::new();
    batch.with_records(|record| {
        lines.push((
            record.level.value(),
            record.millis,
            record.msg.to_string(),
            record
                .fields
                .iter()
                .map(|(key, value)| ((*key).to_string(), value.get().to_string()))
                .collect(),
        ));
    });
    lines
}

/// A JSON object whose keys are unique to `layer`, so merging the layers is
/// concatenating them.
fn object(layer: usize, values: &[String]) -> (String, Vec<(String, String)>) {
    let fields: Vec<(String, String)> = values
        .iter()
        .enumerate()
        .map(|(index, value)| {
            (
                format!("k{layer}_{index}"),
                serde_json::Value::String(value.clone()).to_string(),
            )
        })
        .collect();
    let text = format!(
        "{{{}}}",
        fields
            .iter()
            .map(|(key, value)| format!("\"{key}\":{value}"))
            .collect::<Vec<_>>()
            .join(",")
    );
    (text, fields)
}

type Line = (usize, String, Vec<Vec<String>>, Option<Vec<String>>);

fn line() -> impl Strategy<Value = Line> {
    let values = prop::collection::vec("\\PC{0,6}", 0..3);
    (
        0..Level::ALL.len() - 1,
        "\\PC{0,12}",
        prop::collection::vec(values.clone(), 0..4),
        prop::option::of(values),
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// A2: every line `push` writes reads back from `with_records` as its
    /// level, message and fields (bound layers then params, in order), its
    /// time within the push, and nothing more.
    #[test]
    fn batch_lines_round_trip(lines in prop::collection::vec(line(), 0..5)) {
        let mut batch = Batch::default();
        let mut expected = Vec::new();
        #[expect(clippy::disallowed_methods, reason = "brackets the wall-clock stamp `push` writes")]
        let now = || {
            i64::try_from(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_millis(),
            )
            .unwrap()
        };
        let before = now();
        for (level, msg, bindings, params) in &lines {
            let level = Level::ALL[*level];
            let mut fields = Vec::new();
            let mut texts = Vec::new();
            for (layer, values) in bindings.iter().enumerate() {
                let (text, layer_fields) = object(layer, values);
                texts.push(text);
                fields.extend(layer_fields);
            }
            let params = params.as_ref().map(|values| {
                let (text, layer_fields) = object(99, values);
                fields.extend(layer_fields);
                text
            });
            batch.push(level, msg, &texts, params.as_deref());
            expected.push((level.value(), msg.clone(), fields));
        }
        let after = now();
        let observed = decoded(&batch);
        prop_assert!(observed.iter().all(|(_, millis, _, _)| (before..=after).contains(millis)));
        let observed: Vec<Expected> = observed
            .into_iter()
            .map(|(level, _, msg, fields)| (level, msg, fields))
            .collect();
        prop_assert_eq!(observed, expected);
    }
}

/// A2: a line bound to more than 255 field objects keeps the innermost 255,
/// which the count byte can hold, and the batch stays readable after it.
/// Exhaustive over 250..=260 bindings.
#[test]
fn bindings_past_the_count_byte_keep_the_innermost_255() {
    for count in 250..=260usize {
        let texts: Vec<String> = (0..count)
            .map(|index| format!("{{\"k{index}\":{index}}}"))
            .collect();
        let mut batch = Batch::default();
        batch.push(Level::INFO, "bound", &texts, None);
        batch.push(Level::INFO, "after", &[], None);
        let observed: Vec<(String, Vec<String>)> = decoded(&batch)
            .into_iter()
            .map(|(_, _, msg, fields)| (msg, fields.into_iter().map(|(key, _)| key).collect()))
            .collect();
        let kept = count.min(255);
        assert_eq!(
            observed,
            vec![
                (
                    "bound".to_string(),
                    (count - kept..count)
                        .map(|index| format!("k{index}"))
                        .collect()
                ),
                ("after".to_string(), vec![]),
            ],
            "{count} bindings"
        );
    }
}

/// `push_text`'s length: `u32::try_from(len).unwrap_or(ABSENT - 1)`, the
/// expression copied, since `push_text` is local to `push` and the lengths
/// that matter need a 4 GiB string.
fn pushed_length(len: usize) -> u32 {
    u32::try_from(len).unwrap_or(ABSENT - 1)
}

/// A2: a written length is never `ABSENT`, which in the params' place reads as
/// "no params". The cap only covers lengths past `u32::MAX`; a text of exactly
/// `u32::MAX` bytes converts to `ABSENT` itself.
#[test]
#[ignore = "counterexample: params of exactly u32::MAX bytes are written with the length ABSENT, read back as no params"]
fn a_written_length_is_never_absent() {
    let boundary = [
        0,
        1,
        ABSENT as usize - 1,
        ABSENT as usize,
        ABSENT as usize + 1,
        usize::MAX,
    ];
    let absent: Vec<usize> = boundary
        .into_iter()
        .filter(|len| pushed_length(*len) == ABSENT)
        .collect();
    assert_eq!(absent, Vec::<usize>::new());
}

/// Bytes over a two-letter alphabet with newlines, so lines are short and
/// chunk boundaries land everywhere.
fn text() -> impl Strategy<Value = Vec<u8>> {
    prop::collection::vec(prop_oneof![Just(b'a'), Just(b'\n')], 0..64)
}

/// Checks A3 for one input: the pieces are the input in order, each piece is
/// at most `max` bytes and ends a line (or ends the input), and a piece over
/// `max` is exactly one line that doesn't fit.
fn check_chunks(bytes: &[u8], max: usize) -> Result<(), TestCaseError> {
    let pieces: Vec<&[u8]> = line_chunks(bytes, max).collect();
    prop_assert_eq!(pieces.concat(), bytes.to_vec());
    for (index, piece) in pieces.iter().enumerate() {
        let last = index + 1 == pieces.len();
        prop_assert!(!piece.is_empty());
        prop_assert!(piece.ends_with(b"\n") || last, "{piece:?} ends mid-line");
        if piece.len() > max {
            let newlines = piece.split(|byte| *byte == b'\n').count() - 1;
            prop_assert!(
                newlines == usize::from(piece.ends_with(b"\n")),
                "{piece:?} is over {max} bytes but holds more than one line"
            );
        }
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5000))]

    /// A3 over small maxima, where every boundary case is reachable.
    #[test]
    fn pipe_pieces_end_at_lines_and_fit(bytes in text(), max in 1usize..12) {
        check_chunks(&bytes, max)?;
    }

    /// A3 at the real `PIPE_BUF`, with lines of up to twice its size.
    #[test]
    fn pipe_pieces_fit_pipe_buf(lines in prop::collection::vec(0..2 * libc::PIPE_BUF, 0..8)) {
        let bytes: Vec<u8> = lines
            .iter()
            .flat_map(|len| std::iter::repeat_n(b'x', *len).chain(*b"\n"))
            .collect();
        check_chunks(&bytes, libc::PIPE_BUF)?;
    }
}

//! Final-wave invariants of the terminal display's session, wordmark and
//! server question: the rows printed text takes, the bytes a frame line is
//! encoded to, the in-place patch's cursor walk, the reported size, the
//! wordmark's gradient, and the question's wire names.

use proptest::prelude::*;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

use super::super::logo;
use super::super::messages::Question;
use super::super::render::{ColorLevel, Palette};
use super::{Session, Size, encode, rows};

/// The columns a terminal advances for `c`, for the characters generated
/// here.
fn columns(text: &str) -> usize {
    text.chars()
        .map(|c| match c {
            '字' | '🚀' => 2,
            _ => 1,
        })
        .sum()
}

fn plain_line() -> impl Strategy<Value = String> {
    "[a-z é字🚀]{0,30}"
}

fn escape() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "\x1b[0m",
        "\x1b[1;38;2;255;130;103m",
        "\x1b[2K",
        "\x1b]8;;https://envio.dev\x07",
        "\x1b]8;;\x1b\\",
    ])
}

proptest! {
    /// SE1: printed text takes, at any width, one row per line plus one per
    /// full width it runs past, whatever CSI and OSC sequences it carries.
    #[test]
    fn printed_rows_count_columns_and_skip_escapes(
        lines in prop::collection::vec((plain_line(), escape(), 0usize..30), 1..4),
        width in 1u16..40,
    ) {
        let plain: Vec<&str> = lines.iter().map(|(line, _, _)| line.as_str()).collect();
        let styled: Vec<String> = lines
            .iter()
            .map(|(line, escape, at)| {
                let at = line.char_indices().map(|(i, _)| i).nth(*at).unwrap_or(line.len());
                format!("{}{escape}{}", &line[..at], &line[at..])
            })
            .collect();
        let expected: usize = plain
            .iter()
            .map(|line| columns(line).div_ceil(usize::from(width)).max(1))
            .sum();
        prop_assert_eq!(
            (rows(&plain.join("\n"), width), rows(&styled.join("\n"), width)),
            (expected, expected)
        );
    }
}

/// SE1 (counterexample): a tab advances the cursor to the next multiple of
/// eight columns, but counts for none.
#[test]
#[ignore = "counterexample: ten tabs take two rows at width 60 but count as one"]
fn printed_rows_count_tabs() {
    assert_eq!(rows(&"\t".repeat(10), 60), 2);
}

fn styled_line() -> impl Strategy<Value = Line<'static>> {
    let color = prop::sample::select(vec![
        None,
        Some(Color::Red),
        Some(Color::DarkGray),
        Some(Color::Indexed(208)),
        Some(Color::Rgb(255, 161, 82)),
    ]);
    let modifier = prop::sample::select(vec![
        Modifier::empty(),
        Modifier::BOLD,
        Modifier::DIM | Modifier::ITALIC,
        Modifier::REVERSED,
    ]);
    prop::collection::vec((plain_line(), color.clone(), color, modifier), 0..4).prop_map(|spans| {
        Line::from(
            spans
                .into_iter()
                .map(|(text, fg, bg, modifier)| {
                    let mut style = Style::new().add_modifier(modifier);
                    style.fg = fg;
                    style.bg = bg;
                    Span::styled(text, style)
                })
                .collect::<Vec<_>>(),
        )
    })
}

/// `text` without its SGR sequences, and whether every one is well formed.
fn strip_sgr(text: &str) -> (String, bool) {
    let mut plain = String::new();
    let mut well_formed = true;
    let mut rest = text;
    while let Some(at) = rest.find('\x1b') {
        plain.push_str(&rest[..at]);
        let sequence = &rest[at..];
        match sequence.find('m') {
            Some(end)
                if sequence.starts_with("\x1b[")
                    && sequence[2..end]
                        .split(';')
                        .all(|code| code.parse::<u8>().is_ok()) =>
            {
                rest = &sequence[end + 1..];
            }
            _ => {
                well_formed = false;
                rest = &sequence[1..];
            }
        }
    }
    plain.push_str(rest);
    (plain, well_formed)
}

proptest! {
    /// SE2: a frame line encodes to its spans' text with only well-formed
    /// SGR sequences between them, leaves the default style in effect, and takes the
    /// rows its width does.
    #[test]
    fn encoded_line_is_its_text_in_its_rows(line in styled_line(), width in 1u16..40) {
        let mut buf = Vec::new();
        encode(&mut buf, &line);
        let encoded = String::from_utf8(buf).unwrap();
        let text: String = line.spans.iter().map(|span| span.content.as_ref()).collect();
        // The last SGR sequence, if any, puts back the default style.
        let ends_on_default = encoded
            .rfind("\x1b[")
            .is_none_or(|at| encoded[at..].starts_with("\x1b[0m"));
        prop_assert_eq!(
            (
                strip_sgr(&encoded),
                ends_on_default,
                rows(&encoded, width),
            ),
            (
                (text.clone(), true),
                true,
                columns(&text).div_ceil(usize::from(width)).max(1),
            )
        );
    }
}

/// Replays a patch: the rows it rewrote, with what it wrote, and the row
/// the cursor ends on, counting rows from the frame's top with the cursor
/// starting right below it.
fn replay(patch: &str, below: usize) -> (Vec<(usize, String)>, usize) {
    let mut row = below;
    let mut written = Vec::new();
    let mut rest = patch;
    while !rest.is_empty() {
        if let Some(after) = rest.strip_prefix("\r\x1b[K") {
            let end = after.find(['\r', '\x1b']).unwrap_or(after.len());
            written.push((row, after[..end].to_string()));
            rest = &after[end..];
        } else if let Some(after) = rest.strip_prefix("\x1b[") {
            let end = after.find(['A', 'B']).expect("a cursor move");
            let count: usize = after[..end].parse().unwrap();
            if after.as_bytes()[end] == b'A' {
                row -= count;
            } else {
                row += count;
            }
            rest = &after[end + 1..];
        } else if let Some(after) = rest.strip_prefix('\r') {
            rest = after;
        } else {
            panic!("unexpected bytes in the patch: {rest:?}");
        }
    }
    (written, row)
}

proptest! {
    /// SE3: patching a frame rewrites exactly the rows that changed, each
    /// with its new text, and leaves the cursor below the frame, where a full
    /// redraw leaves it.
    #[test]
    fn patch_rewrites_exactly_the_changed_rows(
        rows_ in prop::collection::vec(("[ab]{0,3}", "[ab]{0,3}"), 1..8),
    ) {
        let drawn: Vec<Line<'static>> =
            rows_.iter().map(|(old, _)| Line::raw(old.clone())).collect();
        let lines: Vec<Line<'static>> =
            rows_.iter().map(|(_, new)| Line::raw(new.clone())).collect();
        let mut session = Session::new(Vec::new(), Palette { level: ColorLevel::TrueColor });
        session.drawn = drawn;
        let mut buf = Vec::new();
        session.patch(&mut buf, &lines);
        let expected: Vec<(usize, String)> = rows_
            .iter()
            .enumerate()
            .filter(|(_, (old, new))| old != new)
            .map(|(i, (_, new))| (i, new.clone()))
            .collect();
        prop_assert_eq!(
            replay(&String::from_utf8(buf).unwrap(), rows_.len()),
            (expected, rows_.len())
        );
    }
}

/// SE4: a reported size is never zero wide, a zero height reads as unknown,
/// and the rows above the cursor are known exactly when the height is.
#[test]
fn reported_size_is_never_zero() {
    let samples = [0u16, 1, 2, 80, u16::MAX - 1, u16::MAX];
    let mut failures = Vec::new();
    for columns in samples {
        for rows_ in samples {
            let size = Size::reported(columns, rows_);
            let expected_height = if rows_ == 0 { u16::MAX } else { rows_ };
            let ok = size.width >= 1
                && (columns == 0 || size.width == columns)
                && size.height == expected_height
                && size.rows_above_cursor()
                    == (expected_height != u16::MAX).then(|| usize::from(expected_height) - 1);
            if !ok {
                failures.push((columns, rows_, size));
            }
        }
    }
    assert_eq!(failures, Vec::new());
}

/// SE5: the wordmark's gradient starts on its first stop and ends on its
/// last, clamps what lies outside, and every channel stays between the two
/// stops around the position, over a thousand positions.
#[test]
fn gradient_stays_between_its_stops() {
    let stops = [logo::gradient(0.), logo::gradient(0.5), logo::gradient(1.)];
    let channels = |(r, g, b): (u8, u8, u8)| [r, g, b];
    let mut failures = Vec::new();
    for step in 0..=1000u32 {
        let position = f64::from(step) / 1000.;
        let (from, to) = if position <= 0.5 {
            (stops[0], stops[1])
        } else {
            (stops[1], stops[2])
        };
        let color = channels(logo::gradient(position));
        let between = (0..3).all(|i| {
            let (a, b) = (channels(from)[i], channels(to)[i]);
            (a.min(b)..=a.max(b)).contains(&color[i])
        });
        if !between {
            failures.push(step);
        }
    }
    assert_eq!(
        (
            failures,
            logo::gradient(-3.) == stops[0],
            logo::gradient(7.) == stops[2],
            logo::gradient(f64::INFINITY) == stops[2],
            logo::lines(0, |(r, g, b)| Color::Rgb(r, g, b))
                .iter()
                .map(Line::width)
                .all(|width| width == logo::width()),
        ),
        (Vec::new(), true, true, true, true)
    );
}

/// SE6: the question names its fields in camelCase, as the server reads
/// them, and leaves the token out when there is none.
#[test]
fn question_wire_names() {
    let question = Question {
        envio_version: "3.0.0".to_string(),
        envio_api_token: None,
        ecosystem: "fuel".to_string(),
        hyper_sync_networks: vec![9889],
        rpc_networks: vec![],
    };
    let json = serde_json::to_value(&question).unwrap();
    let mut keys: Vec<&str> = json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "ecosystem",
            "envioVersion",
            "hyperSyncNetworks",
            "rpcNetworks"
        ]
    );
}

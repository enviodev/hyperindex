//! Invariants of the SSE parser: what it reads does not depend on how the
//! bytes were chunked, and matches a line-at-a-time reference of the parts
//! of the SSE format the height stream uses. Indexed from
//! `crate::final_c_invariant_tests`.

use proptest::prelude::*;

use super::super::stream::TransportEvent;
use super::{BYTE_ORDER_MARK, EventParser, MAX_EVENT_BYTES};

/// Pieces a stream is made of: fields, comments, every line ending, a BOM,
/// and long data lines so two of them in one event pass the limit.
fn piece() -> impl Strategy<Value = Vec<u8>> {
    prop_oneof![
        Just(b"event: height".to_vec()),
        Just(b"event:ping".to_vec()),
        Just(b"event: other".to_vec()),
        Just(b"data: 42".to_vec()),
        Just(b"data:7".to_vec()),
        Just(b"data: x".to_vec()),
        Just(b"data".to_vec()),
        Just(b": comment".to_vec()),
        Just(b"\n".to_vec()),
        Just(b"\r".to_vec()),
        Just(b"\r\n".to_vec()),
        Just(BYTE_ORDER_MARK.to_vec()),
        Just(b"\xEF".to_vec()),
        Just(vec![b'1'; 40_000]),
    ]
}

/// Feeds `chunks` until the parser overflows, as the transport does.
fn parse(chunks: &[&[u8]]) -> (Vec<TransportEvent>, bool) {
    let mut parser = EventParser::default();
    let mut events = Vec::new();
    for chunk in chunks {
        events.extend(parser.feed(chunk));
        if parser.overflowed() {
            return (events, true);
        }
    }
    (events, false)
}

/// Splits on CRLF, CR or LF, a BOM skipped at the start, the unterminated
/// tail left unread; dispatches on a blank line.
fn reference(bytes: &[u8]) -> Vec<TransportEvent> {
    let bytes = bytes.strip_prefix(BYTE_ORDER_MARK).unwrap_or(bytes);
    let mut lines = Vec::new();
    let (mut start, mut index) = (0, 0);
    while index < bytes.len() {
        match bytes[index] {
            b'\r' => {
                lines.push(&bytes[start..index]);
                index += usize::from(bytes.get(index + 1) == Some(&b'\n'));
                start = index + 1;
            }
            b'\n' => {
                lines.push(&bytes[start..index]);
                start = index + 1;
            }
            _ => {}
        }
        index += 1;
    }
    let (mut event, mut data, mut events) = (String::new(), Vec::<String>::new(), Vec::new());
    for line in lines {
        let line = String::from_utf8_lossy(line);
        if line.is_empty() {
            let joined = std::mem::take(&mut data).join("\n");
            match std::mem::take(&mut event).as_str() {
                "ping" => events.push(TransportEvent::KeepAlive),
                "height" => events.push(match joined.trim().parse() {
                    Ok(height) => TransportEvent::Height(height),
                    Err(_) => TransportEvent::Unreadable(joined),
                }),
                _ => {}
            }
            continue;
        }
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => event = value.to_string(),
            "data" => data.push(value.to_string()),
            _ => {}
        }
    }
    events
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// P1: the events read, and whether the stream overflowed, are the same
    /// however the bytes are cut into chunks (`hypersync_sse.rs` feed: the
    /// BOM, a CRLF and an event's byte count all span chunks), and without an
    /// overflow they are the reference's.
    #[test]
    fn p1_parsing_is_independent_of_chunking_and_matches_the_reference(
        pieces in prop::collection::vec(piece(), 0..30),
        cuts in prop::collection::vec(any::<prop::sample::Index>(), 0..12),
    ) {
        let bytes = pieces.concat();
        let mut cuts: Vec<usize> = cuts.iter().map(|cut| cut.index(bytes.len() + 1)).collect();
        cuts.sort_unstable();
        let mut chunks = Vec::new();
        let mut from = 0;
        for cut in cuts.into_iter().chain([bytes.len()]) {
            chunks.push(&bytes[from..cut]);
            from = cut;
        }
        let whole = parse(&[&bytes]);
        let chunked = parse(&chunks);
        prop_assert_eq!(&chunked, &whole);
        if !whole.1 {
            prop_assert_eq!(whole.0, reference(&bytes));
        }
    }
}

/// P2: an event at the limit is read; one byte past it overflows, counted
/// over every line of the event, its line endings included.
#[test]
fn p2_an_event_overflows_one_byte_past_the_limit() {
    let event = |data_bytes: usize| {
        let mut bytes = b"event: height\n".to_vec();
        bytes.extend(b"data: ");
        bytes.extend(std::iter::repeat_n(b'1', data_bytes));
        bytes.extend(b"\n\n");
        bytes
    };
    // "event: height\n" + "data: " + digits + "\n" + "\n".
    let at_limit = MAX_EVENT_BYTES - 14 - 6 - 2;
    let outcomes: Vec<(usize, bool)> = [at_limit, at_limit + 1]
        .into_iter()
        .map(|digits| {
            let (events, overflowed) = parse(&[&event(digits)]);
            (events.len(), overflowed)
        })
        .collect();
    assert_eq!(outcomes, vec![(1, false), (0, true)]);
}

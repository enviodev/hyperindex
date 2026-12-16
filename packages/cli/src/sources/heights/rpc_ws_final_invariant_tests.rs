//! Invariants of reading `eth_subscribe("newHeads")` frames. Indexed from
//! `crate::final_c_invariant_tests`.

use proptest::prelude::*;
use serde_json::{Value, json};

use super::{
    Frame, SUBSCRIBE_REQUEST, SUBSCRIBE_REQUEST_ID, block_number, read_frame, refuses_subscribe,
    response_id,
};

/// R1: the id the stream recognises its subscribe's answer by is the id the
/// subscribe it sends carries, read the way an answer's id is read
/// (`rpc_ws.rs`: two spellings of one request).
#[test]
fn r1_the_recognised_id_is_the_one_the_subscribe_sends() {
    let request: Value = serde_json::from_str(SUBSCRIBE_REQUEST).unwrap();
    assert_eq!(
        (
            response_id(request.get("id")),
            request["method"].as_str(),
            request["params"].clone(),
        ),
        (
            Ok(Some(SUBSCRIBE_REQUEST_ID.to_string())),
            Some("eth_subscribe"),
            json!(["newHeads"]),
        )
    );
}

/// An id as sent, how its success and its error read, and whether the error
/// refuses the subscribe before and after it is confirmed.
type Row = (String, Option<Frame>, Option<Frame>, bool, bool);

/// R2: an answer naming the subscribe's id, as a number or as a string, is
/// the subscribe's answer; an error with no id refuses it only until it is
/// confirmed; any other id is someone else's. Exhaustive over the ids and
/// both phases.
#[test]
fn r2_only_the_subscribes_own_answer_confirms_or_refuses_it() {
    let ids = [json!(1), json!("1"), json!(2), json!("0x1"), Value::Null];
    let rows: Vec<Row> = ids
        .iter()
        .map(|id| {
            let success =
                read_frame(&json!({"jsonrpc": "2.0", "id": id, "result": "0xsub"}).to_string());
            let error = read_frame(
                &json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32000, "message": "no"}})
                    .to_string(),
            );
            let id_text = match &error {
                Some(Frame::Response { id, .. }) => id.clone(),
                _ => panic!("an error frame reads as a response"),
            };
            (
                id.to_string(),
                success,
                error,
                refuses_subscribe(id_text.as_deref(), false),
                refuses_subscribe(id_text.as_deref(), true),
            )
        })
        .collect();
    let response = |id: Option<&str>, is_error| {
        Some(Frame::Response {
            id: id.map(str::to_string),
            is_error,
        })
    };
    assert_eq!(
        rows,
        vec![
            (
                "1".to_string(),
                response(Some("1"), false),
                response(Some("1"), true),
                true,
                true
            ),
            (
                "\"1\"".to_string(),
                response(Some("1"), false),
                response(Some("1"), true),
                true,
                true
            ),
            (
                "2".to_string(),
                response(Some("2"), false),
                response(Some("2"), true),
                false,
                false
            ),
            (
                "\"0x1\"".to_string(),
                response(Some("0x1"), false),
                response(Some("0x1"), true),
                false,
                false
            ),
            (
                "null".to_string(),
                response(None, false),
                response(None, true),
                true,
                false
            ),
        ]
    );
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// R3: a head's number reads back as the block it names, in the hex a
    /// node sends (either case of prefix and digits) and in decimal.
    #[test]
    fn r3_a_head_number_reads_back_in_hex_and_decimal(number: u64, upper: bool) {
        let hex = if upper { format!("0X{number:X}") } else { format!("0x{number:x}") };
        let frame = json!({
            "jsonrpc": "2.0",
            "method": "eth_subscription",
            "params": {"subscription": "0xsub", "result": {"number": hex}},
        });
        prop_assert_eq!(
            (block_number(&hex), block_number(&number.to_string()), read_frame(&frame.to_string())),
            (Some(number), Some(number), Some(Frame::NewHead(number)))
        );
    }
}

/// R3 past u64: a head number with more than 16 hex digits reads as no head
/// and the frame as unreadable, rather than as a wrapped number. A real
/// chain's number never gets there.
#[test]
fn r3_a_head_past_u64_is_unreadable_not_wrapped() {
    assert_eq!(
        (
            block_number("0x10000000000000000"),
            block_number("18446744073709551616")
        ),
        (None, None)
    );
}

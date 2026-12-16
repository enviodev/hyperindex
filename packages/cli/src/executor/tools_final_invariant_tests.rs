//! Final-wave invariants of reading the docs MCP server's answer: a JSON
//! body and an SSE stream carrying the same message read the same.

use proptest::prelude::*;
use serde_json::Value;

use super::parse_mcp_payload;

fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i32>().prop_map(Value::from),
        "[ -~]{0,8}".prop_map(Value::String),
        "[a-z\n\"\\\\{}é]{0,6}".prop_map(Value::String),
    ];
    leaf.prop_recursive(3, 24, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::Array),
            prop::collection::btree_map("[a-z]{1,3}", inner, 0..4)
                .prop_map(|map| Value::Object(map.into_iter().collect())),
        ]
    })
}

proptest! {
    /// T1: a message parses back to itself as a compact or pretty JSON body,
    /// and as an SSE event whose data spans one line or one line per line of
    /// the pretty JSON, with or without the space after `data:`.
    #[test]
    fn json_and_sse_bodies_read_the_same(
        value in json_value(),
        space in any::<bool>(),
    ) {
        let message = serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": value});
        let compact = serde_json::to_string(&message).unwrap();
        let pretty = serde_json::to_string_pretty(&message).unwrap();
        let prefix = if space { "data: " } else { "data:" };
        let one_line = format!("event: message\n{prefix}{compact}\n\n");
        let many_lines = format!(
            "event: message\n{}\n\n",
            pretty
                .lines()
                .map(|line| format!("{prefix}{line}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        let read = |body: &str| parse_mcp_payload(body).ok();
        prop_assert_eq!(
            [read(&compact), read(&pretty), read(&one_line), read(&many_lines)],
            [Some(message.clone()), Some(message.clone()), Some(message.clone()), Some(message)]
        );
    }
}

/// T1 (counterexample): a stream carrying a notification before the
/// response joins both events' data into one invalid JSON text.
#[test]
#[ignore = "counterexample: an SSE stream with a notification before the response fails to parse"]
fn stream_with_a_notification_first_reads_the_response() {
    let body = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\
                \"params\":{\"progress\":1}}\n\nevent: message\ndata: \
                {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"content\":[]}}\n\n";
    assert_eq!(
        parse_mcp_payload(body).ok(),
        Some(serde_json::json!({"jsonrpc": "2.0", "id": 1, "result": {"content": []}}))
    );
}

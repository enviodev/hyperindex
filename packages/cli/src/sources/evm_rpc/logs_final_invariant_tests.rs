//! The `eth_getLogs` filter a log selection becomes, against the JSON-RPC
//! spec's reading of it. Indexed from `crate::final_c_invariant_tests`.

use proptest::prelude::*;
use serde_json::Value;

use super::{LogBlocks, log_filter};

/// What a node matches: per topic position, `None` for any value; blocks as
/// an inclusive range or one hash; `None` for any emitter.
type Reading = (
    Result<(u64, u64), String>,
    Vec<Option<Vec<String>>>,
    Option<Vec<String>>,
);

fn read(filter: &Value) -> Reading {
    let quantity = |key: &str| {
        let text = filter[key].as_str().unwrap();
        u64::from_str_radix(text.strip_prefix("0x").unwrap(), 16).unwrap()
    };
    let blocks = match filter.get("blockHash") {
        Some(hash) => Err(hash.as_str().unwrap().to_string()),
        None => Ok((quantity("fromBlock"), quantity("toBlock"))),
    };
    let strings = |value: &Value| -> Vec<String> {
        value
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap().to_string())
            .collect()
    };
    let topics = filter["topics"]
        .as_array()
        .unwrap()
        .iter()
        .map(|position| (!position.is_null()).then(|| strings(position)))
        .collect();
    (blocks, topics, filter.get("address").map(strings))
}

fn topic() -> impl Strategy<Value = Vec<String>> {
    prop::collection::vec(prop::sample::select(vec!["0xaa", "0xbb"]), 0..3)
        .prop_map(|values| values.into_iter().map(str::to_string).collect())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1_000))]

    /// G1: the filter asks a node for exactly the selection: each topic
    /// position with values as those values, an empty one as `null` (any),
    /// trailing any-positions dropped, which a node reads as any as well;
    /// the block range in lowercase hex quantities that read back as the
    /// bounds, or the one block's hash; addresses only when there are some
    /// (`logs.rs` log_filter).
    #[test]
    fn g1_the_filter_matches_exactly_what_the_selection_names(
        topics in prop::collection::vec(topic(), 0..5),
        addresses in prop::collection::vec(prop::sample::select(vec!["0x01", "0x02"]), 0..3),
        from_block: u64,
        span in 0u64..1_000,
        by_hash: bool,
        recheck: bool,
    ) {
        let addresses: Vec<String> = addresses.into_iter().map(str::to_string).collect();
        let to_block = from_block.saturating_add(span);
        let (blocks, expected_blocks) = match (by_hash, recheck) {
            (true, _) => (
                LogBlocks::Hash { block_number: from_block, hash: "0xhash" },
                Err("0xhash".to_string()),
            ),
            (false, true) => (
                LogBlocks::RecheckByNumber { block_number: from_block },
                Ok((from_block, from_block)),
            ),
            (false, false) => (LogBlocks::Range { from_block, to_block }, Ok((from_block, to_block))),
        };
        let filter = log_filter(blocks, &topics, &addresses);
        let mut expected_topics: Vec<Option<Vec<String>>> = topics
            .iter()
            .map(|values| (!values.is_empty()).then(|| values.clone()))
            .collect();
        while expected_topics.last() == Some(&None) {
            expected_topics.pop();
        }
        let lowercase = ["fromBlock", "toBlock"].iter().all(|key| {
            filter.get(*key).is_none_or(|text| {
                let text = text.as_str().unwrap();
                text == text.to_lowercase() && (text == "0x0" || !text.starts_with("0x0"))
            })
        });
        prop_assert_eq!(
            (read(&filter), lowercase),
            (
                (
                    expected_blocks,
                    expected_topics,
                    (!addresses.is_empty()).then_some(addresses),
                ),
                true,
            )
        );
    }
}

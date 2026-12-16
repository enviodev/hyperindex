//! Executable check of what `transactions::read` returns. `R12` names the
//! invariant in the audit report. No registration here asks for a receipt,
//! so `read` never calls its client, which points nowhere.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use proptest::prelude::*;
use serde_json::{Value as Json, json};

use super::{TransactionRead, read};
use crate::chain_buffer::Ecosystem;
use crate::chain_buffer::matching::transactions::{OnTransactionRegistration, TransactionFilter};
use crate::chain_buffer::page::PageData;
use crate::sources::evm_rpc::client::JsonRpcClient;
use crate::sources::evm_rpc::enrich::Fetches;

const SENDERS: [[u8; 20]; 2] = [[0xaa; 20], [0xbb; 20]];

/// A full block whose transactions are sent by `senders` (indexes into
/// `SENDERS`), in order.
fn block(number: u64, senders: &[usize]) -> Json {
    json!({
        "number": format!("0x{number:x}"),
        "hash": format!("0x{number:064x}"),
        "transactions": senders
            .iter()
            .enumerate()
            .map(|(index, sender)| json!({
                "transactionIndex": format!("0x{index:x}"),
                "hash": format!("0x{:032x}{:032x}", number, index),
                "from": crate::hex::to_hex(&SENDERS[*sender]),
                "to": null,
            }))
            .collect::<Vec<_>>(),
    })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(500))]

    /// R12: `read` returns each block holding a matched transaction once,
    /// ascending, and no other block, however many of its transactions
    /// match and in whatever order the map holds the blocks.
    #[test]
    fn each_block_with_a_matched_transaction_is_returned_once(
        blocks in prop::collection::btree_map(0u64..40, prop::collection::vec(0usize..2, 0..5), 0..8),
    ) {
        let registration = OnTransactionRegistration {
            index: 0,
            filter: TransactionFilter { from: vec![SENDERS[0]], to: vec![], status: None },
            transaction_mask: 0,
            block_mask: 0,
        };
        let transaction_read = TransactionRead::new(vec![&registration]).unwrap();
        let responses: HashMap<u64, Arc<Json>> = blocks
            .iter()
            .map(|(number, senders)| (*number, Arc::new(block(*number, senders))))
            .collect();
        let client = Arc::new(JsonRpcClient::new("http://127.0.0.1:9".to_string(), 1000, 1, None).unwrap());
        let fetches = Fetches::default();
        let mut page = PageData::new(Ecosystem::Evm);
        let returned = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(read(&client, &fetches, &transaction_read, &responses, &mut page))
            .unwrap_or_else(|error| panic!("{error}"));
        let expected: Vec<u64> = blocks
            .iter()
            .filter(|(_, senders)| senders.contains(&0))
            .map(|(number, _)| *number)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        prop_assert_eq!(returned, expected);
    }
}

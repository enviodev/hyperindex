//! Executable checks of what the SVM HyperSync source relies on without a
//! type to enforce it: the slot range a page puts on the wire and how it
//! reads a server that hasn't reached it (`V1`), the slots a page's slot
//! handlers run on (`V2`), and the transaction tallies (`V3`). The server is
//! a local HTTP one that records each query and answers with a page holding
//! no rows, so what's checked is the request `get_items` really sends.

use std::collections::HashMap;
use std::sync::Arc;

use arrow::array::{BooleanArray, RecordBatch, UInt64Array};
use arrow::datatypes::{DataType, Field, Schema};
use parking_lot::Mutex;
use proptest::prelude::*;
use tokio::net::TcpListener;

use super::transaction_counts::count_by_slot;
use super::transport::test_support::frame;
use super::{ItemsQuery, SvmClientConfig, SvmHyperSyncClient};
use crate::address_store::test_support::svm_store;
use crate::chain_buffer::schedule::Schedule;
use crate::chain_buffer::schedule_invariant_tests::input;
use crate::chain_buffer::selection::svm::{
    SvmInstructionInput, SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::tables::svm::SvmTransactionCounts;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, RegistrationsInput};
use crate::sources::failure::ClientError;
use crate::sources::testing::mock_http::{read_request, write_response};

/// A server answering every query with a page that ends at `next_slot` and
/// holds no rows. Returns its URL and the queries it receives.
async fn server(next_slot: u64) -> (String, Arc<Mutex<Vec<serde_json::Value>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let queries = Arc::new(Mutex::new(Vec::new()));
    tokio::spawn({
        let queries = Arc::clone(&queries);
        async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let queries = Arc::clone(&queries);
                tokio::spawn(async move {
                    let mut buffered = Vec::new();
                    while let Ok(Some(request)) = read_request(&mut stream, &mut buffered).await {
                        queries
                            .lock()
                            .push(serde_json::from_slice(&request.body).unwrap());
                        write_response(&mut stream, 200, &[], &frame(next_slot, &[]))
                            .await
                            .unwrap();
                    }
                });
            }
        }
    });
    (format!("http://{address}"), queries)
}

/// A client for a chain with one wildcard instruction registration, index 0.
fn client(url: String) -> SvmHyperSyncClient {
    let program = SvmProgramInput {
        name: "P".to_string(),
        program_id: "11111111111111111111111111111111".to_string(),
        defined_types_json: None,
        instructions: vec![SvmInstructionInput {
            name: "I".to_string(),
            discriminator: None,
            args_json: None,
            registrations: vec![SvmOnEventRegistrationInput {
                index: 0,
                is_wildcard: true,
                start_block: None,
                is_inner: None,
                account_filters: vec![],
                transaction_fields: vec![],
                block_fields: vec![],
                account_activity_fields: vec![],
                log_fields: vec![],
                instruction_fields: vec![],
            }],
        }],
    };
    SvmHyperSyncClient::new(
        SvmClientConfig {
            url,
            api_token: String::new(),
            http_req_timeout_millis: 10_000,
        },
        "test".into(),
        &ChainBuffer::make(
            ChainBufferConfig {
                registrations: RegistrationsInput::Svm {
                    programs: vec![program],
                },
                should_checksum: false,
                contract_register_indexes: vec![],
                block_handlers: vec![],
                chain_start_block: 0,
                transaction_masks: vec![],
                event_block_masks: vec![],
                transaction_registrations: vec![],
                dispatch: Default::default(),
            },
            &svm_store(&[("P", &[])]),
        )
        .unwrap(),
    )
    .unwrap()
}

/// V1: a page asking for the inclusive `[from, to]` sends `to + 1` (or no
/// bound for an open range) on the wire, and an answer whose next slot
/// doesn't pass `from` is a server behind the head, any other an answer.
/// Exhaustive over from 0..4, open and closed ranges up to 3 slots, and every
/// next slot from one below `from` to one past `to + 1`.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_sends_its_exclusive_end_and_reads_a_stalled_cursor_as_behind_head() {
    for from in 0u64..4 {
        for to in [None, Some(from), Some(from + 2)] {
            let last = to.unwrap_or(from + 3) + 2;
            for next_slot in from.saturating_sub(1)..=last {
                let (url, queries) = server(next_slot).await;
                let result = client(url)
                    .get_items(ItemsQuery {
                        from_slot: i64::try_from(from).unwrap(),
                        to_slot: to.map(|to| i64::try_from(to).unwrap()),
                        on_event_registration_indexes: vec![0],
                        on_block_registration_indexes: vec![],
                        reorgable_from: None,
                    })
                    .await;
                let sent: Vec<(serde_json::Value, serde_json::Value)> = queries
                    .lock()
                    .iter()
                    .map(|query| (query["from_slot"].clone(), query["to_slot"].clone()))
                    .collect();
                let behind_head = matches!(
                    result,
                    Err(ClientError::BehindHead { block_number }) if block_number == from
                );
                assert_eq!(
                    (sent, behind_head, result.is_ok()),
                    (
                        vec![(
                            serde_json::json!(from),
                            serde_json::json!(to.map(|to| to + 1))
                        )],
                        next_slot <= from,
                        next_slot > from,
                    ),
                    "[{from}, {to:?}] answered up to {next_slot}"
                );
            }
        }
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// V2: the slots a page's handlers run on come out strictly ascending,
    /// so `build_page`'s `binary_search` finds exactly the slots some
    /// handler runs on.
    #[test]
    fn handler_slots_are_sorted_for_binary_search(
        handlers in prop::collection::vec(
            (prop::option::of(0i64..20), prop::option::of(0i64..30), 1i64..6),
            1..4,
        ),
        from in 0u64..25,
        len in 0u64..15,
    ) {
        let inputs: Vec<_> = handlers
            .iter()
            .enumerate()
            .map(|(index, (start, end, interval))| input(i64::try_from(index).unwrap(), *start, *end, *interval))
            .collect();
        let schedule = Schedule::new(&inputs, 0).unwrap();
        let indexes: Vec<i64> = (0..i64::try_from(inputs.len()).unwrap()).collect();
        let selection = schedule.select(&indexes, from, Some(from + len)).unwrap();
        let slots = selection.blocks_run_on(from..from + len + 1);
        prop_assert!(slots.windows(2).all(|pair| pair[0] < pair[1]), "{slots:?}");
        for slot in from..=from + len {
            prop_assert_eq!(slots.binary_search(&slot).is_ok(), slots.contains(&slot));
        }
    }
}

fn batch(rows: &[(u64, Option<bool>)]) -> RecordBatch {
    RecordBatch::try_new(
        Arc::new(Schema::new(vec![
            Field::new("slot", DataType::UInt64, true),
            Field::new("success", DataType::Boolean, true),
        ])),
        vec![
            Arc::new(UInt64Array::from(
                rows.iter().map(|(slot, _)| *slot).collect::<Vec<_>>(),
            )),
            Arc::new(BooleanArray::from(
                rows.iter().map(|(_, success)| *success).collect::<Vec<_>>(),
            )),
        ],
    )
    .unwrap()
}

/// The tallies `run_counting_query` makes of one response's batches: each
/// counted, then summed per slot.
fn counted(batches: &[Vec<(u64, Option<bool>)>]) -> HashMap<u64, SvmTransactionCounts> {
    let mut counts: HashMap<u64, SvmTransactionCounts> = HashMap::new();
    for rows in batches {
        #[expect(clippy::iter_over_hash_type, reason = "sums, the same in any order")]
        for (slot, count) in count_by_slot(&batch(rows)).unwrap() {
            let total = counts.entry(slot).or_default();
            total.total += count.total;
            total.failed += count.failed;
        }
    }
    counts
}

/// The reference tally: per slot, its rows and those known to have failed.
fn reference(rows: &[(u64, Option<bool>)]) -> HashMap<u64, SvmTransactionCounts> {
    let mut counts: HashMap<u64, SvmTransactionCounts> = HashMap::new();
    for (slot, success) in rows {
        let count = counts.entry(*slot).or_default();
        count.total += 1;
        count.failed += u64::from(*success == Some(false));
    }
    counts
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    /// V3 within one response: however the server splits a response's
    /// transactions into batches, slot boundaries or not, the summed tallies
    /// are the tally of all of them.
    #[test]
    fn batches_split_anywhere_tally_as_one(
        rows in prop::collection::vec((0u64..5, prop::option::of(any::<bool>())), 0..30),
        cuts in prop::collection::vec(0usize..30, 0..4),
    ) {
        let mut cuts: Vec<usize> = cuts.into_iter().map(|cut| cut.min(rows.len())).collect();
        cuts.sort_unstable();
        let mut batches = Vec::new();
        let mut start = 0;
        for cut in cuts.into_iter().chain([rows.len()]) {
            batches.push(rows[start..cut].to_vec());
            start = cut;
        }
        prop_assert_eq!(counted(&batches), reference(&rows));
    }
}

/// V3 across pages: a page's tally is final for every slot below its next
/// slot, since `build_page` attaches it to each handler slot of
/// `from..next_slot`. A page the server cut inside slot 7 while saying it
/// read up to 8 leaves slot 7 counted from the rows it held: here 1 of 3.
/// Whether this is reachable rests on the server ending a page only after a
/// whole slot, which nothing in this repository states or checks.
#[test]
#[ignore = "counterexample: a page cut inside slot 7 that reports next slot 8 tallies 1 of slot 7's 3 transactions"]
fn a_slot_cut_across_pages_is_counted_whole() {
    let slot_seven = [(7, Some(true)), (7, Some(false)), (7, None)];
    let first_page = counted(&[vec![(5, Some(true)), (5, Some(true)), slot_seven[0]]]);
    let first_page_next_slot = 8;
    assert!((5..first_page_next_slot).contains(&7));
    assert_eq!(
        first_page.get(&7).copied(),
        reference(&slot_seven).get(&7).copied()
    );
}

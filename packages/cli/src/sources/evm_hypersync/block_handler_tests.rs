//! A block handler selecting fields is a selection on the block table, which
//! the HyperSync source fetches like the log table: the query asks for the
//! blocks, and the page holds those the handlers run on.

use serde_json::{json, Value};

use crate::address_store::test_support::{evm_store, set_of};
use crate::chain_buffer::walk::Item;
use crate::chain_buffer::ChainBuffer;
use crate::sources::failure::SourceFailure;
use crate::sources::source::{ItemsQuery, Source};
use crate::sources::testing::chain_sources::{
    block_handlers, blocks_query, evm_block_handler_buffer, fetch, hyper_sync_source, Fetched,
    EARLY, HEADERS, SPARSE,
};
use crate::sources::testing::mock_hypersync_server::MockHyperSyncServer;

const MINER: &str = "0x000000000000000000000000000000000000beef";

fn header(number: u64) -> Value {
    json!({
        "number": number,
        "timestamp": 1_700_000_000 + number,
        "hash": format!("0x{:b>64}", format!("{number:x}")),
        "miner": MINER,
    })
}

fn headers(numbers: &[u64]) -> Value {
    Value::Array(numbers.iter().copied().map(header).collect())
}

struct Served {
    server: MockHyperSyncServer,
    source: Source,
    buffer: ChainBuffer,
}

fn served(height: i64) -> Served {
    let server = MockHyperSyncServer::new(Some(height), None).unwrap();
    let buffer = evm_block_handler_buffer(block_handlers());
    Served {
        source: hyper_sync_source("evm", server.url(), &buffer),
        server,
        buffer,
    }
}

impl Served {
    fn push(&self, spec: Value) {
        self.server.push_response(spec.to_string()).unwrap();
    }

    async fn fetch(&self, query: ItemsQuery) -> Fetched {
        fetch(&self.source, query, &set_of(&evm_store(&[]), &[])).await
    }

    fn queries(&self) -> Vec<Value> {
        self.server
            .take_queries()
            .iter()
            .map(|query| serde_json::from_str(query).unwrap())
            .collect()
    }
}

fn blocks_selection(from_block: u64, to_block: u64, fields: &[&str]) -> Value {
    json!({
        "from_block": from_block,
        "to_block": to_block,
        "include_all_blocks": true,
        "field_selection": {"block": fields},
    })
}

const WITH_MINER: &[&str] = &["hash", "miner", "number", "timestamp"];

/// `headers`' blocks 10 to 13, far below the head.
fn headers_query() -> ItemsQuery {
    blocks_query(HEADERS, 10, Some(13), 1_000)
}

// The range's last block runs no handler, yet the page has read it.
#[tokio::test(flavor = "multi_thread")]
async fn asks_for_every_block_in_the_range_with_the_selected_fields() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10, 11, 12, 13])}));
    let fetched = served.fetch(headers_query()).await;
    assert_eq!(
        (served.queries(), fetched.latest_fetched_block()),
        (vec![blocks_selection(10, 14, WITH_MINER)], Ok(13))
    );
}

// A selection with nothing to read in the range holds nothing there; on SVM, a
// query selecting nothing would even return every instruction. Asking nothing,
// the source learned no height of its own to report.
#[tokio::test(flavor = "multi_thread")]
async fn sends_no_query_when_no_handler_runs_in_the_range() {
    let served = served(100);
    let fetched = served
        .fetch(blocks_query(EARLY, 10, Some(13), 1_000))
        .await
        .page();
    assert_eq!(
        (
            served.queries(),
            fetched.latest_fetched_block_number,
            fetched.known_height
        ),
        (vec![], 13, None)
    );
}

// Over blocks that can still be reorged the page's hashes feed reorg detection,
// so it is sent even with no handler block to read.
#[tokio::test(flavor = "multi_thread")]
async fn still_sends_a_query_over_reorgable_blocks_when_no_handler_runs_in_them() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10, 11, 12, 13])}));
    served
        .fetch(ItemsQuery {
            reorgable_from: Some(10),
            ..blocks_query(EARLY, 10, Some(13), 1_000)
        })
        .await;
    assert_eq!(
        served.queries(),
        vec![blocks_selection(10, 14, &["hash", "number", "timestamp"])]
    );
}

// Every block between two a handler runs on would cost more to read than a
// request per handler block, so the page reads the one block and answers for
// the gap up to the next.
#[tokio::test(flavor = "multi_thread")]
async fn reads_a_sparse_handlers_block_alone_and_claims_the_gap_after_it() {
    let served = served(20_000);
    served.push(json!({"blocks": headers(&[10])}));
    let fetched = served
        .fetch(blocks_query(SPARSE, 10, Some(20_000), 20_000))
        .await
        .page();
    served.buffer.merge_page(&fetched.page, 0, true);
    let handler_blocks: Vec<u64> = served
        .buffer
        .build_items_for_test(10, u64::from(fetched.latest_fetched_block_number))
        .into_iter()
        .filter_map(|item| match item {
            Item::Block {
                block_number,
                registration: SPARSE,
                ..
            } => Some(block_number),
            Item::EvmLog { .. }
            | Item::Fuel { .. }
            | Item::Svm { .. }
            | Item::Block { .. }
            | Item::Transaction { .. }
            | Item::Decoded { .. } => None,
        })
        .collect();
    assert_eq!(
        (
            served.queries(),
            fetched.latest_fetched_block_number,
            handler_blocks
        ),
        (vec![blocks_selection(10, 11, WITH_MINER)], 5009, vec![10])
    );
}

// A single-block read leaves the claimed gap unread, so the next page could not
// link to it. Where that gap can still be reorged, the page reads its whole
// range instead, before the indexer is realtime as well as after.
#[tokio::test(flavor = "multi_thread")]
async fn reads_a_sparse_handlers_range_whole_once_it_reaches_reorgable_blocks() {
    let served = served(20_000);
    served.push(json!({
        "blocks": headers(&[10, 5010, 10_010, 15_010]),
        "nextBlock": 20_001,
    }));
    let fetched = served
        .fetch(ItemsQuery {
            reorgable_from: Some(19_800),
            ..blocks_query(SPARSE, 10, Some(20_000), 20_000)
        })
        .await;
    assert_eq!(
        (served.queries(), fetched.latest_fetched_block()),
        (vec![blocks_selection(10, 20_001, WITH_MINER)], Ok(20_000))
    );
}

// A query open to the head reads up to the height the chain knows, so the gap
// a page claims never runs past it.
#[tokio::test(flavor = "multi_thread")]
async fn bounds_an_open_ended_sparse_page_at_the_known_height() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10])}));
    let fetched = served.fetch(blocks_query(SPARSE, 10, None, 100)).await;
    assert_eq!(
        (served.queries(), fetched.latest_fetched_block()),
        (vec![blocks_selection(10, 11, WITH_MINER)], Ok(100))
    );
}

// A chain whose end block is still ahead queries up to it.
#[tokio::test(flavor = "multi_thread")]
async fn bounds_a_sparse_page_ending_past_the_head_at_the_known_height() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10])}));
    let fetched = served
        .fetch(blocks_query(SPARSE, 10, Some(20_000), 100))
        .await;
    assert_eq!(fetched.latest_fetched_block(), Ok(100));
}

// Every hash of a range that can still be reorged is kept for reorg detection,
// so its page is read whole even for a sparse handler.
#[tokio::test(flavor = "multi_thread")]
async fn reads_every_block_of_a_page_reaching_reorgable_blocks() {
    let served = served(20_000);
    served.push(json!({"blocks": headers(&[10, 11, 12, 13])}));
    served
        .fetch(ItemsQuery {
            reorgable_from: Some(13),
            ..blocks_query(SPARSE, 10, Some(13), 20_000)
        })
        .await;
    assert_eq!(served.queries(), vec![blocks_selection(10, 14, WITH_MINER)]);
}

// A page reading every block for its handlers is bounded by its range, not a
// block cap: a cap would differ between queries and defeat the server's query
// cache. Open-ended, it ends where the handlers have run a page's worth of
// times: every 2 blocks from block 10, 5,000 runs end at 10,009.
#[tokio::test(flavor = "multi_thread")]
async fn bounds_an_open_ended_page_reading_every_block_by_its_range() {
    let served = served(100_000);
    served.push(json!({"blocks": headers(&[10, 11, 12, 13]), "nextBlock": 14}));
    served.fetch(blocks_query(HEADERS, 10, None, 100_000)).await;
    assert_eq!(
        served.queries(),
        vec![blocks_selection(10, 10_010, WITH_MINER)]
    );
}

// The fields each block carries for its handler are EvmOnBlockFieldsLive_test.
#[tokio::test(flavor = "multi_thread")]
async fn routes_the_blocks_the_handler_runs_on() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10, 11, 12, 13])}));
    let fetched = served.fetch(headers_query()).await.page();
    // A chain running `headers` alone, which `sparse` would join on block 10.
    let buffer = evm_block_handler_buffer(block_handlers().into_iter().take(1).collect());
    buffer.merge_page(&fetched.page, 0, true);
    let routed: Vec<(u32, u64, bool)> = buffer
        .build_items_for_test(10, 13)
        .into_iter()
        .map(|item| {
            let Item::Block {
                block_number,
                registration,
                skipped,
            } = item
            else {
                panic!("expected a block item")
            };
            (registration, block_number, skipped)
        })
        .collect();
    assert_eq!(routed, vec![(HEADERS, 10, false), (HEADERS, 12, false)]);
}

// HyperSync returns every block of the range when asked to, so a missing one is
// a bad answer, not a block the handler can skip.
#[tokio::test(flavor = "multi_thread")]
async fn rejects_a_page_missing_a_block_the_handler_runs_on() {
    let served = served(100);
    served.push(json!({"blocks": headers(&[10, 11, 13])}));
    let fetched = served.fetch(headers_query()).await;
    assert_eq!(
        fetched.latest_fetched_block(),
        Err(SourceFailure::WrongSourceForQuery {
            message: "Source returned invalid data with missing required fields: block".to_string(),
        })
    );
}

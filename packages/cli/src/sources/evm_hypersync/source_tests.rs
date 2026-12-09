//! The HyperSync source as the fetch loop asks it for a page or for block
//! hashes, against a local HyperSync server: what it sends, and what each
//! answer means for the caller.

use serde_json::{json, Value};

use crate::address_store::test_support::{evm_store, set_of};
use crate::address_store::{AddressSet, AddressStore};
use crate::chain_buffer::ChainBuffer;
use crate::ecosystems::evm::fields::{BlockField, TransactionField};
use crate::ecosystems::evm::registration::{OnEventRegistrationInput, ParamMeta};
use crate::ecosystems::evm::topic_filter::TopicFilterInput;
use crate::sources::failure::SourceFailure;
use crate::sources::source::{ItemsQuery, Source};
use crate::sources::testing::chain_sources::{
    events_query, evm_buffer, fetch, fetch_block_hashes, hyper_sync_source,
    hyper_sync_source_with_token, row_count,
};
use crate::sources::testing::mock_hypersync_server::MockHyperSyncServer;

const TOKEN: &str = "0x1111111111111111111111111111111111111111";
const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL: &str = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const FROM: &str = "0x00000000000000000000000000000000000000aa";
const TO: &str = "0x000000000000000000000000000000000000dead";
const MINER: &str = "0x000000000000000000000000000000000000beef";
const PARENT_HASH: &str = "0x00000000000000000000000000000000000000000000000000000000000000a9";
const STATE_ROOT: &str = "0x00000000000000000000000000000000000000000000000000000000000000dd";
const TRANSACTION_HASH: &str = "0x00000000000000000000000000000000000000000000000000000000000000ff";

fn padded(address: &str) -> String {
    format!("0x{:0>64}", &address[2..])
}

fn uint256(value: u64) -> String {
    format!("0x{value:064x}")
}

fn block_hash(number: u64) -> String {
    format!("0x{:b>64}", format!("{number:x}"))
}

fn param(name: &str, abi_type: &str, indexed: bool) -> ParamMeta {
    ParamMeta {
        name: name.to_string(),
        abi_type: abi_type.to_string(),
        indexed,
        components: None,
    }
}

fn registration(
    index: i64,
    event_name: &str,
    sighash: &str,
    params: [(&str, bool); 3],
    block_fields: Vec<BlockField>,
    transaction_fields: Vec<TransactionField>,
) -> OnEventRegistrationInput {
    OnEventRegistrationInput {
        index,
        sighash: Some(sighash.to_string()),
        topic_count: 3,
        event_name: event_name.to_string(),
        contract_name: "Token".to_string(),
        is_wildcard: false,
        depends_on_addresses: true,
        start_block: None,
        params: vec![
            param(params[0].0, "address", params[0].1),
            param(params[1].0, "address", params[1].1),
            param(params[2].0, "uint256", params[2].1),
        ],
        topic_filters: vec![TopicFilterInput {
            topic0: Some(vec![sighash.to_string()]),
            topic1: Some(vec![]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }],
        block_fields,
        transaction_fields,
    }
}

/// Two handlers on Transfer and one on Approval, each selecting its own block
/// and transaction fields.
fn registrations() -> Vec<OnEventRegistrationInput> {
    let transfer_params = [("from", true), ("to", true), ("value", false)];
    vec![
        registration(
            0,
            "Transfer",
            TRANSFER,
            transfer_params,
            vec![BlockField::ParentHash],
            vec![TransactionField::To],
        ),
        registration(
            1,
            "Transfer",
            TRANSFER,
            transfer_params,
            vec![BlockField::Miner],
            vec![TransactionField::Hash, TransactionField::GasUsed],
        ),
        registration(
            2,
            "Approval",
            APPROVAL,
            [("owner", true), ("spender", true), ("value", false)],
            vec![BlockField::StateRoot],
            vec![],
        ),
    ]
}

struct Served {
    server: MockHyperSyncServer,
    source: Source,
    address_set: AddressSet,
}

fn served() -> Served {
    let server = MockHyperSyncServer::new(Some(100), None).unwrap();
    let store: AddressStore = evm_store(&[("Token", &[TOKEN])]);
    let buffer = evm_buffer(registrations(), &store, false);
    Served {
        source: hyper_sync_source("evm", server.url(), &buffer),
        address_set: set_of(&store, &["Token"]),
        server,
    }
}

fn query(from_block: u32, to_block: u32) -> ItemsQuery {
    events_query(from_block, Some(to_block), vec![0, 1, 2])
}

fn block(number: u64, miner: bool) -> Value {
    let mut block = json!({
        "number": number,
        "timestamp": 1_700_000_000 + (number - 10) * 12,
        "hash": block_hash(number),
        "parent_hash": if number == 10 { PARENT_HASH.to_string() } else { block_hash(number - 1) },
        "state_root": STATE_ROOT,
    });
    if miner {
        block["miner"] = json!(MINER);
    }
    block
}

fn transaction(block_number: u64, transaction_index: u64, gas_used: Option<u64>) -> Value {
    let mut transaction = json!({
        "block_number": block_number,
        "transaction_index": transaction_index,
        "hash": TRANSACTION_HASH,
        "to": TO,
    });
    if let Some(gas_used) = gas_used {
        transaction["gas_used"] = json!(gas_used);
    }
    transaction
}

/// A Transfer in block 10 and an Approval in block 11, each with its own
/// transaction.
fn page() -> Value {
    json!({
        "blocks": [block(10, true), block(11, true)],
        "transactions": [transaction(10, 3, Some(21_000)), transaction(11, 0, Some(30_000))],
        "logs": [
            {
                "block_number": 10, "log_index": 7, "transaction_index": 3, "address": TOKEN,
                "data": uint256(100), "topic0": TRANSFER, "topic1": padded(FROM), "topic2": padded(TO),
            },
            {
                "block_number": 11, "log_index": 0, "transaction_index": 0, "address": TOKEN,
                "data": uint256(5), "topic0": APPROVAL, "topic1": padded(FROM), "topic2": padded(TO),
            },
        ],
    })
}

fn push(server: &MockHyperSyncServer, spec: Value) {
    server.push_response(spec.to_string()).unwrap();
}

fn sent_queries(server: &MockHyperSyncServer) -> Vec<Value> {
    server
        .take_queries()
        .iter()
        .map(|query| serde_json::from_str(query).unwrap())
        .collect()
}

/// The rows a page carries, merged into a buffer that keeps every row.
fn rows_of(page: &crate::chain_buffer::page::Page) -> u32 {
    let buffer: ChainBuffer = evm_buffer(vec![], &evm_store(&[]), false);
    row_count(page, &buffer)
}

// Where blocks can still be reorged, every hash of the range feeds reorg
// detection, and at the head the progress block is often one no event landed
// on, whose timestamp says how far behind chain time the indexer is. Asking
// for every block in the range puts both in the response.
#[tokio::test(flavor = "multi_thread")]
async fn asks_for_every_block_in_a_range_reaching_reorgable_blocks() {
    let served = served();
    push(&served.server, page());
    fetch(
        &served.source,
        ItemsQuery {
            reorgable_from: Some(10),
            ..query(10, 11)
        },
        &served.address_set,
    )
    .await;
    assert_eq!(
        sent_queries(&served.server)
            .iter()
            .map(|query| query["include_all_blocks"].clone())
            .collect::<Vec<_>>(),
        vec![json!(true)]
    );
}

// Block 12 carries no log, so nothing routes to it. It is still a block the
// server scanned and returned, which is what the billing model counts: the
// metric follows the response, not the items.
#[tokio::test(flavor = "multi_thread")]
async fn counts_the_blocks_the_server_returned_before_any_routing_drops_them() {
    let served = served();
    let mut spec = page();
    spec["blocks"].as_array_mut().unwrap().push(block(12, true));
    push(&served.server, spec);
    let fetched = fetch(&served.source, query(10, 12), &served.address_set).await;
    assert_eq!(
        fetched
            .request_stats
            .iter()
            .map(|stat| (stat.method.as_str(), stat.response_blocks))
            .collect::<Vec<_>>(),
        vec![("getLogs", Some(3))]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn counts_zero_blocks_for_a_range_the_server_matched_nothing_in() {
    let served = served();
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        fetched
            .request_stats
            .iter()
            .map(|stat| (stat.method.as_str(), stat.response_blocks))
            .collect::<Vec<_>>(),
        vec![("getLogs", Some(0))]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_withholding_a_selected_transaction_field_is_the_wrong_source() {
    let served = served();
    let mut spec = page();
    spec["transactions"] = json!([transaction(10, 3, None), transaction(11, 0, None)]);
    push(&served.server, spec);
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        fetched.latest_fetched_block(),
        Err(SourceFailure::WrongSourceForQuery {
            message: "Source returned invalid data with missing required fields: \
                      transaction.gasUsed"
                .to_string(),
        })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_withholding_a_selected_block_field_is_the_wrong_source() {
    let served = served();
    let mut spec = page();
    spec["blocks"] = json!([block(10, false), block(11, false)]);
    push(&served.server, spec);
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        fetched.latest_fetched_block(),
        Err(SourceFailure::WrongSourceForQuery {
            message: "Source returned invalid data with missing required fields: block.miner"
                .to_string(),
        })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_rate_limited_response_is_the_wait_the_manager_retries_on() {
    let served = served();
    push(
        &served.server,
        json!({
            "status": 429,
            "headers": {"x-ratelimit-reset": "3", "x-ratelimit-remaining": "0"},
            "body": "slow down",
        }),
    );
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        fetched.latest_fetched_block(),
        Err(SourceFailure::RateLimited { reset_ms: 3_000 })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_that_made_no_progress_is_the_instance_being_behind_head() {
    let served = served();
    push(&served.server, json!({"nextBlock": 10}));
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        fetched.latest_fetched_block(),
        Err(SourceFailure::BehindHead { block_number: 10 })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_the_range_a_partial_page_actually_covered() {
    let served = served();
    let mut spec = page();
    spec["nextBlock"] = json!(11);
    spec["archiveHeight"] = json!(60);
    push(&served.server, spec);
    let fetched = fetch(&served.source, query(10, 11), &served.address_set)
        .await
        .page();
    // Two logs, one of them matching two registrations: a page keeps a log
    // once, whatever number of handlers it reaches.
    assert_eq!(
        (
            fetched.latest_fetched_block_number,
            fetched.known_height,
            rows_of(&fetched.page)
        ),
        (10, Some(60), 2)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_client_halves_the_range_on_a_payload_too_large_reply() {
    let served = served();
    push(&served.server, json!({"status": 413}));
    push(&served.server, json!({"nextBlock": 26}));
    let fetched = fetch(&served.source, query(10, 41), &served.address_set).await;
    assert_eq!(
        (
            fetched.latest_fetched_block(),
            sent_queries(&served.server)
                .iter()
                .map(|query| query["to_block"].as_u64())
                .collect::<Vec<_>>()
        ),
        (Ok(25), vec![Some(42), Some(26)])
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn drops_logs_that_route_to_no_registration() {
    let served = served();
    let mut spec = page();
    spec["logs"] = json!([
        // An event no registration declared.
        {
            "block_number": 10, "log_index": 1, "transaction_index": 3, "address": TOKEN,
            "data": "0x", "topic0": block_hash(1),
        },
        // The right event, from an address the partition never registered.
        {
            "block_number": 10, "log_index": 2, "transaction_index": 3, "address": MINER,
            "data": uint256(1), "topic0": TRANSFER, "topic1": padded(FROM), "topic2": padded(TO),
        },
    ]);
    push(&served.server, spec);
    let fetched = fetch(&served.source, query(10, 11), &served.address_set)
        .await
        .page();
    assert_eq!(rows_of(&fetched.page), 0);
}

// Reorg rollback is the only caller, and a failed request still made its
// request, which the answer reports alongside the failure.
#[tokio::test(flavor = "multi_thread")]
async fn a_block_hash_request_behind_the_head_reports_the_request_it_made() {
    let served = served();
    // The replica that answers hasn't reached block 10.
    push(&served.server, json!({"blocks": [], "nextBlock": 10}));
    let (result, methods) = fetch_block_hashes(&served.source, vec![10]).await;
    assert_eq!(
        (methods, result.map(|_| ()).err()),
        (
            vec!["getBlockHashes".to_string()],
            Some(SourceFailure::BehindHead { block_number: 10 })
        )
    );
}

// A source that is erroring still reports the traffic it makes, or its metrics
// show none while it hammers the endpoint.
#[tokio::test(flavor = "multi_thread")]
async fn counts_the_request_a_failed_page_made() {
    let served = served();
    push(
        &served.server,
        json!({"status": 500, "body": "upstream exploded"}),
    );
    let fetched = fetch(&served.source, query(10, 11), &served.address_set).await;
    assert_eq!(
        (fetched.latest_fetched_block().is_err(), fetched.methods()),
        (true, vec!["getLogs".to_string()])
    );
}

// The query endpoint still answers a malformed token with a 401, and a
// rejected token is told by that text, so it is pinned on the real server's
// answer.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs network access to eth.hypersync.xyz"]
async fn live_a_rejected_token_fails_the_page_with_the_401() {
    let store = evm_store(&[("Token", &["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"])]);
    let buffer = evm_buffer(registrations(), &store, false);
    let source = hyper_sync_source_with_token(
        "evm",
        "https://eth.hypersync.xyz".to_string(),
        "this-is-a-corrupted-token",
        &buffer,
    );
    let fetched = fetch(
        &source,
        query(23_500_000, 23_500_004),
        &set_of(&store, &["Token"]),
    )
    .await;
    assert!(
        matches!(
            fetched.latest_fetched_block(),
            Err(SourceFailure::Backoff { cause: Some(cause), .. }) if cause.contains("401 Unauthorized")
        ),
        "{:?}",
        fetched.latest_fetched_block()
    );
}

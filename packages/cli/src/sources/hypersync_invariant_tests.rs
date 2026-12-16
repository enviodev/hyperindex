//! Executable proofs (and counterexamples) of the invariants the HyperSync
//! clients (EVM, Fuel), the HTTP layer they share and the `simulate` source
//! rely on but no type enforces. Each client is driven from outside, through
//! a local server speaking the real wire format, wherever its invariant lives
//! in a private function.
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    reason = "small generated test domains fit every width they are cast to"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use arrow::array::{ArrayRef, BinaryArray, RecordBatch, UInt64Array};
use arrow::buffer::Buffer;
use proptest::prelude::*;
use reqwest::Method;
use serde_json::{Value, json};
use strum::VariantArray;

use crate::address_store::test_support::{evm_store, fuel_store, set_of};
use crate::chain_buffer::selection::fuel::{FuelEventKind, FuelOnEventRegistrationInput};
use crate::chain_buffer::tables::evm::log_column;
use crate::chain_buffer::tables::table::LAST_BLOCK;
use crate::chain_buffer::{ChainBuffer, ChainBufferConfig, RegistrationsInput};
use crate::ecosystems::evm::fields::{BlockField, TransactionField};
use crate::ecosystems::evm::registration::OnEventRegistrationInput;
use crate::ecosystems::evm::topic_filter::TopicFilterInput;
use crate::hypersync_http::{HttpClient, HttpVersion, Reply, classify_reply, read_ipc_file};
use crate::sources::data_source::DataSource;
use crate::sources::failure::ClientError;
use crate::sources::fuel_hypersync::{self, EventItemsQuery, FuelHyperSyncClient};
use crate::sources::simulate::{
    DeclaredContract, DeclaredEvent, SimulateChain, SimulateSource, registration_names,
};
use crate::sources::source::ItemsAnswer;
use crate::sources::testing::chain_sources::{
    API_TOKEN, events_query, evm_buffer, fetch, hyper_sync_source,
};
use crate::sources::testing::mock_hypersync_server::MockHyperSyncServer;

const TOPIC0: &str = "0x00000000000000000000000000000000000000000000000000000000000000e0";

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap()
}

fn hex(bytes: &[u8]) -> String {
    crate::hex::to_hex(bytes)
}

/// A wildcard EVM event on `TOPIC0` with `topic_count` topics, any value in
/// the rest.
fn wildcard_event(topic_count: i32) -> OnEventRegistrationInput {
    OnEventRegistrationInput {
        index: 0,
        sighash: Some(TOPIC0.to_string()),
        topic_count,
        event_name: "E".to_string(),
        contract_name: "C".to_string(),
        is_wildcard: true,
        depends_on_addresses: false,
        start_block: None,
        params: vec![],
        topic_filters: vec![TopicFilterInput {
            topic0: Some(vec![TOPIC0.to_string()]),
            topic1: Some(vec![]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }],
        block_fields: vec![],
        transaction_fields: vec![],
    }
}

// ---------------------------------------------------------------------------
// E1: the query's field enums are converted to the wire's variant for
// variant: the macro in `evm_hypersync/field_selection.rs` maps each local
// variant to the remote one of the same name, so no two local fields share a
// wire name and each asks for the column it names.
// ---------------------------------------------------------------------------

#[test]
fn e1_field_enums_convert_to_the_wire_variant_of_the_same_name() {
    fn check<L: Copy + std::fmt::Debug, R: std::fmt::Debug + serde::Serialize>(
        variants: &[L],
        convert: fn(L) -> R,
    ) -> Vec<String> {
        let mut problems = Vec::new();
        let mut wire_names = BTreeSet::new();
        for &local in variants {
            let remote = convert(local);
            if format!("{local:?}") != format!("{remote:?}") {
                problems.push(format!("{local:?} -> {remote:?}"));
            }
            let wire = serde_json::to_string(&remote).unwrap();
            if !wire_names.insert(wire.clone()) {
                problems.push(format!("{local:?} shares wire name {wire}"));
            }
        }
        problems
    }
    let problems = [
        check(BlockField::VARIANTS, |field| {
            hypersync_client::net_types::BlockField::from(field)
        }),
        check(TransactionField::VARIANTS, |field| {
            hypersync_client::net_types::TransactionField::from(field)
        }),
    ]
    .concat();
    assert_eq!(problems, Vec::<String>::new());
}

// ---------------------------------------------------------------------------
// E2: an EVM log page asks for its range inclusive on the boundary, exclusive
// on the wire (`to_block + 1`), and reports the server's `next_block - 1` as
// the last block it covered. Exhaustive over small ranges, against a server
// that ends a page at its height as HyperSync does.
// ---------------------------------------------------------------------------

#[test]
fn e2_an_evm_page_asks_for_its_inclusive_range_and_covers_up_to_next_block() {
    const HEIGHT: u32 = 5;
    let store = evm_store(&[("C", &[])]);
    let buffer = evm_buffer(vec![wildcard_event(1)], &store, false);
    let server = MockHyperSyncServer::new(Some(i64::from(HEIGHT)), None).unwrap();
    server
        .serve_chain(json!({"blocks": [], "logs": []}).to_string())
        .unwrap();
    let source = hyper_sync_source("evm", server.url(), &buffer);
    let address_set = set_of(&store, &["C"]);
    let runtime = runtime();
    let mut observed = Vec::new();
    let mut expected = Vec::new();
    for from in 0..4u32 {
        for to in [
            None,
            Some(from),
            Some(from + 1),
            Some(from + 3),
            Some(HEIGHT + 2),
        ] {
            let fetched = runtime.block_on(fetch(
                &source,
                events_query(from, to, vec![0]),
                &address_set,
            ));
            let query: Value = serde_json::from_str(server.take_queries().last().unwrap()).unwrap();
            observed.push((
                from,
                to,
                query["from_block"].as_u64(),
                query.get("to_block").and_then(Value::as_u64),
                fetched.latest_fetched_block().ok(),
            ));
            expected.push((
                from,
                to,
                Some(u64::from(from)),
                to.map(|to| u64::from(to) + 1),
                Some(to.unwrap_or(HEIGHT).min(HEIGHT)),
            ));
        }
    }
    assert_eq!(observed, expected);
}

// ---------------------------------------------------------------------------
// E3: every log column a page keeps is requested, and the HyperSync row
// reaches the store unchanged: block, log index, transaction index, address,
// the four topics and the data, at the widths the server sends. The server
// strips every column the query didn't select, so a column read but not
// requested arrives missing.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct StoredLog {
    block: u64,
    log_index: u32,
    transaction_index: u32,
    address: Vec<u8>,
    topics: [Vec<u8>; 3],
    data: Vec<u8>,
}

fn stored_log_strategy() -> impl Strategy<Value = StoredLog> {
    (
        10u64..14,
        any::<u32>(),
        any::<u32>(),
        proptest::collection::vec(any::<u8>(), 20),
        proptest::array::uniform3(proptest::collection::vec(any::<u8>(), 32)),
        proptest::collection::vec(any::<u8>(), 0..40),
    )
        .prop_map(
            |(block, log_index, transaction_index, address, topics, data)| StoredLog {
                block,
                log_index,
                transaction_index,
                address,
                topics,
                data,
            },
        )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]

    #[test]
    fn e3_an_evm_log_reaches_the_page_unchanged(
        logs in proptest::collection::vec(stored_log_strategy(), 0..12)
    ) {
        // One log per (block, logIndex), as on a chain.
        let logs: BTreeMap<(u64, u32), StoredLog> = logs
            .into_iter()
            .map(|log| ((log.block, log.log_index), log))
            .collect();
        let chain = json!({
            "blocks": (10u64..14).map(|number| json!({
                "number": number,
                "hash": hex(&[number as u8; 32]),
                "timestamp": 1_700_000_000 + number,
            })).collect::<Vec<_>>(),
            "logs": logs.values().map(|log| json!({
                "block_number": log.block,
                "log_index": log.log_index,
                "transaction_index": log.transaction_index,
                "address": hex(&log.address),
                "topic0": TOPIC0,
                "topic1": hex(&log.topics[0]),
                "topic2": hex(&log.topics[1]),
                "topic3": hex(&log.topics[2]),
                "data": hex(&log.data),
            })).collect::<Vec<_>>(),
        });
        let store = evm_store(&[("C", &[])]);
        let buffer = evm_buffer(vec![wildcard_event(4)], &store, false);
        let server = MockHyperSyncServer::new(Some(100), None).unwrap();
        server.serve_chain(chain.to_string()).unwrap();
        let source = hyper_sync_source("evm", server.url(), &buffer);
        let fetched = runtime()
            .block_on(fetch(&source, events_query(10, Some(13), vec![0]), &set_of(&store, &["C"])))
            .page();
        let page = fetched.page.take();
        let stored: Vec<StoredLog> = page
            .events
            .rows_in_block_range(0, LAST_BLOCK)
            .map(|row| StoredLog {
                block: row.block_number(),
                log_index: row.position(),
                transaction_index: row.u32_at(log_column::TRANSACTION_INDEX).unwrap(),
                address: row.bytes_at(log_column::ADDRESS).unwrap().to_vec(),
                topics: std::array::from_fn(|topic| {
                    row.bytes_at(log_column::TOPIC0 + 1 + topic).unwrap().to_vec()
                }),
                data: row.bytes_at(log_column::DATA).unwrap().to_vec(),
            })
            .collect();
        prop_assert_eq!(stored, logs.into_values().collect::<Vec<_>>());
    }
}

// ---------------------------------------------------------------------------
// F1: a Fuel page asks for `[from, to + 1)` and requests every receipt column
// the page reads for the kinds it selects: the ones every receipt must carry
// (`ReceiptColumns::row`), the emitter and `rb` matching reads, and each
// kind's own (`check_required` in `fuel_hypersync/mod.rs`), plus the block
// columns `BlockColumns` reads. Exhaustive over every non-empty set of kinds.
// ---------------------------------------------------------------------------

const FUEL_LOG_ID: u64 = 7;

fn fuel_registration(index: i64, kind: FuelEventKind) -> FuelOnEventRegistrationInput {
    let log_data = kind == FuelEventKind::LogData;
    FuelOnEventRegistrationInput {
        index,
        event_name: format!("E{index}"),
        contract_name: "C".to_string(),
        is_wildcard: true,
        start_block: None,
        kind,
        log_id: log_data.then(|| FUEL_LOG_ID.to_string()),
        abi: log_data.then(|| {
            crate::ecosystems::fuel::log_decoder::test_abi(&FUEL_LOG_ID.to_string(), "u64")
        }),
    }
}

fn fuel_buffer(registrations: Vec<FuelOnEventRegistrationInput>) -> ChainBuffer {
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Fuel { registrations },
            should_checksum: false,
            contract_register_indexes: vec![],
            block_handlers: vec![],
            chain_start_block: 0,
            transaction_masks: vec![],
            event_block_masks: vec![],
            transaction_registrations: vec![],
            dispatch: Default::default(),
        },
        &fuel_store(&[("C", &[])]),
    )
    .unwrap()
}

fn fuel_columns_read(kind: FuelEventKind) -> &'static [&'static str] {
    match kind {
        FuelEventKind::LogData => &["rb", "data"],
        FuelEventKind::Mint | FuelEventKind::Burn => &["sub_id", "val"],
        FuelEventKind::Transfer => &["amount", "asset_id", "to", "to_address"],
        FuelEventKind::Call => &["amount", "asset_id", "to"],
    }
}

#[test]
fn f1_a_fuel_page_asks_for_its_range_and_every_column_it_reads() {
    const KINDS: [FuelEventKind; 5] = [
        FuelEventKind::LogData,
        FuelEventKind::Mint,
        FuelEventKind::Burn,
        FuelEventKind::Transfer,
        FuelEventKind::Call,
    ];
    let buffer = fuel_buffer(
        KINDS
            .iter()
            .enumerate()
            .map(|(index, kind)| fuel_registration(index as i64, *kind))
            .collect(),
    );
    let store = fuel_store(&[("C", &[])]);
    let server = MockHyperSyncServer::new(Some(100), None).unwrap();
    let client = FuelHyperSyncClient::new(
        fuel_hypersync::ClientConfig {
            url: server.url(),
            api_token: API_TOKEN.to_string(),
            http_req_timeout_millis: 10_000,
        },
        "test".to_string(),
        &buffer,
    )
    .unwrap();
    let address_set = set_of(&store, &["C"]);
    let runtime = runtime();
    let mut missing = Vec::new();
    for subset in 1..(1u32 << KINDS.len()) {
        let selected: Vec<usize> = (0..KINDS.len())
            .filter(|kind| subset & (1 << kind) != 0)
            .collect();
        let (from, to) = (u64::from(subset), u64::from(subset) * 3);
        // The server answers an EVM page the Fuel client can't read; only the
        // query it was sent matters here.
        let _ = runtime.block_on(client.get_event_items(
            EventItemsQuery {
                from_block: from as i64,
                to_block: Some(to as i64),
                registration_indexes: selected.iter().map(|&index| index as i64).collect(),
                client_filtered_contracts: None,
            },
            &address_set,
        ));
        let query: Value = serde_json::from_str(server.take_queries().last().unwrap()).unwrap();
        let requested = |table: &str| -> BTreeSet<String> {
            query["field_selection"][table]
                .as_array()
                .unwrap()
                .iter()
                .map(|field| field.as_str().unwrap().to_string())
                .collect()
        };
        let (receipt, block) = (requested("receipt"), requested("block"));
        let needed = selected
            .iter()
            .flat_map(|&index| fuel_columns_read(KINDS[index]).iter())
            .chain(&[
                "receipt_index",
                "receipt_type",
                "root_contract_id",
                "tx_id",
                "block_height",
            ]);
        for column in needed {
            if !receipt.contains(*column) {
                missing.push(format!("subset {subset:05b}: receipt.{column}"));
            }
        }
        for column in ["id", "height", "time"] {
            if !block.contains(column) {
                missing.push(format!("subset {subset:05b}: block.{column}"));
            }
        }
        if (query["from_block"].as_u64(), query["to_block"].as_u64()) != (Some(from), Some(to + 1))
        {
            missing.push(format!("subset {subset:05b}: range {query}"));
        }
    }
    assert_eq!(missing, Vec::<String>::new());
}

// ---------------------------------------------------------------------------
// F2 (counterexample): HyperFuel's archive height is an i64 where -1 means
// none. Any other negative passes through as a height, which the source
// manager saturates to u32::MAX: the chain reads as being at the last block
// a u32 holds. EVM's decoder refuses the same value.
// ---------------------------------------------------------------------------

fn empty_ipc_file() -> Vec<u8> {
    let schema = arrow::datatypes::Schema::empty();
    let mut out = Vec::new();
    let mut writer = arrow::ipc::writer::FileWriter::try_new(&mut out, &schema).unwrap();
    writer.finish().unwrap();
    drop(writer);
    out
}

fn fuel_page_body(archive_height: i64, next_block: u64) -> Vec<u8> {
    let empty = empty_ipc_file();
    let mut message = capnp::message::Builder::new_default();
    {
        let mut response = message
            .init_root::<hyperfuel_net_types::hyperfuel_net_types_capnp::query_response::Builder>(
        );
        response.set_archive_height(archive_height);
        response.set_next_block(next_block);
        let mut data = response.init_data();
        data.set_blocks(&empty);
        data.set_transactions(&empty);
        data.set_receipts(&empty);
        data.set_inputs(&empty);
        data.set_outputs(&empty);
    }
    let mut out = Vec::new();
    capnp::serialize_packed::write_message(&mut out, &message).unwrap();
    out
}

fn fuel_known_height(archive_height: i64) -> Option<u32> {
    let buffer = fuel_buffer(vec![fuel_registration(0, FuelEventKind::Mint)]);
    let store = fuel_store(&[("C", &[])]);
    let server = MockHyperSyncServer::new(Some(100), None).unwrap();
    server.serve_fixed_body(fuel_page_body(archive_height, 3));
    let source = hyper_sync_source("fuel", server.url(), &buffer);
    runtime()
        .block_on(fetch(
            &source,
            events_query(1, Some(2), vec![0]),
            &set_of(&store, &["C"]),
        ))
        .page()
        .known_height
}

#[test]
fn f2_a_fuel_archive_height_reads_as_the_servers_height_or_none() {
    assert_eq!(
        [
            fuel_known_height(-1),
            fuel_known_height(0),
            fuel_known_height(42)
        ],
        [None, Some(0), Some(42)]
    );
}

#[test]
#[ignore = "counterexample: a HyperFuel archive height of -2 reads as a known height of u32::MAX"]
fn f2_a_negative_fuel_archive_height_is_no_height() {
    assert_eq!(fuel_known_height(-2), None);
}

// ---------------------------------------------------------------------------
// R1: a 429's reset window becomes the wait in milliseconds, `reset * 1000`,
// one second without a header. Holds up to `u64::MAX / 1000`; past it the
// multiplication overflows (a panic in debug builds, a wrap to a few hundred
// milliseconds in release). The same expression sits in the Fuel and SVM
// clients.
// ---------------------------------------------------------------------------

fn reset_ms_of(reset_secs: Option<u64>) -> std::thread::Result<Option<u64>> {
    std::panic::catch_unwind(|| {
        match crate::sources::evm_hypersync::rate_limited(&hypersync_client::RateLimitInfo {
            reset_secs,
            ..Default::default()
        }) {
            ClientError::RateLimited { reset_ms } => Some(reset_ms),
            ClientError::BehindHead { .. }
            | ClientError::MissingFields(_)
            | ClientError::Other(_) => None,
        }
    })
}

proptest! {
    #[test]
    fn r1_a_reset_window_is_its_milliseconds(reset in proptest::option::of(0..=u64::MAX / 1000)) {
        prop_assert_eq!(
            reset_ms_of(reset).ok().flatten(),
            Some(reset.unwrap_or(1) * 1000)
        );
    }
}

#[test]
#[ignore = "counterexample: a reset window past u64::MAX / 1000 seconds overflows reset * 1000"]
fn r1_a_reset_window_past_the_millisecond_range_saturates() {
    assert_eq!(
        reset_ms_of(Some(u64::MAX / 1000 + 1)).ok().flatten(),
        Some(u64::MAX)
    );
}

// ---------------------------------------------------------------------------
// H1: `read_ipc_file` reads back exactly the batches written, compressed or
// not, null cells included.
// H2: it never panics on a corrupted uncompressed file: every length it
// slices by is checked first (`slice_ipc_block`, the footer bounds).
// ---------------------------------------------------------------------------

/// Both columns nullable, as HyperSync declares them.
fn batch_of(rows: &[(Option<u64>, Option<Vec<u8>>)]) -> RecordBatch {
    RecordBatch::try_from_iter_with_nullable([
        (
            "block_number",
            Arc::new(UInt64Array::from(
                rows.iter().map(|(number, _)| *number).collect::<Vec<_>>(),
            )) as ArrayRef,
            true,
        ),
        (
            "data",
            Arc::new(BinaryArray::from(
                rows.iter()
                    .map(|(_, data)| data.as_deref())
                    .collect::<Vec<_>>(),
            )) as ArrayRef,
            true,
        ),
    ])
    .unwrap()
}

fn ipc_file_of(batches: &[RecordBatch], compressed: bool) -> Vec<u8> {
    let schema = batch_of(&[]).schema();
    let options = arrow::ipc::writer::IpcWriteOptions::default()
        .try_with_compression(compressed.then_some(arrow::ipc::CompressionType::ZSTD))
        .unwrap();
    let mut out = Vec::new();
    let mut writer =
        arrow::ipc::writer::FileWriter::try_new_with_options(&mut out, &schema, options).unwrap();
    for batch in batches {
        writer.write(batch).unwrap();
    }
    writer.finish().unwrap();
    drop(writer);
    out
}

fn rows_strategy() -> impl Strategy<Value = Vec<(Option<u64>, Option<Vec<u8>>)>> {
    proptest::collection::vec(
        (
            proptest::option::of(any::<u64>()),
            proptest::option::of(proptest::collection::vec(any::<u8>(), 0..24)),
        ),
        1..20,
    )
}

proptest! {
    #[test]
    fn h1_an_ipc_file_reads_back_its_batches(
        batches in proptest::collection::vec(rows_strategy(), 0..4),
        compressed in any::<bool>(),
    ) {
        let batches: Vec<RecordBatch> = batches.iter().map(|rows| batch_of(rows)).collect();
        let read = read_ipc_file(&Buffer::from_vec(ipc_file_of(&batches, compressed))).unwrap();
        prop_assert_eq!(read, batches);
    }

}

/// Every single-byte edit of a one-row uncompressed file, by position and
/// value, that makes `read_ipc_file` panic.
fn panicking_single_byte_edits() -> Vec<(usize, u8)> {
    let valid = ipc_file_of(&[batch_of(&[(None, None)])], false);
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let mut panicking = Vec::new();
    for position in 0..valid.len() {
        for value in 0..=u8::MAX {
            let mut file = valid.clone();
            file[position] = value;
            let read = std::panic::catch_unwind(|| read_ipc_file(&Buffer::from_vec(file)).is_ok());
            if read.is_err() {
                panicking.push((position, value));
            }
        }
    }
    std::panic::set_hook(hook);
    panicking
}

#[test]
#[ignore = "counterexample: one corrupted byte of a validity-buffer length makes arrow panic in read_ipc_file"]
fn h2_a_corrupted_ipc_file_is_an_error_not_a_panic() {
    let panicking = panicking_single_byte_edits();
    assert_eq!(
        (panicking.len(), panicking.first()),
        (0, None),
        "of {} panicking edits",
        panicking.len()
    );
}

// ---------------------------------------------------------------------------
// H3: a reply's status decides it alone: 413 is too large, 429 rate limited
// with the headers read as numbers (the limit as the first of a
// comma-separated list), any other success a page, any other failure an
// error. H4: a request goes to the base url's path with the endpoint
// appended once, a trailing slash or not, its query string kept.
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
enum Classified {
    Success,
    RateLimited {
        limit: Option<u64>,
        remaining: Option<u64>,
        reset_secs: Option<u64>,
        cost: Option<u64>,
    },
    PayloadTooLarge,
    Error,
}

fn number_header(value: Option<&String>) -> Option<u64> {
    value?.trim().parse().ok()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn h3_a_reply_is_classified_by_its_status(
        status in prop::sample::select(vec![200u16, 204, 400, 404, 413, 429, 500, 503]),
        limit in proptest::option::of(
            prop_oneof!["[0-9]{1,6}", "[0-9]{1,6}, [0-9]{1,6};w=[0-9]{1,3}", " ?[a-z0-9]{0,4}"]
        ),
        remaining in proptest::option::of("[0-9]{1,6}| ?[0-9]{1,6} ?|x"),
        reset in proptest::option::of("[0-9]{1,6}| ?[0-9]{1,6} ?|-1"),
        cost in proptest::option::of("[0-9]{1,3}|"),
    ) {
        let server = MockHyperSyncServer::new(None, None).unwrap();
        let mut headers = serde_json::Map::new();
        for (name, value) in [
            ("x-ratelimit-limit", &limit),
            ("x-ratelimit-remaining", &remaining),
            ("x-ratelimit-reset", &reset),
            ("x-ratelimit-cost", &cost),
        ] {
            if let Some(value) = value {
                headers.insert(name.to_string(), Value::String(value.clone()));
            }
        }
        server
            .push_response(json!({"status": status, "headers": headers, "body": "b"}).to_string())
            .unwrap();
        let client = HttpClient::new(
            &server.url(),
            None,
            "test".to_string(),
            HttpVersion::Http1,
            std::time::Duration::from_secs(5),
        )
        .unwrap();
        let classified = runtime().block_on(async {
            let response = client
                .request(Method::POST, &["query", "arrow-ipc"])
                .unwrap()
                .send()
                .await
                .unwrap();
            match classify_reply(response).await {
                Ok(Reply::Success(_)) => Classified::Success,
                Ok(Reply::PayloadTooLarge) => Classified::PayloadTooLarge,
                Ok(Reply::RateLimited(info)) => Classified::RateLimited {
                    limit: info.limit,
                    remaining: info.remaining,
                    reset_secs: info.reset_secs,
                    cost: info.cost,
                },
                Err(_) => Classified::Error,
            }
        });
        let expected = match status {
            413 => Classified::PayloadTooLarge,
            429 => Classified::RateLimited {
                limit: limit
                    .as_ref()
                    .and_then(|limit| limit.split(',').next()?.trim().parse().ok()),
                remaining: number_header(remaining.as_ref()),
                reset_secs: number_header(reset.as_ref()),
                cost: number_header(cost.as_ref()),
            },
            200..=299 => Classified::Success,
            _ => Classified::Error,
        };
        prop_assert_eq!(classified, expected);
    }

    #[test]
    fn h4_an_endpoint_is_appended_to_the_base_path_once(
        segments in proptest::collection::vec("[a-z0-9]{1,5}", 0..3),
        trailing_slash in any::<bool>(),
        query in proptest::option::of("[a-z]{1,4}=[a-z0-9]{1,4}"),
        endpoint in proptest::collection::vec("[a-z]{1,6}", 1..4),
    ) {
        let mut base = format!("http://host/{}", segments.join("/"));
        if trailing_slash && !segments.is_empty() {
            base.push('/');
        }
        if let Some(query) = &query {
            base.push('?');
            base.push_str(query);
        }
        let client = HttpClient::new(
            &base,
            None,
            "test".to_string(),
            HttpVersion::Http1,
            std::time::Duration::from_secs(5),
        )
        .unwrap();
        let endpoint: Vec<&str> = endpoint.iter().map(String::as_str).collect();
        let url = client
            .request(Method::GET, &endpoint)
            .unwrap()
            .build()
            .unwrap()
            .url()
            .clone();
        let path: Vec<&str> = segments.iter().map(String::as_str).chain(endpoint).collect();
        prop_assert_eq!(
            (url.path().to_string(), url.query().map(str::to_string)),
            (format!("/{}", path.join("/")), query)
        );
    }
}

// ---------------------------------------------------------------------------
// S1: `simulate` keys each event as a real source would key a log: by its
// block and a logIndex unique on the chain. An omitted logIndex takes the
// auto cursor, which stays past every index handed out, so it never collides;
// only an explicit (block, logIndex) given twice fails the run. A page holds
// exactly the events of its range in key order, two adjacent pages hold
// what one page over both holds, and the page reports its whole range as
// fetched. Checked against a model of the cursor.
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct SimulatedItem {
    log_index: Option<u64>,
    block: Option<u64>,
}

/// The keys the items land on, or `None` when two resolve to one key.
fn model_keys(items: &[SimulatedItem]) -> Option<BTreeSet<(u64, u64)>> {
    let (mut current, mut next) = (1u64, Some(0u64));
    let mut keys = BTreeSet::new();
    for item in items {
        let log_index = match item.log_index {
            Some(given) => {
                if next.is_some_and(|next| given >= next) {
                    next = given.checked_add(1);
                }
                given
            }
            None => {
                let auto = next?;
                next = auto.checked_add(1);
                auto
            }
        };
        current = item.block.unwrap_or(current);
        if !keys.insert((current, log_index)) {
            return None;
        }
    }
    Some(keys)
}

fn simulate_source(items: &[SimulatedItem]) -> Result<(SimulateSource, ChainBuffer), String> {
    let store = evm_store(&[("C", &[])]);
    let registrations = vec![wildcard_event(1)];
    let names = registration_names(&RegistrationsInput::Evm {
        registrations: vec![wildcard_event(1)],
    });
    let buffer = evm_buffer(registrations, &store, false);
    let items_json: Vec<Value> = items
        .iter()
        .map(|item| {
            let mut object = json!({"contract": "C", "event": "E"});
            if let Some(log_index) = item.log_index {
                object["logIndex"] = json!(log_index);
            }
            if let Some(block) = item.block {
                object["block"] = json!({"number": block});
            }
            object
        })
        .collect();
    let chain = SimulateChain {
        chain_id: 1,
        items_json: Value::Array(items_json).to_string(),
        first_block: 1,
        end_block: None,
        chain_count: 1,
        contracts: vec![DeclaredContract {
            name: "C".to_string(),
            first_address: None,
            events: vec![DeclaredEvent {
                name: "E".to_string(),
                account_slots: vec![],
            }],
        }],
        registrations: names,
    };
    SimulateSource::new(&chain, &buffer).map(|source| (source, buffer))
}

/// The event keys of the page `[from, to]` and the range it reports.
fn simulated_page(source: &SimulateSource, from: u32, to: u32) -> (Vec<(u64, u64)>, u32, u32) {
    let store = evm_store(&[("C", &[])]);
    let answer = futures_util::FutureExt::now_or_never(DataSource::get_items(
        source,
        events_query(from, Some(to), vec![0]),
        set_of(&store, &["C"]),
    ))
    .unwrap()
    .unwrap();
    let ItemsAnswer::Fetched {
        page,
        latest_fetched_block_number,
        known_height,
        ..
    } = answer
    else {
        panic!("simulate failed a page");
    };
    let keys = page
        .take()
        .events
        .rows_in_block_range(0, LAST_BLOCK)
        .map(|row| (row.block_number(), u64::from(row.position())))
        .collect();
    (keys, latest_fetched_block_number, known_height.unwrap())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn s1_simulated_events_are_keyed_and_paged_like_a_real_source(
        items in proptest::collection::vec(
            (proptest::option::of(0u64..6), proptest::option::of(1u64..5))
                .prop_map(|(log_index, block)| SimulatedItem { log_index, block }),
            0..8,
        ),
        split in 1u32..5,
    ) {
        let model = model_keys(&items);
        let source = simulate_source(&items);
        match (model, source) {
            (None, Err(message)) => prop_assert!(message.contains("both resolve"), "{}", message),
            (Some(keys), Ok((source, _buffer))) => {
                let end = source.end_block() as u32;
                let whole = simulated_page(&source, 0, end);
                prop_assert_eq!(
                    &whole,
                    &(keys.into_iter().collect::<Vec<_>>(), end, end.max(1))
                );
                let split = split.min(end);
                let (mut below, _, _) = simulated_page(&source, 0, split.saturating_sub(1));
                if split == 0 {
                    below.clear();
                }
                let (above, _, _) = simulated_page(&source, split, end);
                below.extend(above);
                prop_assert_eq!(below, whole.0);
            }
            (model, source) => prop_assert!(
                false,
                "model {:?}, simulate {:?}",
                model,
                source.map(|_| ())
            ),
        }
    }
}

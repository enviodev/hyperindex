//! The RPC source as the fetch loop asks it for a page, against a local
//! JSON-RPC server: the requests it makes, and what each answer means for the
//! caller.

use serde_json::{Value, json};

use crate::address_store::test_support::{evm_store, set_of};
use crate::address_store::{AddressSet, AddressStore};
use crate::chain_buffer::page::Page;
use crate::chain_buffer::walk::Item;
use crate::ecosystems::evm::fields::EvmBlockField;
use crate::ecosystems::evm::log_filter::LogFilter;
use crate::ecosystems::evm::log_filter::test_support::{topic0, topics};
use crate::ecosystems::evm::registration::{OnEventRegistrationInput, ParamCell, ParamMeta};
use crate::sources::failure::SourceFailure;
use crate::sources::source::{ItemsQuery, RpcSyncOptions, Source};
use crate::sources::testing::chain_sources::{
    Fetched, HEADERS, SPARSE, block_handlers, blocks_query, default_sync_options, events_query,
    evm_block_handler_buffer, evm_buffer, fetch, row_count, rpc_source,
};
use crate::sources::testing::mock_rpc_server::{Expectation, MockRpcServer, Reply, expect};

fn hex(number: u64) -> String {
    format!("0x{number:x}")
}

fn block_hash(number: u64) -> String {
    format!("0x{:b>64}", format!("{number:x}"))
}

/// What config.yaml leaves an RPC source at, the request timeout aside.
fn timing_out_after(query_timeout_millis: u32) -> RpcSyncOptions {
    RpcSyncOptions {
        query_timeout_millis: Some(query_timeout_millis),
        ..default_sync_options()
    }
}

mod block_handlers {
    use super::*;

    const MINER: &str = "0x000000000000000000000000000000000000beef";

    fn rpc_block(number: u64) -> Value {
        json!({
            "number": hex(number),
            "timestamp": hex(1_700_000_000 + number),
            "hash": block_hash(number),
            "parentHash": block_hash(number - 1),
            "miner": MINER,
        })
    }

    fn block_read(number: u64) -> Expectation {
        expect("eth_getBlockByNumber", Reply::Result(rpc_block(number)))
            .params(json!([hex(number), false]))
    }

    fn source_at(server: &MockRpcServer) -> Source {
        rpc_source(
            server.url(),
            &evm_block_handler_buffer(block_handlers()),
            RpcSyncOptions {
                initial_block_interval: Some(100),
                interval_ceiling: Some(100),
                backoff_millis: Some(1),
                query_timeout_millis: Some(1_000),
                ..default_sync_options()
            },
            5_000,
        )
    }

    async fn fetch_blocks(server: &MockRpcServer, query: ItemsQuery) -> Fetched {
        fetch(&source_at(server), query, &set_of(&evm_store(&[]), &[])).await
    }

    // No log is asked for, and far below the head none of the blocks the
    // handler skips is read, the range's boundaries included. The fields each
    // block carries for its handler are EvmOnBlockFieldsRpcLive_test.
    #[tokio::test(flavor = "multi_thread")]
    async fn reads_the_blocks_the_handler_runs_on() {
        let server = MockRpcServer::new(vec![block_read(10), block_read(12)]);
        let fetched = fetch_blocks(&server, blocks_query(HEADERS, 10, Some(13), 1_000))
            .await
            .page();
        let buffer = evm_block_handler_buffer(block_handlers().into_iter().take(1).collect());
        buffer.merge_page(&fetched.page, 0, true);
        let routed: Vec<(u32, u64, bool)> = buffer
            .build_items_for_test(10, u64::from(fetched.latest_fetched_block_number))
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
        server.verify();
        assert_eq!(routed, vec![(HEADERS, 10, false), (HEADERS, 12, false)]);
    }

    // A final range needs no reorg observation, so a page holding no handler
    // block makes no request and answers up to the next block a handler runs
    // on.
    #[tokio::test(flavor = "multi_thread")]
    async fn reads_nothing_up_to_the_next_handler_block_in_a_final_range() {
        let server = MockRpcServer::new(vec![]);
        let fetched = fetch_blocks(&server, blocks_query(SPARSE, 11, Some(20_000), 20_000)).await;
        server.verify();
        assert_eq!(fetched.latest_fetched_block(), Ok(5009));
    }

    // Every block that can still be reorged is the page's reorg observation, so
    // it is read even with no handler block on it. The range's first block is
    // below them, where no reorg reaches, so it is not.
    #[tokio::test(flavor = "multi_thread")]
    async fn still_reads_the_reorgable_blocks_of_a_range() {
        let server = MockRpcServer::new((100..=110).map(block_read).collect());
        let fetched = fetch_blocks(
            &server,
            ItemsQuery {
                reorgable_from: Some(100),
                ..blocks_query(SPARSE, 11, Some(20_000), 20_000)
            },
        )
        .await;
        server.verify();
        assert_eq!(fetched.latest_fetched_block(), Ok(110));
    }
}

mod event_pages {
    use super::*;

    const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const CONTRACT: &str = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    /// The backoff config.yaml leaves an RPC source at.
    const DEFAULT_BACKOFF_MILLIS: u32 = 2_000;
    const READS_BEHIND_THE_LOGS_FAILED: &str = "Failed reading the blocks, transactions or head \
                                                block re-checks behind the range's logs. Will \
                                                retry the block range.";

    fn param(name: &str, abi_type: &str, indexed: bool) -> ParamMeta {
        ParamMeta {
            name: name.to_string(),
            abi_type: abi_type.to_string(),
            indexed,
            components: None,
        }
    }

    /// ERC20's Transfer at registration index 3, routed by the contract's
    /// address.
    fn transfer() -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            index: 3,
            sighash: Some(TRANSFER.to_string()),
            topic_count: 3,
            event_name: "Transfer".to_string(),
            contract_name: "ERC20".to_string(),
            is_wildcard: false,
            depends_on_addresses: true,
            start_block: None,
            params: vec![
                param("from", "address", true),
                param("to", "address", true),
                param("value", "uint256", false),
            ],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: [topic0(TRANSFER)].into(),
            block_fields: vec![],
            transaction_fields: vec![],
        }
    }

    fn transfer_reading_gas_used() -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            block_fields: vec![EvmBlockField::GasUsed],
            ..transfer()
        }
    }

    /// The chain's address index, holding the one ERC20 address these logs
    /// are emitted from.
    fn store() -> AddressStore {
        evm_store(&[("ERC20", &[CONTRACT])])
    }

    fn source_at(
        server: &MockRpcServer,
        registration: OnEventRegistrationInput,
        store: &AddressStore,
        sync_config: RpcSyncOptions,
    ) -> Source {
        rpc_source(
            server.url(),
            &evm_buffer(vec![registration], store, false),
            sync_config,
            5_000,
        )
    }

    /// The page for registration `index`'s events in `[from_block,
    /// to_block]`, far below the head.
    async fn fetch_events(
        source: &Source,
        index: u32,
        from_block: u32,
        to_block: u32,
        address_set: &AddressSet,
    ) -> Fetched {
        fetch(
            source,
            ItemsQuery {
                known_height: to_block + 1_000,
                ..events_query(from_block, Some(to_block), vec![index])
            },
            address_set,
        )
        .await
    }

    /// A decoded log as its item reports it: block, transaction and log
    /// index, registration, emitter and params.
    type EvmLog = (u64, u32, u64, u32, String, Vec<ParamCell>);

    /// The logs `page` holds, matched and decoded as a batch would.
    fn evm_logs_of(page: &Page, registration: OnEventRegistrationInput) -> Vec<EvmLog> {
        let buffer = evm_buffer(vec![registration], &store(), false);
        buffer.merge_page(page, 0, true);
        buffer
            .build_items_for_test(0, u64::MAX)
            .into_iter()
            .map(|item| {
                let Item::EvmLog {
                    block_number,
                    log_index,
                    transaction_index,
                    registration,
                    src_address,
                    params,
                } = item
                else {
                    panic!("expected a log item")
                };
                (
                    block_number,
                    transaction_index,
                    log_index,
                    registration,
                    src_address,
                    params.cells,
                )
            })
            .collect()
    }

    fn rpc_log(block_number: u64, transaction_hash: String, transaction_index: u64) -> Value {
        json!({
            "address": CONTRACT,
            "topics": [
                TRANSFER,
                "0x0000000000000000000000000000000000000000000000000000000000000001",
                "0x0000000000000000000000000000000000000000000000000000000000000002",
            ],
            "data": "0x00000000000000000000000000000000000000000000000000000000000003e8",
            "blockNumber": hex(block_number),
            "transactionHash": transaction_hash,
            "transactionIndex": hex(transaction_index),
            "blockHash": "0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0",
            "logIndex": "0x2",
            "removed": false,
        })
    }

    /// One log per block, so a page over the range plans one block read per
    /// log.
    fn logs_across_blocks(first_block: u64, count: u64) -> Value {
        Value::Array(
            (0..count)
                .map(|offset| rpc_log(first_block + offset, format!("0x{offset:a>64}"), 1))
                .collect(),
        )
    }

    fn rpc_block(number: &str) -> Value {
        json!({
            "number": number,
            "timestamp": "0x1",
            "gasUsed": "0x5208",
            "hash": format!("0x{}", "b1".repeat(32)),
            "parentHash": format!("0x{}", "b0".repeat(32)),
        })
    }

    /// A block read answered with the block it asked for.
    fn block_answer() -> Reply {
        Reply::dynamic(|request| Reply::Result(rpc_block(&request.first_param())))
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn decodes_event_params_and_parses_hex_log_fields() {
        let server = MockRpcServer::new(vec![
            expect(
                "eth_getLogs",
                Reply::Result(json!([rpc_log(100, format!("0x{}", "ab".repeat(32)), 1)])),
            )
            .params(json!([{
                "fromBlock": "0x64",
                "toBlock": "0x64",
                "topics": [[TRANSFER]],
                "address": [CONTRACT],
            }])),
        ]);
        let store = store();
        let source = source_at(&server, transfer(), &store, default_sync_options());
        let fetched = fetch_events(&source, 3, 100, 100, &set_of(&store, &["ERC20"]))
            .await
            .page();
        server.verify();
        assert_eq!(
            (
                fetched.latest_fetched_block_number,
                evm_logs_of(&fetched.page, transfer())
            ),
            (
                100,
                vec![(
                    100,
                    1,
                    2,
                    3,
                    CONTRACT.to_string(),
                    vec![
                        ParamCell::Text("0x0000000000000000000000000000000000000001".into()),
                        ParamCell::Text("0x0000000000000000000000000000000000000002".into()),
                        ParamCell::Text("1000".into()),
                    ]
                )]
            )
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn drops_items_when_no_registered_signature_matches() {
        let server = MockRpcServer::new(vec![expect(
            "eth_getLogs",
            Reply::Result(json!([{
                "address": CONTRACT,
                "topics": ["0x0000000000000000000000000000000000000000000000000000000000000009"],
                "data": "0x",
                "blockNumber": "0x1",
                "transactionHash": format!("0x{}", "ab".repeat(32)),
                "transactionIndex": "0x0",
                "blockHash": format!("0x{}", "b0".repeat(32)),
                "logIndex": "0x0",
                "removed": false,
            }])),
        )
        .params(json!([{
            "fromBlock": "0x1",
            "toBlock": "0x1",
            "topics": [[TRANSFER]],
            "address": [CONTRACT],
        }]))]);
        let store = store();
        let source = source_at(&server, transfer(), &store, default_sync_options());
        let fetched = fetch_events(&source, 3, 1, 1, &set_of(&store, &["ERC20"]))
            .await
            .page();
        server.verify();
        assert_eq!(evm_logs_of(&fetched.page, transfer()), vec![]);
    }

    // A provider's range limit comes back as a value, not an exception: the
    // narrower range to retry is the point of the call, not a failure of it.
    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_classified_provider_error_as_a_retry_decision() {
        let server = MockRpcServer::new(vec![
            expect(
                "eth_getLogs",
                Reply::error(-32005, "eth_getLogs is limited to a 1000 blocks range"),
            )
            .params(json!([{"fromBlock": "0x0", "toBlock": "0x1388", "topics": [[TRANSFER]]}])),
        ]);
        let wildcard = OnEventRegistrationInput {
            index: 0,
            topic_count: 1,
            is_wildcard: true,
            depends_on_addresses: false,
            params: vec![],
            ..transfer()
        };
        let store = store();
        let source = source_at(&server, wildcard, &store, default_sync_options());
        let fetched = fetch_events(&source, 0, 0, 5_000, &set_of(&store, &[])).await;
        server.verify();
        assert_eq!(
            fetched.latest_fetched_block(),
            Err(SourceFailure::NarrowRange {
                to_block: 999,
                attempted_to_block: 5_000,
            })
        );
    }

    // queryTimeoutMillis is documented as how long to wait before cancelling
    // an RPC request, so it bounds each read rather than the page. How long the
    // page takes follows from how many reads its logs imply, which is the one
    // thing narrowing the block range cannot fix. A source runs its reads
    // concurrently, so the block read waiting on the logs is what makes the
    // page outlast one request's timeout here.
    #[tokio::test(flavor = "multi_thread")]
    async fn reads_a_page_whose_reads_together_outlast_one_requests_timeout() {
        // Each comfortably inside the timeout on its own; one after the other,
        // so together they run well past it.
        let server = MockRpcServer::new(vec![
            expect(
                "eth_getLogs",
                Reply::delayed(250, Reply::Result(logs_across_blocks(100, 1))),
            ),
            expect("eth_getBlockByNumber", Reply::delayed(250, block_answer())),
        ]);
        let store = store();
        let source = source_at(
            &server,
            transfer_reading_gas_used(),
            &store,
            timing_out_after(400),
        );
        let fetched = fetch_events(&source, 3, 100, 100, &set_of(&store, &["ERC20"]))
            .await
            .page();
        server.verify();
        assert_eq!(
            (
                fetched.latest_fetched_block_number,
                evm_logs_of(&fetched.page, transfer_reading_gas_used()).len()
            ),
            (100, 1)
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn backs_off_when_one_read_outlasts_the_timeout_on_its_own() {
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", Reply::Result(logs_across_blocks(100, 1))),
            expect(
                "eth_getBlockByNumber",
                Reply::delayed(900, Reply::Result(rpc_block("0x64"))),
            ),
        ]);
        let store = store();
        let source = source_at(
            &server,
            transfer_reading_gas_used(),
            &store,
            timing_out_after(300),
        );
        let fetched = fetch_events(&source, 3, 100, 100, &set_of(&store, &["ERC20"])).await;
        server.verify();
        assert_eq!(
            fetched.latest_fetched_block(),
            Err(SourceFailure::Backoff {
                message: READS_BEHIND_THE_LOGS_FAILED.to_string(),
                backoff_millis: Some(DEFAULT_BACKOFF_MILLIS),
                cause: Some("eth_getBlockByNumber took longer than 300ms".to_string()),
            })
        );
    }

    // https://github.com/enviodev/hyperindex/issues/1669
    #[tokio::test(flavor = "multi_thread")]
    async fn waits_as_long_as_a_provider_throttling_a_read_behind_the_logs_asks() {
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", Reply::Result(logs_across_blocks(100, 1))),
            expect(
                "eth_getBlockByNumber",
                Reply::Raw {
                    status: 429,
                    headers: vec![("Retry-After".to_string(), "3".to_string())],
                    body: "Too Many Requests".to_string(),
                },
            ),
        ]);
        let store = store();
        let source = source_at(
            &server,
            transfer_reading_gas_used(),
            &store,
            default_sync_options(),
        );
        let fetched = fetch_events(&source, 3, 100, 109, &set_of(&store, &["ERC20"])).await;
        server.verify();
        assert_eq!(
            match fetched.latest_fetched_block() {
                Err(SourceFailure::Backoff { backoff_millis, .. }) => backoff_millis,
                _ => None,
            },
            Some(3_000)
        );
    }

    // The logs came back, so the range was fine; what failed is one block read
    // behind them, which no narrower range would have avoided. The page waits
    // out the configured backoff and the next attempt asks the same range.
    #[tokio::test(flavor = "multi_thread")]
    async fn leaves_the_block_range_alone_when_a_read_behind_the_logs_fails() {
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", Reply::Result(logs_across_blocks(100, 1))),
            expect(
                "eth_getBlockByNumber",
                Reply::delayed(900, Reply::Result(rpc_block("0x64"))),
            ),
            expect("eth_getLogs", Reply::Result(logs_across_blocks(100, 1))).phase(1),
            expect("eth_getBlockByNumber", Reply::Result(rpc_block("0x64"))).phase(1),
        ]);
        let store = store();
        let source = source_at(
            &server,
            transfer_reading_gas_used(),
            &store,
            timing_out_after(300),
        );
        let address_set = set_of(&store, &["ERC20"]);
        let failed = fetch_events(&source, 3, 100, 109, &address_set).await;
        let retried = fetch_events(&source, 3, 100, 109, &address_set).await;
        server.verify();
        assert_eq!(
            (
                failed.latest_fetched_block(),
                retried.latest_fetched_block()
            ),
            (
                Err(SourceFailure::Backoff {
                    message: READS_BEHIND_THE_LOGS_FAILED.to_string(),
                    backoff_millis: Some(DEFAULT_BACKOFF_MILLIS),
                    cause: Some("eth_getBlockByNumber took longer than 300ms".to_string()),
                }),
                Ok(109)
            )
        );
    }

    // How many requests a page makes follows from how many logs the range
    // holds, which no block interval bounds: a selection over ten blocks plans
    // ten block reads at once. The client is what keeps that burst from
    // reaching the provider all at once. A source holds the client's default
    // limit, which config.yaml has no setting for. Each read is answered long
    // after the next could arrive, so the peak the server sees is the client's
    // own count of what it holds open.
    #[tokio::test(flavor = "multi_thread")]
    async fn holds_the_block_reads_a_page_fans_out_to_at_the_request_limit() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        const LIMIT: usize =
            crate::sources::evm_rpc::client::JsonRpcClient::default_max_concurrent_requests();
        let block_count = LIMIT + 10;
        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let answer = {
            let (in_flight, peak) = (in_flight.clone(), peak.clone());
            Reply::dynamic(move |request| {
                let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                let (in_flight, block) = (in_flight.clone(), request.first_param());
                Reply::delayed(
                    1_000,
                    Reply::dynamic(move |_| {
                        in_flight.fetch_sub(1, Ordering::SeqCst);
                        Reply::Result(rpc_block(&block))
                    }),
                )
            })
        };
        let server = MockRpcServer::new(vec![
            expect(
                "eth_getLogs",
                Reply::Result(logs_across_blocks(100, u64::try_from(block_count).unwrap())),
            ),
            expect("eth_getBlockByNumber", answer).times(block_count),
        ]);
        let store = store();
        let source = source_at(
            &server,
            transfer_reading_gas_used(),
            &store,
            default_sync_options(),
        );
        let last_block = 100 + u32::try_from(block_count).unwrap() - 1;
        let fetched = fetch_events(&source, 3, 100, last_block, &set_of(&store, &["ERC20"]))
            .await
            .page();
        server.verify();
        assert_eq!(
            (
                fetched.latest_fetched_block_number,
                evm_logs_of(&fetched.page, transfer_reading_gas_used()).len(),
                peak.load(Ordering::SeqCst)
            ),
            (last_block, block_count, LIMIT)
        );
    }

    /// The `toBlock` of each eth_getLogs request the server received, in
    /// order.
    fn logs_to_blocks(server: &MockRpcServer) -> Vec<u32> {
        server
            .params_of("eth_getLogs")
            .iter()
            .map(|params| {
                let to_block = params[0]["toBlock"].as_str().unwrap();
                u32::from_str_radix(to_block.trim_start_matches("0x"), 16).unwrap()
            })
            .collect()
    }

    // The first range is too dense, the rest fit: the interval shrinks by the
    // default backoff of 0.8 once, then grows back by the default 500 blocks a
    // page.
    #[tokio::test(flavor = "multi_thread")]
    async fn regrows_the_partition_interval_after_a_density_shrink() {
        let server = MockRpcServer::new(vec![
            expect(
                "eth_getLogs",
                Reply::error(-32005, "More than 50000 logs returned"),
            ),
            expect("eth_getLogs", Reply::Result(json!([]))).phase(1),
            expect("eth_getLogs", Reply::Result(json!([]))).phase(2),
        ]);
        let store = store();
        let source = source_at(&server, transfer(), &store, default_sync_options());
        let address_set = set_of(&store, &["ERC20"]);
        for _ in 0..3 {
            fetch_events(&source, 3, 0, 1_000_000, &address_set).await;
        }
        server.verify();
        assert_eq!(logs_to_blocks(&server), vec![9_999, 7_999, 8_499]);
    }

    // Which message maps to which interval is classify.rs; this is the
    // classified message reaching the caller as the range to retry.
    #[tokio::test(flavor = "multi_thread")]
    async fn resizes_to_the_interval_a_providers_message_suggested() {
        let server = MockRpcServer::new(vec![expect(
            "eth_getLogs",
            Reply::error(
                -32000,
                "query exceeds max results 20000, retry with the range 6000000-6000509",
            ),
        )]);
        let store = store();
        let source = source_at(&server, transfer(), &store, default_sync_options());
        let fetched = fetch_events(&source, 3, 0, 1_000_000, &set_of(&store, &["ERC20"])).await;
        server.verify();
        assert_eq!(
            fetched.latest_fetched_block(),
            Err(SourceFailure::NarrowRange {
                to_block: 509,
                attempted_to_block: 9_999,
            })
        );
    }

    // One filter for the address-bound registration, one shared by the two
    // wildcards on topic0 alone, and one for the wildcard filtering a topic on
    // its contract's addresses, spelled as the store spells them. The
    // registration the partition doesn't select is asked for in none.
    #[tokio::test(flavor = "multi_thread")]
    async fn builds_one_logs_filter_per_shape_of_the_partitions_selection() {
        let sighash = |suffix: &str| format!("0x{}{suffix}", "00".repeat(31));
        let registration =
            |index: u32, contract: &str, is_wildcard: bool, topic1: Option<Vec<String>>| {
                OnEventRegistrationInput {
                    index: index.into(),
                    sighash: Some(sighash(&format!("0{}", index + 1))),
                    topic_count: 1,
                    contract_name: contract.to_string(),
                    is_wildcard,
                    depends_on_addresses: !is_wildcard || topic1.is_none(),
                    params: vec![],
                    joined_row_conditions: Default::default(),
                    referenced_contracts: Default::default(),
                    log_filters: [topics([
                        Some(vec![sighash(&format!("0{}", index + 1))]),
                        topic1,
                        Some(vec![]),
                        Some(vec![]),
                    ])]
                    .into(),
                    ..transfer()
                }
            };
        let registrations = vec![
            registration(0, "ERC20", false, Some(vec![])),
            registration(1, "WildcardA", true, Some(vec![])),
            registration(2, "WildcardB", true, Some(vec![])),
            registration(3, "ERC20", true, None),
            registration(4, "Excluded", true, Some(vec![])),
        ];
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", Reply::Result(json!([]))).times(3),
        ]);
        let store = evm_store(&[
            ("ERC20", &[CONTRACT]),
            ("WildcardA", &[]),
            ("WildcardB", &[]),
            ("Excluded", &[]),
        ]);
        let buffer = evm_buffer(registrations, &store, false);
        let source = rpc_source(server.url(), &buffer, default_sync_options(), 5_000);
        let fetched = fetch(
            &source,
            ItemsQuery {
                known_height: 1_100,
                ..events_query(0, Some(100), vec![0, 1, 2, 3])
            },
            &set_of(&store, &["ERC20"]),
        )
        .await
        .page();
        server.verify();
        let mut filters: Vec<Value> = server
            .params_of("eth_getLogs")
            .into_iter()
            .map(|params| params[0].clone())
            .collect();
        filters.sort_by_key(|filter| filter["topics"][0][0].to_string());
        let address_topic = format!("0x{:0>64}", CONTRACT.trim_start_matches("0x"));
        assert_eq!(
            (
                filters,
                row_count(&fetched.page, &buffer),
                fetched.latest_fetched_block_number
            ),
            (
                vec![
                    json!({"fromBlock": "0x0", "toBlock": "0x64", "address": [CONTRACT], "topics": [[sighash("01")]]}),
                    json!({"fromBlock": "0x0", "toBlock": "0x64", "topics": [[sighash("02"), sighash("03")]]}),
                    json!({"fromBlock": "0x0", "toBlock": "0x64", "topics": [[sighash("04")], [address_topic]]}),
                ],
                0,
                100
            )
        );
    }
}

/// A page whose handler selects block and transaction fields, at the head so
/// its block is read for the reorg check. What a handler reads off a served
/// page is RpcFieldSelectionServed_test.
mod field_selection {
    use super::*;
    use crate::chain_buffer::ChainBuffer;
    use crate::ecosystems::evm::fields::EvmTransactionField;
    use crate::sources::testing::chain_sources::FetchedPage;

    const TRANSFER: &str = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const CONTRACT: &str = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

    fn tx_hash() -> String {
        format!("0x{}", "ab".repeat(32))
    }

    fn transfer(
        block_fields: Vec<EvmBlockField>,
        transaction_fields: Vec<EvmTransactionField>,
    ) -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            index: 0,
            sighash: Some(TRANSFER.to_string()),
            topic_count: 1,
            event_name: "Transfer".to_string(),
            contract_name: "ERC20".to_string(),
            is_wildcard: false,
            depends_on_addresses: true,
            start_block: None,
            params: vec![],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: [topic0(TRANSFER)].into(),
            block_fields,
            transaction_fields,
        }
    }

    fn logs() -> Reply {
        Reply::Result(json!([{
            "address": CONTRACT,
            "topics": [TRANSFER],
            "data": "0x",
            "blockNumber": "0x64",
            "transactionHash": tx_hash(),
            "transactionIndex": "0x1",
            "blockHash": format!("0x{}", "b1".repeat(32)),
            "logIndex": "0x0",
            "removed": false,
        }]))
    }

    fn block() -> Value {
        json!({
            "number": "0x64",
            "timestamp": "0x5f5e100",
            "hash": format!("0x{}", "b1".repeat(32)),
            "parentHash": format!("0x{}", "b0".repeat(32)),
            "gasUsed": "0x2a",
        })
    }

    fn without(mut value: Value, field: &str) -> Value {
        value.as_object_mut().unwrap().remove(field);
        value
    }

    fn transaction() -> Value {
        json!({"hash": tx_hash(), "gas": "0x5208", "gasPrice": "0x7", "to": null})
    }

    /// The page for blocks `[100, 100]` with the head at 100, from a source
    /// over `buffer`.
    async fn fetch_at_head(server: &MockRpcServer, buffer: &ChainBuffer) -> Fetched {
        let store = evm_store(&[("ERC20", &[CONTRACT])]);
        let source = rpc_source(server.url(), buffer, default_sync_options(), 5_000);
        fetch(
            &source,
            events_query(100, Some(100), vec![0]),
            &set_of(&store, &["ERC20"]),
        )
        .await
    }

    /// What stopped the page of a fresh buffer over `registration`.
    async fn failure_of(
        expectations: Vec<Expectation>,
        registration: OnEventRegistrationInput,
    ) -> SourceFailure {
        let server = MockRpcServer::new(expectations);
        let buffer = evm_buffer(
            vec![registration],
            &evm_store(&[("ERC20", &[CONTRACT])]),
            false,
        );
        let fetched = fetch_at_head(&server, &buffer).await;
        server.verify();
        fetched.result.err().expect("the page should fail")
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_receipt_with_neither_effective_gas_price_nor_gas_price() {
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect("eth_getBlockByNumber", Reply::Result(block())),
                expect(
                    "eth_getTransactionReceipt",
                    Reply::Result(json!({"gasUsed": "0x5208"})),
                ),
                expect(
                    "eth_getTransactionByHash",
                    Reply::Result(json!({"hash": tx_hash()})),
                ),
            ],
            transfer(vec![], vec![EvmTransactionField::EffectiveGasPrice]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Unusable {
                message: "neither \"effectiveGasPrice\" nor \"gasPrice\" is present in the RPC \
                          response for the transaction. Remove \"effectiveGasPrice\" from the \
                          field selection, or index this chain via HyperSync."
                    .to_string(),
                block_number: Some(100)
            }
        );
    }

    // The block it happened on is what makes an unservable selection
    // diagnosable, so it names the block rather than the range's end.
    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_selected_field_the_provider_did_not_return() {
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect("eth_getBlockByNumber", Reply::Result(block())),
                expect(
                    "eth_getTransactionByHash",
                    Reply::Result(json!({"hash": tx_hash()})),
                ),
            ],
            transfer(vec![], vec![EvmTransactionField::Gas]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Unusable {
                message: "the RPC response is missing the selected transaction field: gas. \
                          Please double-check your RPC provider returns correct data."
                    .to_string(),
                block_number: Some(100)
            }
        );
    }

    // A garbled value and a response for the wrong block are both one node
    // answering badly, not a selection the chain cannot serve. Reporting them
    // as a field-selection failure disables the source for good, and on a
    // chain with a single RPC the indexer then stops, so they stay retryable.
    #[tokio::test(flavor = "multi_thread")]
    async fn retries_rather_than_disabling_the_source_on_a_value_it_cannot_decode() {
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect("eth_getBlockByNumber", Reply::Result(block())),
                expect(
                    "eth_getTransactionByHash",
                    Reply::Result(json!({"hash": tx_hash(), "gas": "not-hex"})),
                ),
            ],
            transfer(vec![], vec![EvmTransactionField::Gas]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Backoff {
                message: "The RPC gave an unusable answer while reading block 100: field \"gas\" \
                          value \"not-hex\": Invalid hex prefix. Hex string doesn't start with \
                          \"0x\". Value was: \"not-hex\". The provider may be load-balanced \
                          between nodes that answer inconsistently; indexing continues correctly \
                          once the query is retried."
                    .to_string(),
                backoff_millis: Some(100),
                cause: None
            }
        );
    }

    // A page that ends in a retry still made its requests, and the source's
    // metrics count them.
    #[tokio::test(flavor = "multi_thread")]
    async fn counts_the_requests_a_failed_page_made() {
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", logs()),
            expect("eth_getBlockByNumber", Reply::Result(block())),
            expect(
                "eth_getTransactionByHash",
                Reply::Result(json!({"hash": tx_hash(), "gas": "not-hex"})),
            ),
        ]);
        let buffer = evm_buffer(
            vec![transfer(vec![], vec![EvmTransactionField::Gas])],
            &evm_store(&[("ERC20", &[CONTRACT])]),
            false,
        );
        let fetched = fetch_at_head(&server, &buffer).await;
        server.verify();
        let mut methods = fetched.methods();
        methods.sort();
        assert_eq!(
            (fetched.result.is_err(), methods),
            (
                true,
                vec![
                    "eth_getBlockByNumber".to_string(),
                    "eth_getLogs".to_string(),
                    "eth_getTransactionByHash".to_string()
                ]
            )
        );
    }

    // Every fetched block is read for its reorg fields whether or not the user
    // selected them, so a response missing one says nothing about whether the
    // selection is servable: every EVM chain has a block hash.
    #[tokio::test(flavor = "multi_thread")]
    async fn retries_when_the_response_omits_a_field_only_the_reorg_check_needs() {
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect(
                    "eth_getBlockByNumber",
                    Reply::Result(without(block(), "hash")),
                ),
            ],
            transfer(vec![EvmBlockField::GasUsed], vec![]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Backoff {
                message: "The RPC gave an unusable answer while reading block 100: the RPC \
                          response is missing the selected block field: hash. Please \
                          double-check your RPC provider returns correct data.. The provider may \
                          be load-balanced between nodes that answer inconsistently; indexing \
                          continues correctly once the query is retried."
                    .to_string(),
                backoff_millis: Some(100),
                cause: None
            }
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn still_disables_the_source_when_a_selected_block_field_is_missing() {
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect(
                    "eth_getBlockByNumber",
                    Reply::Result(without(block(), "gasUsed")),
                ),
            ],
            transfer(vec![EvmBlockField::GasUsed], vec![]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Unusable {
                message: "the RPC response is missing the selected block field: gasUsed. Please \
                          double-check your RPC provider returns correct data."
                    .to_string(),
                block_number: Some(100)
            }
        );
    }

    // A load-balanced provider can answer eth_getBlockByNumber from a node
    // that has drifted, returning the neighbouring block.
    #[tokio::test(flavor = "multi_thread")]
    async fn retries_rather_than_disabling_the_source_on_a_wrong_block_response() {
        let mut neighbour = block();
        neighbour["number"] = json!("0x65");
        let failure = failure_of(
            vec![
                expect("eth_getLogs", logs()),
                expect("eth_getBlockByNumber", Reply::Result(neighbour)),
            ],
            transfer(vec![EvmBlockField::Timestamp], vec![]),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Backoff {
                message: "The RPC gave an unusable answer while reading block 100: asked the RPC \
                          for block 100 and it answered with block 101. The provider may be \
                          load-balanced between nodes that answer inconsistently; indexing \
                          continues correctly once the query is retried."
                    .to_string(),
                backoff_millis: Some(100),
                cause: None
            }
        );
    }

    /// Two partitions fetching the same range against one buffer, the first
    /// page merged into it before the second is asked for: the methods of the
    /// requests the second made.
    async fn second_partition_methods(registration: OnEventRegistrationInput) -> Vec<String> {
        let buffer = evm_buffer(
            vec![registration],
            &evm_store(&[("ERC20", &[CONTRACT])]),
            false,
        );
        let first_server = MockRpcServer::new(vec![
            expect("eth_getLogs", logs()),
            expect("eth_getBlockByNumber", Reply::Result(block())),
            expect("eth_getTransactionByHash", Reply::Result(transaction())),
        ]);
        let FetchedPage { page, .. } = fetch_at_head(&first_server, &buffer).await.page();
        first_server.verify();
        buffer.merge_page(&page, 0, false);
        let second_server = MockRpcServer::new(vec![
            expect("eth_getLogs", logs()),
            expect("eth_getBlockByNumber", Reply::Result(block())),
        ]);
        let second = fetch_at_head(&second_server, &buffer).await;
        second_server.verify();
        let mut methods = second.methods();
        methods.sort();
        methods
    }

    // The reason the source consults the chain's buffer at all: partitions are
    // address slices, not range slices, so several of them scan the same
    // blocks. The block is at the head, so it is still read fresh as this
    // range's reorg observation, but the transaction is served from the
    // buffer.
    #[tokio::test(flavor = "multi_thread")]
    async fn does_not_re_read_a_block_or_transaction_the_buffer_already_covers() {
        let methods = second_partition_methods(transfer(
            vec![EvmBlockField::GasUsed],
            vec![EvmTransactionField::Gas],
        ))
        .await;
        assert_eq!(methods, ["eth_getBlockByNumber", "eth_getLogs"]);
    }

    // `to` is null on a contract creation. Judged by stored values alone the
    // row would look unfetched and be requested again on every later page.
    #[tokio::test(flavor = "multi_thread")]
    async fn does_not_re_read_a_field_whose_value_came_back_null() {
        let methods =
            second_partition_methods(transfer(vec![], vec![EvmTransactionField::To])).await;
        assert_eq!(methods, ["eth_getBlockByNumber", "eth_getLogs"]);
    }
}

/// A one-block page of an event with no params, far below the head and paged
/// one block at a time: the requests the source makes, what it hands the
/// buffer and what each failure means for the caller. What a handler reads
/// off such a page is RpcFieldSelectionServed_test.
mod contract {
    use super::*;
    use crate::chain_buffer::ChainBuffer;
    use crate::ecosystems::evm::fields::EvmTransactionField;
    use crate::sources::data_source::DataSource;
    use crate::sources::testing::chain_sources::fetch_block_hashes;

    const SIGHASH: &str = "0xcf16a92280c1bbb43f72d31126b724d508df2877835849e8744017ab36a9b47f";
    const TX_HASH: &str = "0x27e26f21f744064a4af53810d8002bbd7208a2ca4865503a99b9c529e5cff5ea";
    const CONTRACT: &str = "0x00000000000000000000000000000000000000AA";
    const BLOCK_HASH: &str = "0x0000000000000000000000000000000000000000000000000000000000000b64";
    const PARENT_HASH: &str = "0x0000000000000000000000000000000000000000000000000000000000000b63";

    fn contract() -> String {
        CONTRACT.to_lowercase()
    }

    fn event(
        index: u32,
        contract_name: &str,
        sighash: &str,
        log_filters: Vec<LogFilter>,
    ) -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            index: index.into(),
            sighash: Some(sighash.to_string()),
            topic_count: 1,
            event_name: "EventWithoutFields".to_string(),
            contract_name: contract_name.to_string(),
            is_wildcard: false,
            depends_on_addresses: true,
            start_block: None,
            params: vec![],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: log_filters.into(),
            block_fields: vec![EvmBlockField::Number],
            transaction_fields: vec![],
        }
    }

    /// The event reading block and transaction fields, the transaction's off
    /// both the transaction and its receipt.
    fn enriched() -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            block_fields: vec![
                EvmBlockField::Number,
                EvmBlockField::Timestamp,
                EvmBlockField::Hash,
                EvmBlockField::ParentHash,
                EvmBlockField::GasUsed,
                EvmBlockField::Miner,
            ],
            transaction_fields: vec![
                EvmTransactionField::Hash,
                EvmTransactionField::TransactionIndex,
                EvmTransactionField::From,
                EvmTransactionField::Gas,
                EvmTransactionField::GasUsed,
                EvmTransactionField::Status,
            ],
            ..event(0, "ERC20", SIGHASH, vec![topic0(SIGHASH)])
        }
    }

    /// The event reading the receipt alone.
    fn receipt_only() -> OnEventRegistrationInput {
        OnEventRegistrationInput {
            transaction_fields: vec![EvmTransactionField::GasUsed],
            ..enriched()
        }
    }

    fn store() -> AddressStore {
        evm_store(&[("ERC20", &[&contract()])])
    }

    fn one_block_at_a_time() -> RpcSyncOptions {
        RpcSyncOptions {
            initial_block_interval: Some(1),
            acceleration_additive: Some(0),
            interval_ceiling: Some(1),
            backoff_millis: Some(1),
            query_timeout_millis: Some(1_000),
            ..default_sync_options()
        }
    }

    fn block_100() -> Value {
        json!({
            "number": "0x64",
            "timestamp": "0x64",
            "hash": BLOCK_HASH,
            "parentHash": PARENT_HASH,
            "gasUsed": "0x5208",
            "miner": "0x00000000000000000000000000000000000000CC",
        })
    }

    fn log(log_index: &str) -> Value {
        json!({
            "address": CONTRACT,
            "topics": [SIGHASH],
            "data": "0x",
            "blockNumber": "0x64",
            "transactionHash": TX_HASH,
            "transactionIndex": "0x1",
            "blockHash": BLOCK_HASH,
            "logIndex": log_index,
            "removed": false,
        })
    }

    fn logs_of_block_100(logs: Value) -> Expectation {
        expect("eth_getLogs", Reply::Result(logs)).params(json!([{
            "fromBlock": "0x64",
            "toBlock": "0x64",
            "topics": [[SIGHASH]],
            "address": [contract()],
        }]))
    }

    fn block_read(reply: Reply) -> Expectation {
        expect("eth_getBlockByNumber", reply).params(json!(["0x64", false]))
    }

    fn receipt_read(reply: Reply) -> Expectation {
        expect("eth_getTransactionReceipt", reply).params(json!([TX_HASH]))
    }

    fn successful_reads(logs: Value) -> Vec<Expectation> {
        vec![
            logs_of_block_100(logs),
            block_read(Reply::Result(block_100())),
            expect(
                "eth_getTransactionByHash",
                Reply::Result(
                    json!({"from": "0x00000000000000000000000000000000000000BB", "gas": "0x7530"}),
                ),
            )
            .params(json!([TX_HASH])),
            receipt_read(Reply::Result(json!({"gasUsed": "0x5208", "status": "0x1"}))),
        ]
    }

    /// A chain buffer over `registrations`, checksumming addresses when
    /// `should_checksum`, and the RPC source reading into it.
    fn source_over(
        server: &MockRpcServer,
        registrations: Vec<OnEventRegistrationInput>,
        store: &AddressStore,
        should_checksum: bool,
        sync_config: RpcSyncOptions,
    ) -> (Source, ChainBuffer) {
        let buffer = evm_buffer(registrations, store, should_checksum);
        let source = rpc_source(server.url(), &buffer, sync_config, 5_000);
        (source, buffer)
    }

    /// The page of block 100 for registration 0.
    async fn fetch_block_100(source: &Source, retry: u32) -> Fetched {
        fetch(
            source,
            ItemsQuery {
                known_height: 1_100,
                retry,
                ..events_query(100, Some(100), vec![0])
            },
            &set_of(&store(), &["ERC20"]),
        )
        .await
    }

    /// The page of block 100 for `registration` alone, from a fresh source.
    async fn failure_of_block_100(
        expectations: Vec<Expectation>,
        registration: OnEventRegistrationInput,
    ) -> SourceFailure {
        let server = MockRpcServer::new(expectations);
        let (source, _) = source_over(
            &server,
            vec![registration],
            &store(),
            false,
            one_block_at_a_time(),
        );
        let fetched = fetch_block_100(&source, 0).await;
        server.verify();
        fetched.result.err().expect("the page should fail")
    }

    /// A built log: block, transaction index, log index, registration and
    /// emitter.
    type BuiltLog = (u64, u32, u64, u32, String);

    fn built_logs(buffer: &ChainBuffer) -> Vec<BuiltLog> {
        buffer
            .build_items_for_test(0, u64::MAX)
            .into_iter()
            .map(|item| {
                let Item::EvmLog {
                    block_number,
                    log_index,
                    transaction_index,
                    registration,
                    src_address,
                    ..
                } = item
                else {
                    panic!("expected a log item")
                };
                (
                    block_number,
                    transaction_index,
                    log_index,
                    registration,
                    src_address,
                )
            })
            .collect()
    }

    fn sorted(mut methods: Vec<String>) -> Vec<String> {
        methods.sort();
        methods
    }

    // One read of the block and one of each of the transaction and its
    // receipt serve both logs of the transaction. The hashes the page leaves
    // for reorg detection are block 100's and, off its parentHash, block 99's,
    // which is what detection compares the seam against.
    #[tokio::test(flavor = "multi_thread")]
    async fn reads_each_block_and_transaction_of_a_page_once_and_leaves_their_hashes() {
        let server = MockRpcServer::new(successful_reads(json!([log("0x2"), log("0x3")])));
        let (source, buffer) = source_over(
            &server,
            vec![enriched()],
            &store(),
            false,
            one_block_at_a_time(),
        );
        let fetched = fetch_block_100(&source, 0).await;
        server.verify();
        let methods = sorted(fetched.methods());
        let page = fetched.page();
        buffer.merge_page(&page.page, 0, false);
        let hashed = buffer.get_block_hashes(0, i64::from(i32::MAX));
        assert_eq!(
            (
                page.known_height,
                page.latest_fetched_block_number,
                built_logs(&buffer),
                hashed.block_numbers,
                hashed.hashes,
                methods
            ),
            (
                None,
                100,
                vec![(100, 1, 2, 0, contract()), (100, 1, 3, 0, contract()),],
                vec![99, 100],
                vec![PARENT_HASH.to_string(), BLOCK_HASH.to_string()],
                vec![
                    "eth_getBlockByNumber".to_string(),
                    "eth_getLogs".to_string(),
                    "eth_getTransactionByHash".to_string(),
                    "eth_getTransactionReceipt".to_string(),
                ]
            )
        );
    }

    // What eth_getLogs matches on is the chain's own spelling of a key, which
    // `successful_reads` pins lowercase, not the checksummed one the chain
    // hands back.
    #[tokio::test(flavor = "multi_thread")]
    async fn filters_on_canonical_addresses_on_a_chain_that_checksums() {
        let server = MockRpcServer::new(successful_reads(json!([log("0x2")])));
        let (source, buffer) = source_over(
            &server,
            vec![enriched()],
            &store(),
            true,
            one_block_at_a_time(),
        );
        let page = fetch_block_100(&source, 0).await.page();
        server.verify();
        buffer.merge_page(&page.page, 0, false);
        assert_eq!(
            built_logs(&buffer),
            vec![(100, 1, 2, 0, CONTRACT.to_string())]
        );
    }

    // onReorg drops in-flight reads so nothing issued afterwards joins a
    // response describing the orphaned fork, an effect only visible under
    // concurrency and pinned in the client's own tests. What it must not do is
    // re-derive the adaptive block range: that is paging state, not a view of
    // the chain, and losing it would cost the ramp-up reaching it took.
    #[tokio::test(flavor = "multi_thread")]
    async fn on_reorg_leaves_the_partitions_paging_range_alone() {
        let server = MockRpcServer::new(
            successful_reads(json!([log("0x2")]))
                .into_iter()
                .map(|expectation| expectation.times(2))
                .collect(),
        );
        let (source, _) = source_over(
            &server,
            vec![enriched()],
            &store(),
            false,
            one_block_at_a_time(),
        );
        fetch_block_100(&source, 0).await.page();
        DataSource::on_reorg(&source);
        fetch_block_100(&source, 0).await.page();
        server.verify();
        let ranges = server.params_of("eth_getLogs");
        assert_eq!(ranges, vec![ranges[0].clone(), ranges[0].clone()]);
    }

    // A null receipt is a load-balanced provider answering from a node that
    // hasn't reached the transaction's block yet. The source manager owns
    // that retry schedule, so the source names the block and adds no wait of
    // its own, whichever attempt it is.
    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_missing_receipt_as_a_source_behind_the_head() {
        let server = MockRpcServer::new(vec![
            logs_of_block_100(json!([log("0x2")])).times(2),
            block_read(Reply::Result(block_100())).times(2),
            receipt_read(Reply::Result(Value::Null)).times(2),
        ]);
        let (source, _) = source_over(
            &server,
            vec![receipt_only()],
            &store(),
            false,
            one_block_at_a_time(),
        );
        let first = fetch_block_100(&source, 0).await.latest_fetched_block();
        let third = fetch_block_100(&source, 2).await.latest_fetched_block();
        server.verify();
        let behind = Err(SourceFailure::BehindHead { block_number: 100 });
        assert_eq!((first, third), (behind.clone(), behind));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_null_block_in_a_block_hash_query_as_a_source_behind_the_head() {
        let server = MockRpcServer::new(vec![block_read(Reply::Result(Value::Null))]);
        let (source, _) = source_over(
            &server,
            vec![enriched()],
            &store(),
            false,
            one_block_at_a_time(),
        );
        let (hashes, _) = fetch_block_hashes(&source, vec![100]).await;
        server.verify();
        assert_eq!(
            hashes.err(),
            Some(SourceFailure::BehindHead { block_number: 100 })
        );
    }

    // A page reads its blocks and its transactions at once, and they can fail
    // differently. Reporting whichever failed first would make the outcome a
    // race: the same unservable selection would disable the source on the
    // attempts where the receipt happened to answer and be swallowed as a
    // backoff on the ones where it did not. The delayed block reply forces the
    // transient miss to settle first, which is the order that gets it wrong.
    #[tokio::test(flavor = "multi_thread")]
    async fn reports_an_unservable_selection_over_a_concurrent_transient_miss() {
        let failure = failure_of_block_100(
            vec![
                logs_of_block_100(json!([log("0x2")])),
                block_read(Reply::delayed(
                    50,
                    Reply::Result(json!({
                        "number": "0x64",
                        "timestamp": "0x64",
                        "hash": BLOCK_HASH,
                        "parentHash": PARENT_HASH,
                    })),
                )),
                receipt_read(Reply::Result(Value::Null)),
            ],
            receipt_only(),
        )
        .await;
        assert_eq!(
            failure,
            SourceFailure::Unusable {
                message: "the RPC response is missing the selected block fields: miner, gasUsed. \
                          Please double-check your RPC provider returns correct data."
                    .to_string(),
                block_number: Some(100)
            }
        );
    }

    // A node that hasn't reached the block explains every other bad answer on
    // the same page, so it decides the retry schedule whichever settles last.
    #[tokio::test(flavor = "multi_thread")]
    async fn reports_a_null_block_over_a_concurrent_unusable_receipt() {
        let failure = failure_of_block_100(
            vec![
                logs_of_block_100(json!([log("0x2")])),
                block_read(Reply::Result(Value::Null)),
                receipt_read(Reply::delayed(
                    50,
                    Reply::Result(json!({"gasUsed": "not a quantity"})),
                )),
            ],
            receipt_only(),
        )
        .await;
        assert_eq!(failure, SourceFailure::BehindHead { block_number: 100 });
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn shrinks_the_interval_on_each_consecutive_response_too_large() {
        let too_large = || Reply::error(-32005, "More than 50000 logs returned");
        let logs_to = |to_block: &str| {
            json!([{
                "fromBlock": "0x0",
                "toBlock": to_block,
                "topics": [[SIGHASH]],
                "address": [contract()],
            }])
        };
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", too_large()).params(logs_to("0x270f")),
            expect("eth_getLogs", too_large())
                .params(logs_to("0x1f3f"))
                .phase(1),
        ]);
        let (source, _) = source_over(
            &server,
            vec![enriched()],
            &store(),
            false,
            default_sync_options(),
        );
        let query = || ItemsQuery {
            known_height: 1_000_000,
            ..events_query(0, Some(1_000_000), vec![0])
        };
        let address_set = set_of(&store(), &["ERC20"]);
        let first = fetch(&source, query(), &address_set).await;
        let second = fetch(&source, query(), &address_set).await;
        server.verify();
        assert_eq!(
            (first.latest_fetched_block(), second.latest_fetched_block()),
            (
                Err(SourceFailure::NarrowRange {
                    to_block: 7_999,
                    attempted_to_block: 9_999
                }),
                Err(SourceFailure::NarrowRange {
                    to_block: 6_399,
                    attempted_to_block: 7_999
                })
            )
        );
    }

    // The log carries both filtered topics, so a provider returns it for
    // either alternative of the `where`; routing re-checks it against the
    // registration's filters and keeps it once.
    #[tokio::test(flavor = "multi_thread")]
    async fn asks_for_each_alternative_of_a_where_and_keeps_a_log_matching_both_once() {
        let filter1 = format!("0x{:0>64}", "1");
        let filter2 = format!("0x{:0>64}", "2");
        let registration = OnEventRegistrationInput {
            topic_count: 3,
            params: vec![
                ParamMeta {
                    name: "a".to_string(),
                    abi_type: "uint256".to_string(),
                    indexed: true,
                    components: None,
                },
                ParamMeta {
                    name: "b".to_string(),
                    abi_type: "uint256".to_string(),
                    indexed: true,
                    components: None,
                },
            ],
            joined_row_conditions: Default::default(),
            referenced_contracts: Default::default(),
            log_filters: [
                topics([
                    Some(vec![SIGHASH.to_string()]),
                    Some(vec![filter1.clone()]),
                    Some(vec![]),
                    Some(vec![]),
                ]),
                topics([
                    Some(vec![SIGHASH.to_string()]),
                    Some(vec![]),
                    Some(vec![filter2.clone()]),
                    Some(vec![]),
                ]),
            ]
            .into(),
            ..event(0, "ERC20", SIGHASH, vec![])
        };
        let mut matching_both = log("0x2");
        matching_both["topics"] = json!([SIGHASH, filter1, filter2]);
        let logs_where = |topics: Value| {
            expect("eth_getLogs", Reply::Result(json!([matching_both.clone()]))).params(json!([{
                "fromBlock": "0x64",
                "toBlock": "0x64",
                "topics": topics,
                "address": [contract()],
            }]))
        };
        let server = MockRpcServer::new(vec![
            logs_where(json!([[SIGHASH], [filter1]])),
            logs_where(json!([[SIGHASH], null, [filter2]])),
        ]);
        let (source, buffer) = source_over(
            &server,
            vec![registration],
            &store(),
            false,
            one_block_at_a_time(),
        );
        let fetched = fetch_block_100(&source, 0).await;
        server.verify();
        let methods = fetched.methods();
        buffer.merge_page(&fetched.page().page, 0, false);
        assert_eq!(
            (built_logs(&buffer), methods),
            (
                vec![(100, 1, 2, 0, contract())],
                vec!["eth_getLogs".to_string(), "eth_getLogs".to_string()]
            )
        );
    }

    // A `where` that is false for every event leaves nothing to ask for, so
    // the page covers its whole range without a request.
    #[tokio::test(flavor = "multi_thread")]
    async fn advances_over_a_where_matching_nothing_without_a_request() {
        let server = MockRpcServer::new(vec![]);
        let store = store();
        let (source, buffer) = source_over(
            &server,
            vec![OnEventRegistrationInput {
                is_wildcard: true,
                ..event(0, "ERC20", SIGHASH, vec![])
            }],
            &store,
            false,
            default_sync_options(),
        );
        let fetched = fetch(
            &source,
            ItemsQuery {
                known_height: 1_100,
                ..events_query(0, Some(100), vec![0])
            },
            &set_of(&store, &[]),
        )
        .await;
        server.verify();
        let methods = fetched.methods();
        let page = fetched.page();
        assert_eq!(
            (
                row_count(&page.page, &buffer),
                page.latest_fetched_block_number,
                methods
            ),
            (0, 100, Vec::<String>::new())
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn spends_no_address_request_when_the_wildcard_part_of_an_over_cap_block_is_over_the_cap_too()
     {
        let wildcard_sighash = format!("0x{}", "11".repeat(32));
        let over_cap = || Reply::error(-32005, "query returned more than 10000 results");
        let server = MockRpcServer::new(vec![
            expect("eth_getLogs", over_cap()).params(json!([{
                "fromBlock": "0x64",
                "toBlock": "0x64",
                "topics": [[SIGHASH, wildcard_sighash]],
            }])),
            expect("eth_getLogs", over_cap())
                .params(json!([{
                    "fromBlock": "0x64",
                    "toBlock": "0x64",
                    "topics": [[wildcard_sighash]],
                }]))
                .phase(1),
        ]);
        let store = evm_store(&[("ERC20", &[&contract()]), ("Spam", &[])]);
        let (source, _) = source_over(
            &server,
            vec![
                event(0, "ERC20", SIGHASH, vec![topic0(SIGHASH)]),
                OnEventRegistrationInput {
                    is_wildcard: true,
                    depends_on_addresses: false,
                    ..event(
                        1,
                        "Spam",
                        &wildcard_sighash,
                        vec![topic0(&wildcard_sighash)],
                    )
                },
            ],
            &store,
            false,
            one_block_at_a_time(),
        );
        let fetched = fetch(
            &source,
            ItemsQuery {
                known_height: 1_100,
                client_filtered_contracts: Some(vec!["ERC20".to_string()]),
                ..events_query(100, Some(100), vec![0, 1])
            },
            &set_of(&store, &[]),
        )
        .await;
        server.verify();
        assert_eq!(
            fetched.latest_fetched_block(),
            Err(SourceFailure::Backoff {
                message: "Failed getting data for the block range. Will try smaller block range \
                          for the next attempt."
                    .to_string(),
                backoff_millis: Some(1),
                cause: Some("query returned more than 10000 results".to_string()),
            })
        );
    }
}

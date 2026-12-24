use super::*;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};

use hypersync_client_solana::simple_types::{Address, LogKind};
use hypersync_solana_net_types::query::SolanaQuery;
use serde_json::Value;

use crate::address_store::test_support::svm_store;
use crate::chain_buffer::selection::svm::{
    SvmInstructionInput, SvmOnEventRegistrationInput, SvmProgramInput,
};
use crate::chain_buffer::tables::svm::{SvmTransactionCounts, encode_strings};
use crate::chain_buffer::{ChainBufferConfig, RegistrationsInput};
use crate::sources::svm_hypersync::{SvmClientConfig, SvmHyperSyncClient};
use crate::sources::testing::mock_rpc_server::{MockRpcServer, Reply, expect};

const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const VOTE_PROGRAM: &str = "Vote111111111111111111111111111111111111111";

fn names(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| name.to_string()).collect()
}

/// A chain whose one handler takes the token program's `Transfer` calls and
/// reads everything a source can fetch about them.
fn buffer() -> ChainBuffer {
    ChainBuffer::make(
        ChainBufferConfig {
            registrations: RegistrationsInput::Svm {
                programs: vec![SvmProgramInput {
                    name: "Token".to_string(),
                    program_id: TOKEN_PROGRAM.to_string(),
                    defined_types_json: None,
                    instructions: vec![SvmInstructionInput {
                        name: "Transfer".to_string(),
                        discriminator: Some("0x03".to_string()),
                        args_json: None,
                        registrations: vec![SvmOnEventRegistrationInput {
                            index: 0,
                            is_wildcard: true,
                            start_block: None,
                            conditions: Default::default(),
                            joined_row_conditions: Default::default(),
                            transaction_fields: names(&[
                                "signature",
                                "feePayer",
                                "success",
                                "fee",
                                "computeUnitsConsumed",
                                "accountKeys",
                                "recentBlockhash",
                                "version",
                                "allSignatures",
                            ]),
                            block_fields: names(&["height", "parentSlot", "parentHash"]),
                            account_activity_fields: names(&[
                                "transactionAccountIndex",
                                "isSigner",
                                "isWritable",
                                "lamports.pre",
                                "lamports.post",
                                "token.owner",
                                "token.decimals",
                                "token.preAmount",
                                "token.postAmount",
                            ]),
                            log_fields: names(&["kind", "message"]),
                            instruction_fields: names(&["accounts"]),
                        }],
                    }],
                }],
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
        &svm_store(&[("Token", &[TOKEN_PROGRAM])]),
    )
    .unwrap()
}

fn client_at(url: String) -> SvmRpcClient {
    let clock = Arc::new(crate::clock::SystemClock::new());
    SvmRpcClient::new(url, None, &buffer(), clock).unwrap()
}

/// A base58 32-byte value, a different one for each number.
fn hash(number: u64) -> String {
    let mut bytes = [7; 32];
    bytes[..8].copy_from_slice(&number.to_be_bytes());
    bs58::encode(bytes).into_string()
}

fn block(slot: u64, parent_slot: u64) -> Reply {
    block_on(slot, parent_slot, parent_slot)
}

fn block_on(slot: u64, parent_slot: u64, parent_hash: u64) -> Reply {
    Reply::Result(json!({
        "blockhash": hash(slot),
        "previousBlockhash": hash(parent_hash),
        "parentSlot": parent_slot,
        "blockHeight": slot,
        "blockTime": slot,
        "transactions": [],
    }))
}

/// A refusal that asks for longer than the client waits.
fn rate_limited() -> Reply {
    refused_for(70)
}

fn refused_for(seconds: u64) -> Reply {
    Reply::Raw {
        status: 429,
        headers: vec![("Retry-After".to_string(), seconds.to_string())],
        body: "slow down".to_string(),
    }
}

/// `first` for the first request, `then` for the ones after it.
fn once(first: Reply, then: Reply) -> Reply {
    let is_first = AtomicBool::new(true);
    Reply::dynamic(move |_| {
        if is_first.swap(false, Ordering::SeqCst) {
            first.clone()
        } else {
            then.clone()
        }
    })
}

/// A provider at slot 20 answering for `slots`, and for any other that it was
/// skipped.
fn provider(slots: Vec<(u64, Reply)>) -> MockRpcServer {
    let slots: BTreeMap<u64, Reply> = slots.into_iter().collect();
    let with_block: Vec<u64> = slots.keys().copied().collect();
    MockRpcServer::new(vec![
        expect("getSlot", Reply::Result(json!(20))).times(1_000),
        expect(
            "getBlocksWithLimit",
            Reply::dynamic(move |request| {
                let from = request.params[0].as_u64().unwrap();
                let next = with_block.iter().find(|slot| **slot >= from);
                Reply::Result(json!(next.into_iter().collect::<Vec<_>>()))
            }),
        )
        .times(1_000),
        expect(
            "getBlock",
            Reply::dynamic(move |request| {
                request.params[0]
                    .as_u64()
                    .and_then(|slot| slots.get(&slot))
                    .cloned()
                    .unwrap_or_else(|| Reply::error(-32007, "Slot was skipped"))
            }),
        )
        .times(1_000),
    ])
}

/// The slot the page of `[10, to_slot]` reaches (exclusive), or what stopped
/// it.
async fn next_slot(slots: Vec<(u64, Reply)>, to_slot: i64) -> Result<i64, String> {
    let provider = provider(slots);
    read_page(&client_at(provider.url()), 10, to_slot).await
}

async fn read_page(client: &SvmRpcClient, from_slot: i64, to_slot: i64) -> Result<i64, String> {
    let (result, _) = client
        .get_items(
            ItemsQuery {
                from_slot,
                to_slot: Some(to_slot),
                on_event_registration_indexes: vec![0],
                on_block_registration_indexes: vec![],
                reorgable_from: None,
            },
            200,
        )
        .await
        .unwrap();
    result
        .map(|(response, _)| response.next_slot)
        .map_err(|failure| format!("{failure:?}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_covers_the_slots_its_linked_blocks_prove() {
    let cases = [
        (
            "every slot has a block",
            vec![(10, block(10, 9)), (11, block(11, 10))],
            11,
        ),
        (
            "a later block shows a slot between was skipped",
            vec![(10, block(10, 9)), (12, block(12, 10))],
            12,
        ),
        (
            "a block past the range shows its last slots were skipped",
            vec![(10, block(10, 9)), (14, block(14, 10))],
            12,
        ),
        ("the whole range was skipped", vec![(14, block(14, 9))], 12),
        (
            "no block shows whether the last slots were skipped",
            vec![(10, block(10, 9))],
            12,
        ),
        (
            "a block past the range names a missing slot as its parent",
            vec![(10, block(10, 9)), (13, block(13, 12))],
            12,
        ),
        (
            "a request midway is throttled",
            vec![
                (10, block(10, 9)),
                (11, rate_limited()),
                (12, block(12, 11)),
            ],
            12,
        ),
        (
            "a request midway is throttled for a moment",
            vec![
                (10, block(10, 9)),
                (11, once(refused_for(1), block(11, 10))),
                (12, block(12, 11)),
            ],
            12,
        ),
        (
            "a block midway names a missing slot as its parent",
            vec![(10, block(10, 9)), (12, block(12, 11))],
            12,
        ),
        (
            "a block midway is of another fork",
            vec![(10, block(10, 9)), (11, block_on(11, 10, 99))],
            12,
        ),
        (
            "a block midway was left by the chain",
            vec![(10, block(10, 9)), (11, block(11, 10)), (12, block(12, 10))],
            12,
        ),
    ];
    let mut covered = Vec::new();
    for (name, slots, to_slot) in cases {
        covered.push((name, next_slot(slots, to_slot).await));
    }
    assert_eq!(
        covered,
        vec![
            ("every slot has a block", Ok(12)),
            ("a later block shows a slot between was skipped", Ok(13)),
            (
                "a block past the range shows its last slots were skipped",
                Ok(13)
            ),
            ("the whole range was skipped", Ok(13)),
            ("no block shows whether the last slots were skipped", Ok(11)),
            (
                "a block past the range names a missing slot as its parent",
                Ok(11)
            ),
            ("a request midway is throttled", Ok(11)),
            ("a request midway is throttled for a moment", Ok(13)),
            ("a block midway names a missing slot as its parent", Ok(11)),
            ("a block midway is of another fork", Err(r#"Backoff { message: "The RPC provider answered with blocks of two forks: the block of slot 11 isn't built on the one before it", backoff_millis: None, cause: None }"#.to_string())),
            ("a block midway was left by the chain", Ok(11)),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_first_block_of_the_chain_is_its_own_parent() {
    let provider = provider(vec![(0, block(0, 0)), (1, block(1, 0))]);
    let next_slot = read_page(&client_at(provider.url()), 0, 1).await;
    assert_eq!(next_slot, Ok(2));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_slot_that_fails_says_what_to_do() {
    let mut failures = Vec::new();
    for slots in [
        vec![(10, rate_limited())],
        vec![(10, Reply::error(-32001, "Block 10 cleaned up"))],
        vec![(
            10,
            Reply::error(-32011, "Transaction history is not available"),
        )],
        vec![(
            10,
            Reply::error(-32015, "Transaction version (2) is not supported"),
        )],
        vec![(10, Reply::error(-32005, "Node is unhealthy"))],
        vec![(11, block(11, 10))],
        vec![],
    ] {
        failures.push(next_slot(slots, 11).await.unwrap_err());
    }
    // Close to the head at 200 the server may only be late with it.
    let provider = provider(vec![(151, block(151, 150))]);
    failures.push(
        read_page(&client_at(provider.url()), 150, 151)
            .await
            .unwrap_err(),
    );
    assert_eq!(
        failures,
        vec![
            r#"Backoff { message: "getBlock of slot 10 was rate limited: HTTP 429 Too Many Requests for getBlock: slow down", backoff_millis: Some(70000), cause: None }"#,
            r#"WrongSourceForQuery { message: "The RPC provider no longer has the block of slot 10: Block 10 cleaned up. Use an RPC with the chain's full history to index old slots" }"#,
            r#"Unusable { message: "The RPC provider doesn't serve getBlock: Transaction history is not available. Use an RPC that does", block_number: Some(10) }"#,
            r#"WrongSourceForQuery { message: "The block of slot 10 has a transaction of a version newer than 1, the last one the RPC source reads. Update envio to index it from the RPC" }"#,
            r#"Backoff { message: "getBlock of slot 10 failed: JSON-RPC error -32005: Node is unhealthy", backoff_millis: None, cause: None }"#,
            r#"WrongSourceForQuery { message: "The RPC provider has no block of slot 10, though a later one is built on it. Use an RPC with the chain's full history" }"#,
            r#"BehindHead { block_number: 10 }"#,
            r#"BehindHead { block_number: 150 }"#,
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn pages_share_the_blocks_they_read_until_a_reorg() {
    let provider = provider(vec![(10, block(10, 9)), (11, block(11, 10))]);
    let client = client_at(provider.url());
    let read_twice = async || {
        let pages = futures_util::join!(read_page(&client, 10, 11), read_page(&client, 10, 11));
        let later = read_page(&client, 10, 11).await;
        (pages, later, provider.params_of("getBlock").len())
    };
    let before = read_twice().await;
    client.on_reorg();
    let after = read_twice().await;
    let pages = ((Ok(12), Ok(12)), Ok(12));
    assert_eq!(
        (before, after),
        ((pages.0.clone(), pages.1.clone(), 2), (pages.0, pages.1, 4))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_block_of_another_fork_is_read_again() {
    let provider = provider(vec![
        (10, block(10, 9)),
        (11, once(block_on(11, 10, 99), block(11, 10))),
    ]);
    let client = client_at(provider.url());
    let pages = (
        read_page(&client, 10, 11).await,
        read_page(&client, 10, 11).await,
    );
    assert_eq!((pages.0.is_err(), pages.1), (true, Ok(12)));
}

// Handlers wait for whole pages, so one asks for what goes out in two rounds. A
// hash lookup is only good whole.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_is_as_long_as_the_provider_takes_requests_but_a_hash_lookup_whole() {
    let slots = (10..=109).map(|slot| (slot, block(slot, slot - 1)));
    let provider = provider(slots.collect());
    let client = client_at(provider.url());
    let first_page = read_page(&client, 10, 109).await;
    let requested = provider.params_of("getBlock").len();
    let (hashes, _) = client.get_block_hashes(&[10, 109]).await;
    assert_eq!(
        (
            first_page,
            requested,
            hashes.unwrap().missing_hashes((10..=109).collect()),
        ),
        (Ok(30), 20, vec![]),
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn block_hashes_cover_the_skipped_slots_between_them() {
    let provider = provider(vec![
        (10, block(10, 9)),
        (12, block(12, 10)),
        (14, block(14, 12)),
    ]);
    let (page, _) = client_at(provider.url()).get_block_hashes(&[13, 10]).await;
    let buffer = buffer();
    buffer.merge_page(&page.unwrap(), 0, false);
    let hashes = buffer.get_block_hashes(0, i64::MAX);
    let detail: Vec<Value> = provider
        .params_of("getBlock")
        .into_iter()
        .map(|params| params[1].clone())
        .collect();
    assert_eq!(
        (hashes.block_numbers, hashes.hashes, detail.first().cloned()),
        (
            vec![10, 12],
            vec![hash(10), hash(12)],
            Some(json!({
                "commitment": "confirmed",
                "encoding": "json",
                "transactionDetails": "none",
                "maxSupportedTransactionVersion": 1,
                "rewards": false,
            }))
        )
    );
}

fn address(number: u64) -> Address {
    hash(number).parse().unwrap()
}

/// A block of a vote, a failed transfer, and a transfer run by a program that
/// calls itself in between.
fn block_with_transactions() -> Value {
    let signature = |byte: u8| bs58::encode([byte; 64]).into_string();
    let transaction = |byte: u8, program: &str, err: Value| {
        json!({
            "transaction": {
                "signatures": [signature(byte)],
                "message": {
                    "accountKeys": [hash(1), program],
                    "header": {
                        "numRequiredSignatures": 1,
                        "numReadonlySignedAccounts": 0,
                        "numReadonlyUnsignedAccounts": 1,
                    },
                    "instructions": [{ "programIdIndex": 1, "accounts": [0], "data": "4", "stackHeight": 1 }],
                    "recentBlockhash": hash(5),
                },
            },
            "meta": {
                "err": err,
                "fee": 5000,
                "preBalances": [10, 1],
                "postBalances": [5, 1],
                "innerInstructions": [],
                "logMessages": [],
            },
            "version": "legacy",
        })
    };
    let call = |program: u8, data: &[u8], stack_height: u8| {
        json!({
            "programIdIndex": program,
            "accounts": [0, 1],
            "data": bs58::encode(data).into_string(),
            "stackHeight": stack_height,
        })
    };
    json!({
        "blockhash": hash(10),
        "previousBlockhash": hash(9),
        "parentSlot": 9,
        "blockHeight": 8,
        "blockTime": 1_700_000_000,
        "transactions": [
            transaction(1, VOTE_PROGRAM, Value::Null),
            transaction(2, TOKEN_PROGRAM, json!({ "InstructionError": [0, { "Custom": 1 }] })),
            {
                "transaction": {
                    "signatures": [signature(3)],
                    "message": {
                        // Payer, a token account, one that is only read, the
                        // calling program, and the token program from a lookup
                        // table.
                        "accountKeys": [hash(1), hash(2), hash(7), hash(3)],
                        "header": {
                            "numRequiredSignatures": 1,
                            "numReadonlySignedAccounts": 0,
                            "numReadonlyUnsignedAccounts": 2,
                        },
                        "instructions": [call(3, &[9], 1), call(5, &[3, 1], 1)],
                        "recentBlockhash": hash(5),
                    },
                },
                "meta": {
                    "err": null,
                    "fee": 5000,
                    "computeUnitsConsumed": 321,
                    "preBalances": [100, 7, 7, 1, 7, 1],
                    "postBalances": [90, 7, 7, 1, 7, 1],
                    "loadedAddresses": { "writable": [hash(4)], "readonly": [TOKEN_PROGRAM] },
                    "innerInstructions": [{
                        "index": 0,
                        "instructions": [
                            call(5, &[3, 2], 2),
                            call(3, &[9], 2),
                            call(5, &[3, 3], 3),
                            call(5, &[3, 5], 3),
                            // Not a transfer, which the query doesn't select.
                            call(5, &[4, 0], 2),
                            call(5, &[3, 4], 2),
                        ],
                    }],
                    "logMessages": [
                        format!("Program {} invoke [1]", hash(3)),
                        format!("Program {TOKEN_PROGRAM} invoke [2]"),
                        "Program log: first",
                        format!("Program {TOKEN_PROGRAM} consumed 5 of 10 compute units"),
                        format!("Program {TOKEN_PROGRAM} success"),
                        "Program log: caller",
                        format!("Program {} invoke [2]", hash(3)),
                        format!("Program {TOKEN_PROGRAM} invoke [3]"),
                        "Program data: AQI=",
                        format!("Program {TOKEN_PROGRAM} success"),
                        format!("Program return: {} AQ==", hash(3)),
                        format!("Program {} success", hash(3)),
                        "Log truncated",
                        // Of a call whose `invoke` line was cut.
                        "Program log: short enough to still fit",
                    ],
                    "preTokenBalances": [
                        {
                            "accountIndex": 1,
                            "mint": hash(6),
                            "owner": hash(1),
                            "uiTokenAmount": { "amount": "50", "decimals": 6 },
                        },
                        {
                            "accountIndex": 2,
                            "mint": hash(6),
                            "owner": hash(2),
                            "uiTokenAmount": { "amount": "8", "decimals": 6 },
                        },
                    ],
                    "postTokenBalances": [
                        {
                            "accountIndex": 1,
                            "mint": hash(6),
                            "owner": hash(1),
                            "uiTokenAmount": { "amount": "40", "decimals": 6 },
                        },
                        {
                            "accountIndex": 2,
                            "mint": hash(6),
                            "owner": hash(2),
                            "uiTokenAmount": { "amount": "8", "decimals": 6 },
                        },
                        {
                            "accountIndex": 4,
                            "mint": hash(6),
                            "owner": hash(2),
                            "uiTokenAmount": { "amount": "10", "decimals": 6 },
                        },
                    ],
                },
                "version": 0,
            },
        ],
    })
}

fn read_rows(block: Value) -> BlockRows {
    let buffer = buffer();
    let built = buffer
        .shared()
        .svm()
        .unwrap()
        .selection
        .build(&[0])
        .unwrap();
    BlockRows::read(
        10,
        serde_json::from_value(block).unwrap(),
        Some(&TransactionQuery::new(built)),
    )
    .unwrap()
}

/// Blocks of 2023 and before come without one.
#[test]
fn a_call_without_a_stack_height_is_as_deep_as_its_log_says() {
    let mut block = block_with_transactions();
    block["transactions"][2]["meta"]["logMessages"] = [
        (hash(3), 1),
        (TOKEN_PROGRAM.to_string(), 2),
        (hash(3), 2),
        (TOKEN_PROGRAM.to_string(), 3),
        (TOKEN_PROGRAM.to_string(), 3),
        (TOKEN_PROGRAM.to_string(), 2),
        (TOKEN_PROGRAM.to_string(), 2),
        (TOKEN_PROGRAM.to_string(), 1),
    ]
    .iter()
    .map(|(program, depth)| format!("Program {program} invoke [{depth}]"))
    .collect();
    let without_heights = block.to_string().replace("stackHeight", "notServed");
    assert_eq!(
        read_rows(serde_json::from_str(&without_heights).unwrap()),
        read_rows(block)
    );
}

#[test]
fn a_block_becomes_the_rows_hypersync_answers_with() {
    let rows = read_rows(block_with_transactions());

    let token_program: Address = TOKEN_PROGRAM.parse().unwrap();
    let transfer = |path: &[u32], data: &[u8]| block::SelectedCall {
        transaction_index: 1,
        path: path.to_vec(),
        program_id: TOKEN_PROGRAM.to_string(),
        accounts: encode_strings(&[address(1).to_string(), address(2).to_string()]).unwrap(),
        data: data.to_vec(),
        registrations: vec![0],
    };
    let log = |path: &[u32], kind: LogKind, message: String| simple::Log {
        slot: Some(10),
        transaction_index: Some(1),
        instruction_address: Some(path.to_vec()),
        program_id: None,
        kind: Some(kind),
        message: Some(message),
    };
    let activity = simple::AccountActivity {
        slot: Some(10),
        transaction_index: Some(1),
        is_signer: Some(false),
        is_writable: Some(true),
        ..Default::default()
    };
    let signature = simple::Signature([3; 64]);
    assert_eq!(
        rows,
        BlockRows {
            slot: 10,
            hash: hash(10).parse().unwrap(),
            parent_slot: 9,
            parent_hash: hash(9).parse().unwrap(),
            counts: SvmTransactionCounts {
                total: 2,
                failed: 1
            },
            block: simple::Block {
                slot: Some(10),
                blockhash: Some(hash(10).parse().unwrap()),
                parent_slot: Some(9),
                parent_blockhash: Some(hash(9).parse().unwrap()),
                block_time: Some(1_700_000_000),
                block_height: Some(8),
            },
            transactions: vec![simple::Transaction {
                slot: Some(10),
                transaction_index: Some(1),
                transaction_id: Some(signature),
                signatures: Some(vec![signature]),
                fee_payer: Some(address(1)),
                success: Some(true),
                fee: Some(5_000),
                compute_units_consumed: Some(321),
                account_keys: Some(vec![address(1), address(2), address(7), address(3)]),
                recent_blockhash: Some(hash(5).parse().unwrap()),
                version: Some("0".to_string()),
                loaded_addresses_writable: Some(vec![address(4)]),
                loaded_addresses_readonly: Some(vec![token_program]),
                ..Default::default()
            }],
            instruction_calls: vec![
                transfer(&[0, 0], &[3, 2]),
                transfer(&[0, 1, 0], &[3, 3]),
                transfer(&[0, 1, 1], &[3, 5]),
                transfer(&[0, 3], &[3, 4]),
                transfer(&[1], &[3, 1]),
            ],
            logs: vec![
                log(&[0, 0], LogKind::Log, "first".to_string()),
                log(&[0], LogKind::Log, "caller".to_string()),
                log(&[0, 1, 0], LogKind::Data, "AQI=".to_string()),
                log(
                    &[0, 1],
                    LogKind::Other,
                    format!("Program return: {} AQ==", hash(3))
                ),
            ],
            account_activity: vec![
                simple::AccountActivity {
                    account_index: Some(0),
                    account: Some(address(1)),
                    pre_balance: Some(100),
                    post_balance: Some(90),
                    is_signer: Some(true),
                    ..activity.clone()
                },
                simple::AccountActivity {
                    account_index: Some(1),
                    account: Some(address(2)),
                    mint: Some(address(6)),
                    pre_owner: Some(address(1)),
                    post_owner: Some(address(1)),
                    token_decimals: Some(6),
                    pre_token_balance: Some(50),
                    post_token_balance: Some(40),
                    ..activity.clone()
                },
                simple::AccountActivity {
                    account_index: Some(2),
                    account: Some(address(7)),
                    mint: Some(address(6)),
                    pre_owner: Some(address(2)),
                    post_owner: Some(address(2)),
                    token_decimals: Some(6),
                    pre_token_balance: Some(8),
                    post_token_balance: Some(8),
                    is_writable: Some(false),
                    ..activity.clone()
                },
                simple::AccountActivity {
                    account_index: Some(4),
                    account: Some(address(4)),
                    mint: Some(address(6)),
                    post_owner: Some(address(2)),
                    token_decimals: Some(6),
                    post_token_balance: Some(10),
                    ..activity
                },
            ],
        }
    );
}

/// The rows of one block from each source, in one order.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs ENVIO_API_TOKEN and network access to solana.hypersync.xyz and api.mainnet-beta.solana.com"]
async fn live_rpc_reads_the_rows_hypersync_has() {
    let buffer = buffer();
    let built = buffer
        .shared()
        .svm()
        .unwrap()
        .selection
        .build(&[0])
        .unwrap();
    let hyper_sync = SvmHyperSyncClient::new(
        SvmClientConfig {
            url: "https://solana.hypersync.xyz".to_string(),
            api_token: std::env::var("ENVIO_API_TOKEN").unwrap(),
            http_req_timeout_millis: 60_000,
        },
        "test".to_string(),
        &buffer,
    )
    .unwrap();
    let slot = hyper_sync.get_height().await.unwrap() - 1_000;
    let columns = |columns: &[&str]| json!(columns);
    let query: SolanaQuery = serde_json::from_value(json!({
        "from_slot": slot,
        "to_slot": slot + 1,
        "include_all_blocks": true,
        "instruction_calls": built.instruction_selections,
        "field_selection": {
            "block": ["slot", "blockhash", "block_time", "block_height", "parent_slot", "parent_blockhash"],
            "instruction_call": columns(&built.instruction_columns),
            "transaction": columns(&built.transaction_columns),
            "log": columns(&built.log_columns),
            "account_activity": columns(&built.account_activity_columns),
        },
    }))
    .unwrap();
    let mut expected = hyper_sync.run_query(&query).await.unwrap();
    let rpc = client_at("https://api.mainnet-beta.solana.com".to_string());
    let mut rows = match rpc.blocks.read(slot, Detail::Transactions).await {
        Ok(Some(rows)) => BlockRows::clone(&rows),
        Ok(None) => panic!("slot {slot} was skipped, run it again"),
        Err(failure) => panic!("{failure:?}"),
    };
    // Beside `include_all_blocks`, HyperSync answers with the accounts of every
    // transaction of the block, which no page keeps.
    expected.account_activity.retain(|activity| {
        rows.transactions
            .iter()
            .any(|transaction| transaction.transaction_index == activity.transaction_index)
    });
    // HyperSync tells no version 1 transaction from a version 0 one.
    for transaction in &mut rows.transactions {
        if transaction.version.as_deref() == Some("1") {
            transaction.version = Some("0".to_string());
        }
    }
    let ordered = |rows: &mut simple::SolanaResponse| {
        rows.transactions.sort_by_key(|row| row.transaction_index);
        rows.account_activity
            .sort_by_key(|row| (row.transaction_index, row.account_index));
        rows.logs
            .sort_by_key(|row| (row.transaction_index, row.instruction_address.clone()));
        (
            rows.blocks.clone(),
            rows.transactions.clone(),
            rows.logs.clone(),
            rows.account_activity.clone(),
        )
    };
    let mut calls = rows.instruction_calls;
    calls.sort_by_key(|call| (call.transaction_index, call.path.clone()));
    let mut expected_calls: Vec<_> = expected
        .instruction_calls
        .iter()
        .map(|call| block::SelectedCall {
            transaction_index: call.transaction_index.unwrap(),
            path: call.instruction_address.clone().unwrap(),
            program_id: call.executing_account.unwrap().to_string(),
            accounts: encode_strings(
                &call
                    .account_arguments
                    .iter()
                    .flatten()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>(),
            )
            .unwrap(),
            data: call.data.clone().unwrap(),
            registrations: vec![0],
        })
        .collect();
    expected_calls.sort_by_key(|call| (call.transaction_index, call.path.clone()));
    let mut read = simple::SolanaResponse {
        blocks: vec![rows.block],
        transactions: rows.transactions,
        logs: rows.logs,
        account_activity: rows.account_activity,
        ..Default::default()
    };
    assert!(!calls.is_empty(), "slot {slot} has no transfer");
    assert_eq!(calls, expected_calls);
    assert_eq!(ordered(&mut read), ordered(&mut expected));
}

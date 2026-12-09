//! The rows and block hashes a page carries, read from HyperSync and from
//! HyperRPC for Uniswap V2 Factory's PairCreated events.

use crate::address_store::test_support::{evm_store, set_of};
use crate::address_store::AddressStore;
use crate::chain_buffer::page::Page;
use crate::ecosystems::evm::fields::BlockField;
use crate::ecosystems::evm::registration::{OnEventRegistrationInput, ParamMeta};
use crate::ecosystems::evm::topic_filter::TopicFilterInput;
use crate::sources::source::Source;
use crate::sources::testing::chain_sources::{
    default_sync_options, events_query, evm_buffer, fetch, hyper_sync_source_with_token, rpc_source,
};

const PAIR_CREATED: &str = "0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9";
const FACTORY: &str = "0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f";

fn param(name: &str, abi_type: &str, indexed: bool) -> ParamMeta {
    ParamMeta {
        name: name.to_string(),
        abi_type: abi_type.to_string(),
        indexed,
        components: None,
    }
}

/// PairCreated with the block number and hash selected, so every page carries
/// the hash of each block an event came from.
fn pair_created() -> OnEventRegistrationInput {
    OnEventRegistrationInput {
        index: 0,
        sighash: Some(PAIR_CREATED.to_string()),
        topic_count: 3,
        event_name: "PairCreated".to_string(),
        contract_name: "UniswapV2Factory".to_string(),
        is_wildcard: false,
        depends_on_addresses: true,
        start_block: None,
        params: vec![
            param("token0", "address", true),
            param("token1", "address", true),
            param("pair", "address", false),
            param("allPairs", "uint256", false),
        ],
        topic_filters: vec![TopicFilterInput {
            topic0: Some(vec![PAIR_CREATED.to_string()]),
            topic1: Some(vec![]),
            topic2: Some(vec![]),
            topic3: Some(vec![]),
        }],
        block_fields: vec![BlockField::Number, BlockField::Hash],
        transaction_fields: vec![],
    }
}

enum Backend {
    HyperSync,
    HyperRpc,
}

fn source_of(backend: Backend, store: &AddressStore) -> Source {
    let token = std::env::var("ENVIO_API_TOKEN").unwrap();
    let buffer = evm_buffer(vec![pair_created()], store, false);
    match backend {
        Backend::HyperSync => hyper_sync_source_with_token(
            "evm",
            "https://eth.hypersync.xyz".to_string(),
            &token,
            &buffer,
        ),
        Backend::HyperRpc => rpc_source(
            format!("https://eth.rpc.hypersync.xyz/{token}"),
            &buffer,
            default_sync_options(),
            5_000,
        ),
    }
}

/// The rows the page carries, the blocks it hashes with their hashes, and the
/// last block it covers.
async fn read(backend: Backend, from_block: u32, to_block: u32) -> (u32, Vec<(i64, String)>, u32) {
    let store = evm_store(&[("UniswapV2Factory", &[FACTORY])]);
    let source = source_of(backend, &store);
    let fetched = fetch(
        &source,
        crate::sources::source::ItemsQuery {
            known_height: to_block + 1_000,
            ..events_query(from_block, Some(to_block), vec![0])
        },
        &set_of(&store, &["UniswapV2Factory"]),
    )
    .await
    .page();
    let buffer = evm_buffer(vec![], &evm_store(&[]), false);
    let page: &Page = &fetched.page;
    let rows = buffer.merge_page(page, 0, true).rows_kept;
    let hashed = buffer.get_block_hashes(0, i64::MAX);
    (
        rows,
        hashed
            .block_numbers
            .into_iter()
            .zip(hashed.hashes)
            .collect(),
        fetched.latest_fetched_block_number,
    )
}

// Uniswap V2 Factory was deployed at block 10000835, so blocks 100 to 110 hold
// none of its events.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs ENVIO_API_TOKEN and network access to eth.hypersync.xyz"]
async fn live_hypersync_hashes_no_block_of_a_range_without_events() {
    assert_eq!(read(Backend::HyperSync, 100, 110).await, (0, vec![], 110));
}

// https://github.com/enviodev/hyperindex/issues/1782
// Far below the checked head blocks, no block is read for the range's
// boundaries.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs ENVIO_API_TOKEN and network access to eth.rpc.hypersync.xyz"]
async fn live_rpc_hashes_no_block_of_a_range_without_events() {
    assert_eq!(read(Backend::HyperRpc, 100, 110).await, (0, vec![], 110));
}

const SINGLE_EVENT_BLOCK: u32 = 17_915_919;
const SINGLE_EVENT_BLOCK_HASH: &str =
    "0xfae821f07390dab171f9487d9c25e7289c5d363fcc24f03b98de295aa621dca5";

// Block 17915919 holds exactly one PairCreated event.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs ENVIO_API_TOKEN and network access to eth.hypersync.xyz"]
async fn live_hypersync_hashes_the_block_of_its_one_event() {
    assert_eq!(
        read(Backend::HyperSync, SINGLE_EVENT_BLOCK, SINGLE_EVENT_BLOCK).await,
        (
            1,
            vec![(
                i64::from(SINGLE_EVENT_BLOCK),
                SINGLE_EVENT_BLOCK_HASH.to_string()
            )],
            SINGLE_EVENT_BLOCK
        )
    );
}

// https://github.com/enviodev/hyperindex/issues/1774
// The selection is the block's number and hash, which the log carries, so no
// header is read and the page holds no parent hash.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "live: needs ENVIO_API_TOKEN and network access to eth.rpc.hypersync.xyz"]
async fn live_rpc_hashes_the_block_of_its_one_event_off_its_log() {
    assert_eq!(
        read(Backend::HyperRpc, SINGLE_EVENT_BLOCK, SINGLE_EVENT_BLOCK).await,
        (
            1,
            vec![(
                i64::from(SINGLE_EVENT_BLOCK),
                SINGLE_EVENT_BLOCK_HASH.to_string()
            )],
            SINGLE_EVENT_BLOCK
        )
    );
}

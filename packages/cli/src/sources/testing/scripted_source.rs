//! A source a test scripts, which only envio-tests makes: the fetch loop
//! calls it like any other source, and every call crosses to JavaScript as a
//! [`ScriptedCall`] through the one `dispatch` function it was made with, on
//! the JavaScript thread in the order it was made ([`JsThread`]). A query
//! arrives as a plain [`ScriptedQuery`]. The test answers with the items it
//! scripts, and the source routes them to the chain's registrations as a real
//! source would: by the event an item names, the partition's addresses and the
//! client filter's gate. It reports the block hashes a real source does, all
//! from one chain that only the test's `reorg` rewrites. A production source
//! never comes through here.

use parking_lot::Mutex;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};

use futures_util::future::BoxFuture;
use napi::Env;
use napi::bindgen_prelude::Function;
use napi_derive::napi;
use tokio::sync::oneshot;

use crate::address_store::{AddressSet, AddressStore};
use crate::chain_buffer::decoded::DecodedEvent;
use crate::chain_buffer::page::{ObservedBlock, Page, PageData};
use crate::chain_buffer::schedule::reaches_reorgable_blocks;
use crate::chain_buffer::simulate_evm::push_simulated_transaction;
use crate::chain_buffer::{Ecosystem, Shared};
use crate::clock::{Clock, ClockHandle};
use crate::indexer::registration::RegistrationNames;
use crate::js_thread::{Delivery, JsCallback, JsThread, run_woken};
use crate::js_value::JsTape;
use crate::sources::data_source::{DataSource, SourceBug};
use crate::sources::failure::SourceFailure;
use crate::sources::heights::feed::{
    HeightDone, HeightOutcome, HeightSource, HeightStream, StreamHandle,
};
use crate::sources::heights::stream::{DownReason, StreamSink, StreamStatus};
use crate::sources::request_stats::RequestStat;
use crate::sources::source::{BlockHashesAnswer, ItemsAnswer, ItemsQuery, SourceFor};

/// An event registration a query fetches for, by name.
#[napi(object, object_from_js = false)]
pub struct ScriptedQueryEvent {
    pub contract_name: String,
    pub event_name: String,
    pub depends_on_addresses: bool,
}

/// An items query as the test reads it.
#[napi(object, object_from_js = false)]
pub struct ScriptedQuery {
    pub partition_id: String,
    pub from_block: u32,
    /// Inclusive. Absent asks for everything from `from_block` on.
    pub to_block: Option<u32>,
    pub retry: u32,
    pub reorgable_from: Option<u32>,
    pub known_height: u32,
    /// The partition's addresses, as the query spells them.
    pub addresses: Vec<String>,
    pub events: Vec<ScriptedQueryEvent>,
    /// The block handlers it fetches blocks for, by name.
    pub block_handlers: Vec<String>,
    pub transaction_handlers: Vec<String>,
    /// Contracts fetched address-free though their registrations depend on
    /// addresses: their items pass the chain's address store instead of the
    /// partition's addresses.
    pub client_filtered_contracts: Option<Vec<String>>,
}

/// An item a test scripts. `payload` is the item as its handler reads it, and
/// reaches every registration the item routes to.
#[napi(object)]
pub struct ScriptedItem {
    pub block_number: u32,
    pub log_index: u32,
    /// `Contract.Event`: the item routes to that event's registrations. Absent
    /// routes it to the chain's scripted event, the one that registers
    /// contracts when `registers`.
    pub event: Option<String>,
    pub src_address: Option<String>,
    pub registers: bool,
    /// Its transaction's index in the page's transactions, when the payload
    /// doesn't carry the transaction itself.
    pub transaction_index: Option<u32>,
    pub payload: JsTape,
}

/// A block a test scripts, for the query's block handlers that run on it.
#[napi(object)]
pub struct ScriptedBlock {
    pub block_number: u32,
    pub payload: JsTape,
}

/// A block as reorg detection compares it.
#[napi(object)]
pub struct ScriptedBlockHash {
    pub block_number: u32,
    pub block_hash: String,
    pub block_timestamp: Option<u32>,
}

/// A test's answer to an items query.
#[napi(object)]
pub struct ScriptedItemsReply {
    pub items: Vec<ScriptedItem>,
    pub blocks: Vec<ScriptedBlock>,
    /// As a JSON-RPC node spells them.
    pub transactions: Vec<serde_json::Map<String, serde_json::Value>>,
    pub latest_fetched_block_number: u32,
    /// Set only by a reply that contradicts the source's own chain.
    pub latest_fetched_block_hash: Option<String>,
    /// The first block each reorg of the source's chain replaced, oldest first.
    pub reorged_from: Vec<u32>,
}

/// What the fetch loop asks of a scripted source. Each call but the last
/// three is answered through the source's `answer*` methods with its `call`.
#[napi(discriminant = "kind", object_from_js = false)]
pub enum ScriptedCall {
    GetHeight {
        call: u32,
    },
    GetItems {
        call: u32,
        query: ScriptedQuery,
    },
    GetBlockHashes {
        call: u32,
        block_numbers: Vec<u32>,
    },
    /// Open or close the source's height stream, which reports through
    /// `pushHeight` and `pushStatus`.
    SetStream {
        enabled: bool,
    },
    OnReorg,
}

#[napi(object)]
pub struct ScriptedSourceInfo {
    /// The chain it serves, in place of the sources config.yaml names.
    pub chain_id: i64,
    pub name: String,
    pub source_for: SourceFor,
    pub polling_interval: u32,
    pub powered_by_hyper_sync: bool,
    pub can_read_block_hashes: bool,
    /// Whether it has a height stream to open.
    pub can_stream: bool,
}

struct PendingItems {
    answer: oneshot::Sender<Result<ItemsAnswer, SourceBug>>,
    query: ItemsQuery,
    address_set: AddressSet,
    /// The page `buildItemsPage` built, which `answerItems` sends.
    built: Option<PageData>,
}

enum Pending {
    Height(HeightDone),
    Items(Box<PendingItems>),
    BlockHashes(oneshot::Sender<Result<BlockHashesAnswer, SourceBug>>),
}

/// The chain a run builds the source into: what its items route by.
pub(crate) struct ScriptedChain {
    pub(crate) shared: Arc<Shared>,
    pub(crate) address_store: AddressStore,
    pub(crate) names: RegistrationNames,
}

struct Inner {
    info: ScriptedSourceInfo,
    dispatch: JsCallback<ScriptedCall>,
    js_thread: Arc<JsThread>,
    clock: Arc<dyn Clock>,
    chain: OnceLock<ScriptedChain>,
    pending: Mutex<HashMap<u32, Pending>>,
    next_call: AtomicU32,
    /// The open stream's sink, while one is open.
    stream: Mutex<Option<Arc<dyn StreamSink>>>,
    /// Its indexer stopped: a call still on its way is dropped, so it can't
    /// reach a source the next run asks of.
    stopped: Arc<AtomicBool>,
}

impl Inner {
    /// Hands `call` to JavaScript, counted busy on the clock until it ran.
    /// The fetch loop's calls arrive right after the step that made them; the
    /// height feed's (a poll, the stream) on JavaScript's next turn, as the
    /// feed's own work.
    fn send(&self, call: ScriptedCall) {
        let is_feeds = matches!(
            call,
            ScriptedCall::GetHeight { .. } | ScriptedCall::SetStream { .. }
        );
        let is_closing = matches!(call, ScriptedCall::SetStream { enabled: false });
        let stopped = self.stopped.clone();
        let dispatch = self.dispatch.clone();
        let delivery: Delivery = Box::new(move |env| {
            if stopped.load(Ordering::SeqCst) && !is_closing {
                return Ok(());
            }
            dispatch.call(env, call)
        });
        if is_feeds {
            self.js_thread
                .deliver_next_turn(self.clock.busy(), delivery);
        } else {
            self.js_thread.deliver(self.clock.busy(), delivery);
        }
    }

    /// A call made after its indexer stopped is dropped here, and its caller
    /// hears so at once.
    fn park(&self, pending: Pending) -> u32 {
        let call = self.next_call.fetch_add(1, Ordering::Relaxed);
        // Checked under the lock `stop` clears the calls with, so a call can't
        // be parked after that clear.
        let mut calls = self.pending.lock();
        if !self.stopped.load(Ordering::SeqCst) {
            calls.insert(call, pending);
        }
        call
    }

    /// The open stream's sink, the lock released before the sink runs.
    fn sink(&self) -> Option<Arc<dyn StreamSink>> {
        self.stream.lock().clone()
    }

    fn take(&self, call: u32) -> Option<Pending> {
        self.pending.lock().remove(&call)
    }

    fn chain(&self) -> napi::Result<&ScriptedChain> {
        self.chain.get().ok_or_else(|| {
            napi::Error::from_reason(
                "The scripted source was answered before a run built its chain.",
            )
        })
    }

    /// The query as the test reads it. The source is bound before its run
    /// asks it anything, so every index names a registration.
    fn describe(&self, query: &ItemsQuery, address_set: &AddressSet) -> ScriptedQuery {
        let names = self.chain.get().map(|chain| &chain.names);
        let named = |indexes: &[u32], list: Option<&Vec<String>>| -> Vec<String> {
            indexes
                .iter()
                .filter_map(|index| list?.get(*index as usize).cloned())
                .collect()
        };
        ScriptedQuery {
            partition_id: query.partition_id.clone(),
            from_block: query.from_block,
            to_block: query.to_block,
            retry: query.retry,
            reorgable_from: query.reorgable_from,
            known_height: query.known_height,
            addresses: address_set.addresses(),
            events: query
                .on_event_registration_indexes
                .iter()
                .filter_map(|index| {
                    let event = names?.events.get(*index as usize)?;
                    Some(ScriptedQueryEvent {
                        contract_name: event.contract_name.clone(),
                        event_name: event.event_name.clone(),
                        depends_on_addresses: event.depends_on_addresses,
                    })
                })
                .collect(),
            block_handlers: named(
                &query.on_block_registration_indexes,
                names.map(|names| &names.blocks),
            ),
            transaction_handlers: named(
                &query.on_transaction_registration_indexes,
                names.map(|names| &names.transactions),
            ),
            client_filtered_contracts: query.client_filtered_contracts.clone(),
        }
    }
}

/// A block's scripted hash: its number's decimal digits, widened to 32
/// bytes, so the hash a test writes as `0x<number>` is the one stored.
pub(crate) fn scripted_block_hash(hash: &str) -> String {
    let digits = hash.strip_prefix("0x").unwrap_or(hash);
    format!("0x{digits:0>64}")
}

/// The hash of a block on a chain that `reorged_from` rewrote: its number, with
/// a letter for the last reorg that replaced it, `a` for the first.
pub(crate) fn block_hash_after_reorgs(block_number: u32, reorged_from: &[u32]) -> String {
    let suffix = match reorged_from.iter().rposition(|from| *from <= block_number) {
        Some(reorg) => ["a", "b", "c", "d", "e", "f"][reorg % 6].repeat(reorg / 6 + 1),
        None => String::new(),
    };
    format!("0x{block_number}{suffix}")
}

/// Routes `reply`'s items to the chain's registrations and builds the page a
/// source answers `query` with. An item no registration of the query takes is
/// described in `dropped`.
fn build_items_page(
    chain: &ScriptedChain,
    query: &ItemsQuery,
    address_set: &AddressSet,
    reply: ScriptedItemsReply,
    dropped: &mut Vec<String>,
) -> anyhow::Result<PageData> {
    let ecosystem = chain.shared.ecosystem;
    let latest = reply.latest_fetched_block_number;
    // The range's parent and its latest block are both reported, even at one
    // number: a reply that gives them different hashes is a source that
    // contradicted itself within one response.
    let mut observed: Vec<ObservedBlock> = Vec::new();
    let block_of = |block_number: u32, block_hash: String, timestamp: Option<u32>| ObservedBlock {
        block_number: i64::from(block_number),
        block_hash: Some(block_hash),
        block_timestamp: timestamp.map(i64::from),
    };
    let hash_of = |block_number| {
        scripted_block_hash(&block_hash_after_reorgs(block_number, &reply.reorged_from))
    };
    // Only an EVM response names the parent of the range it read.
    if let Some(parent) = query.from_block.checked_sub(1)
        && ecosystem == Ecosystem::Evm
    {
        observed.push(block_of(parent, hash_of(parent), None));
    }
    observed.push(block_of(
        latest,
        reply
            .latest_fetched_block_hash
            .as_deref()
            .map_or_else(|| hash_of(latest), scripted_block_hash),
        Some(latest),
    ));
    // A real source returns the header of every block a matched item came
    // from, and of every block of a range that can still be reorged. Fuel
    // doesn't reorg, and its source reads no more blocks at the head.
    let reads_every_block = ecosystem != Ecosystem::Fuel
        && reaches_reorgable_blocks(
            query.to_block.map(i64::from),
            query.reorgable_from.map(i64::from),
        );
    let every_block = reads_every_block
        .then_some(query.from_block..=latest)
        .into_iter()
        .flatten();
    let mut observed_numbers: HashSet<i64> =
        observed.iter().map(|block| block.block_number).collect();
    let transaction_blocks = reply
        .transactions
        .iter()
        .map(|transaction| {
            transaction
                .get("blockNumber")
                .and_then(serde_json::Value::as_str)
                .and_then(|number| u32::from_str_radix(number.trim_start_matches("0x"), 16).ok())
                .ok_or_else(|| anyhow::anyhow!("a scripted transaction has no hex blockNumber"))
        })
        .collect::<anyhow::Result<Vec<u32>>>()?;
    for block_number in reply
        .items
        .iter()
        .map(|item| item.block_number)
        .chain(reply.blocks.iter().map(|block| block.block_number))
        .chain(transaction_blocks)
        .chain(every_block)
    {
        if observed_numbers.insert(i64::from(block_number)) {
            observed.push(block_of(
                block_number,
                hash_of(block_number),
                Some(block_number),
            ));
        }
    }
    let mut page = PageData::of_observed_blocks(ecosystem, &observed)
        .map_err(|error| anyhow::anyhow!("{error}"))?;

    let names = &chain.names;
    let client_filtered = query.client_filtered_contracts.as_deref().unwrap_or(&[]);
    let is_fetched_for = |item: &ScriptedItem, index: usize| {
        let event = &names.events[index];
        match &item.src_address {
            Some(address) if event.depends_on_addresses => {
                let block = i64::from(item.block_number);
                if client_filtered.contains(&event.contract_name) {
                    chain
                        .address_store
                        .make_set(event.contract_name.clone(), None)
                        .contains_at(address.clone(), event.contract_name.clone(), block)
                } else {
                    address_set.contains_at(address.clone(), event.contract_name.clone(), block)
                }
            }
            _ => true,
        }
    };
    for item in reply.items {
        let routed: Vec<usize> = match &item.event {
            None => {
                let scripted: Vec<usize> = names
                    .events
                    .iter()
                    .enumerate()
                    .filter(|(_, event)| event.is_scripted && event.registers == item.registers)
                    .map(|(index, _)| index)
                    .collect();
                if scripted.is_empty() {
                    anyhow::bail!(
                        "An item names no event, so it goes to the chain's scripted event, but \
                         chain {} has none, as it has no contracts. Name the item's event, or \
                         give the chain a contract.",
                        names.chain_id
                    );
                }
                scripted
            }
            Some(name) => {
                let named: Vec<usize> = names
                    .events
                    .iter()
                    .enumerate()
                    .filter(|(_, event)| {
                        !event.is_scripted
                            && format!("{}.{}", event.contract_name, event.event_name) == *name
                    })
                    .map(|(index, _)| index)
                    .collect();
                if named.is_empty() {
                    let mut registered = BTreeSet::new();
                    let listed: Vec<String> = names
                        .events
                        .iter()
                        .filter(|event| !event.is_scripted)
                        .map(|event| format!("\"{}.{}\"", event.contract_name, event.event_name))
                        .filter(|name| registered.insert(name.clone()))
                        .collect();
                    anyhow::bail!(
                        "An item names event \"{name}\", but chain {} has no handler registered \
                         for it. Registered: {}",
                        names.chain_id,
                        listed.join(", ")
                    );
                }
                named
            }
        };
        let fetched: Vec<usize> = routed
            .into_iter()
            .filter(|index| is_fetched_for(&item, *index))
            .collect();
        if fetched.is_empty() {
            dropped.push(format!(
                "block {} log {} from {} by partition {} at {}..{}",
                item.block_number,
                item.log_index,
                item.src_address.as_deref().unwrap_or(""),
                query.partition_id,
                query.from_block,
                latest
            ));
            continue;
        }
        for index in fetched {
            page.decoded.insert(DecodedEvent {
                block_number: u64::from(item.block_number),
                is_block: false,
                log_index: u64::from(item.log_index),
                order_path: Vec::new(),
                registration: u32::try_from(index)?,
                tape: item.payload.clone(),
                transaction_index: item.transaction_index,
                block_from_store: false,
            });
        }
    }
    for block in reply.blocks {
        for index in &query.on_block_registration_indexes {
            let runs = chain
                .shared
                .schedule
                .handler(*index)
                .is_some_and(|handler| handler.runs_on(u64::from(block.block_number)));
            if runs {
                page.decoded.insert(DecodedEvent {
                    block_number: u64::from(block.block_number),
                    is_block: true,
                    log_index: 0,
                    order_path: Vec::new(),
                    registration: *index,
                    tape: block.payload.clone(),
                    transaction_index: None,
                    block_from_store: false,
                });
            }
        }
    }
    if !reply.transactions.is_empty() {
        let mut rows = page.transactions.builder();
        for transaction in &reply.transactions {
            push_simulated_transaction(&mut rows, transaction)?;
        }
        page.add_transactions(rows.finish());
    }
    Ok(page)
}

/// A scripted source, as the fetch loop holds it.
#[napi(namespace = "testing")]
#[derive(Clone)]
pub struct ScriptedSource {
    inner: Arc<Inner>,
}

/// The scripted sources by the chain each serves.
pub(crate) fn scripted_sources_by_chain(
    sources: &[&ScriptedSource],
) -> HashMap<i64, Vec<ScriptedSource>> {
    let mut by_chain: HashMap<i64, Vec<ScriptedSource>> = HashMap::new();
    for source in sources {
        by_chain
            .entry(source.inner.info.chain_id)
            .or_default()
            .push((*source).clone());
    }
    by_chain
}

impl ScriptedSource {
    /// The chain the run built the source into. A source serves one run.
    pub(crate) fn bind(&self, chain: ScriptedChain) -> Result<(), String> {
        self.inner
            .chain
            .set(chain)
            .map_err(|_| "A scripted source serves one run: make a new one for each.".to_string())
    }

    pub(crate) fn data_source(&self) -> Arc<dyn DataSource> {
        Arc::new(self.clone())
    }
}

#[napi(namespace = "testing")]
impl ScriptedSource {
    #[napi(factory)]
    pub fn make(
        env: Env,
        info: ScriptedSourceInfo,
        clock: &ClockHandle,
        dispatch: Function<ScriptedCall, ()>,
    ) -> napi::Result<ScriptedSource> {
        Ok(ScriptedSource {
            inner: Arc::new(Inner {
                info,
                dispatch: JsCallback::new(dispatch.create_ref()?),
                js_thread: JsThread::of(env)?,
                clock: clock.clock(),
                chain: OnceLock::new(),
                pending: Mutex::new(HashMap::new()),
                next_call: AtomicU32::new(0),
                stream: Mutex::new(None),
                stopped: Arc::default(),
            }),
        })
    }

    #[napi]
    pub fn answer_height(
        &self,
        env: Env,
        call: u32,
        height: u32,
        request_stats: Vec<RequestStat>,
    ) -> napi::Result<()> {
        if let Some(Pending::Height(done)) = self.inner.take(call) {
            done(Ok(HeightOutcome {
                result: Ok(u64::from(height)),
                request_stats,
            }));
        }
        run_woken(env)
    }

    /// Builds the page `reply` answers the items query `call` with, for
    /// `answerItems` to send. A reply that can't be built throws and leaves
    /// the query as it was. Returns the items it routed to no registration of
    /// the query, described for the test's failure message.
    #[napi]
    pub fn build_items_page(
        &self,
        call: u32,
        reply: ScriptedItemsReply,
    ) -> napi::Result<Vec<String>> {
        let chain = self.inner.chain()?;
        let mut calls = self.inner.pending.lock();
        // A call the run gave up on, as a stopped run does with every call in
        // flight, takes a late answer and drops it, as a real source's would.
        let Some(Pending::Items(pending)) = calls.get_mut(&call) else {
            return Ok(Vec::new());
        };
        let mut dropped = Vec::new();
        let page = build_items_page(
            chain,
            &pending.query,
            &pending.address_set,
            reply,
            &mut dropped,
        )
        .map_err(|error| napi::Error::from_reason(format!("{error:#}")))?;
        pending.built = Some(page);
        Ok(dropped)
    }

    #[napi]
    pub fn answer_items(
        &self,
        env: Env,
        call: u32,
        latest_fetched_block_number: u32,
        known_height: Option<u32>,
        request_stats: Vec<RequestStat>,
    ) -> napi::Result<()> {
        if let Some(Pending::Items(pending)) = self.inner.take(call) {
            let PendingItems { answer, built, .. } = *pending;
            let page = built.ok_or_else(|| {
                napi::Error::from_reason(format!(
                    "The scripted source answered items query {call} before building its page."
                ))
            })?;
            let _ = answer.send(Ok(ItemsAnswer::Fetched {
                page: Page::from_data(page),
                latest_fetched_block_number,
                known_height,
                request_stats,
            }));
        }
        run_woken(env)
    }

    /// `blocks` are the hashes the lookup found, a test's short ones widened
    /// as an items reply's are.
    #[napi]
    pub fn answer_block_hashes(
        &self,
        env: Env,
        call: u32,
        blocks: Vec<ScriptedBlockHash>,
        request_stats: Vec<RequestStat>,
    ) -> napi::Result<()> {
        let observed: Vec<ObservedBlock> = blocks
            .iter()
            .map(|block| ObservedBlock {
                block_number: i64::from(block.block_number),
                block_hash: Some(scripted_block_hash(&block.block_hash)),
                block_timestamp: block.block_timestamp.map(i64::from),
            })
            .collect();
        let ecosystem = self.inner.chain()?.shared.ecosystem;
        let page = PageData::of_observed_blocks(ecosystem, &observed)?;
        if let Some(Pending::BlockHashes(answer)) = self.inner.take(call) {
            let _ = answer.send(Ok(BlockHashesAnswer::Hashes {
                page: Page::from_data(page),
                request_stats,
            }));
        }
        run_woken(env)
    }

    /// The call failed the way a source does: the failure decides the retry.
    #[napi]
    pub fn fail(
        &self,
        env: Env,
        call: u32,
        failure: SourceFailure,
        request_stats: Vec<RequestStat>,
    ) -> napi::Result<()> {
        match self.inner.take(call) {
            Some(Pending::Height(done)) => done(Ok(HeightOutcome {
                result: Err(failure),
                request_stats,
            })),
            Some(Pending::Items(pending)) => {
                let _ = pending.answer.send(Ok(ItemsAnswer::Failed {
                    failure,
                    request_stats,
                }));
            }
            Some(Pending::BlockHashes(answer)) => {
                let _ = answer.send(Ok(BlockHashesAnswer::Failed {
                    failure,
                    request_stats,
                }));
            }
            None => {}
        }
        run_woken(env)
    }

    /// The call threw instead of answering: a bug in the source, which stops
    /// the indexer.
    #[napi]
    pub fn threw(&self, env: Env, call: u32, message: String) -> napi::Result<()> {
        match self.inner.take(call) {
            Some(Pending::Height(done)) => done(Err(message)),
            Some(Pending::Items(pending)) => {
                let _ = pending.answer.send(Err(message));
            }
            Some(Pending::BlockHashes(answer)) => {
                let _ = answer.send(Err(message));
            }
            None => {}
        }
        run_woken(env)
    }

    #[napi]
    pub fn push_height(&self, env: Env, height: u32) -> napi::Result<()> {
        if let Some(sink) = self.inner.sink() {
            sink.on_height(u64::from(height));
        }
        run_woken(env)
    }

    #[napi]
    pub fn push_live(&self) {
        if let Some(sink) = self.inner.sink() {
            sink.on_status(StreamStatus::Live);
        }
    }

    /// `label` is the reason's metric label (`closed`, `http-401`).
    #[napi]
    pub fn push_down(&self, label: String, detail: Option<String>) -> napi::Result<()> {
        let reason = DownReason::from_label(&label).ok_or_else(|| {
            napi::Error::from_reason(format!(
                "No height stream down reason is labelled {label}. This is a bug in envio: report it at https://github.com/enviodev/hyperindex/issues."
            ))
        })?;
        if let Some(sink) = self.inner.sink() {
            sink.on_status(StreamStatus::Down { reason, detail });
        }
        Ok(())
    }
}

/// Closes the stream when dropped.
struct ScriptedStream {
    inner: Arc<Inner>,
}

impl Drop for ScriptedStream {
    fn drop(&mut self) {
        *self.inner.stream.lock() = None;
        self.inner.send(ScriptedCall::SetStream { enabled: false });
    }
}

impl DataSource for ScriptedSource {
    fn name(&self) -> &str {
        &self.inner.info.name
    }

    fn source_for(&self) -> SourceFor {
        self.inner.info.source_for
    }

    fn powered_by_hyper_sync(&self) -> bool {
        self.inner.info.powered_by_hyper_sync
    }

    fn can_read_block_hashes(&self) -> bool {
        self.inner.info.can_read_block_hashes
    }

    fn on_reorg(&self) {
        self.inner.send(ScriptedCall::OnReorg);
    }

    /// Calls still waiting for JavaScript end unanswered, and the dispatch
    /// function is released after the stream's closing call, on the turn that
    /// carries it.
    fn stop(&self) {
        self.inner.stopped.store(true, Ordering::SeqCst);
        let pending = std::mem::take(&mut *self.inner.pending.lock());
        drop(pending);
        self.inner
            .dispatch
            .release(&self.inner.js_thread, self.inner.clock.busy(), true);
    }

    fn get_items(
        &self,
        query: ItemsQuery,
        address_set: AddressSet,
    ) -> BoxFuture<'static, Result<ItemsAnswer, SourceBug>> {
        let (answer, answered) = oneshot::channel();
        let described = self.inner.describe(&query, &address_set);
        let call = self.inner.park(Pending::Items(Box::new(PendingItems {
            answer,
            query,
            address_set,
            built: None,
        })));
        self.inner.send(ScriptedCall::GetItems {
            call,
            query: described,
        });
        Box::pin(async move {
            answered
                .await
                .unwrap_or_else(|_| Err("The source dropped a call unanswered".to_string()))
        })
    }

    fn get_block_hashes(
        &self,
        block_numbers: Vec<u32>,
    ) -> BoxFuture<'static, Result<BlockHashesAnswer, SourceBug>> {
        let (answer, answered) = oneshot::channel();
        let call = self.inner.park(Pending::BlockHashes(answer));
        self.inner.send(ScriptedCall::GetBlockHashes {
            call,
            block_numbers,
        });
        Box::pin(async move {
            answered
                .await
                .unwrap_or_else(|_| Err("The source dropped a call unanswered".to_string()))
        })
    }

    fn height_source(&self) -> Arc<dyn HeightSource> {
        Arc::new(self.clone())
    }
}

impl HeightSource for ScriptedSource {
    fn name(&self) -> &str {
        &self.inner.info.name
    }

    fn polling_interval_millis(&self) -> u32 {
        self.inner.info.polling_interval
    }

    fn request_height(&self, _clock: &Arc<dyn Clock>, done: HeightDone) {
        let call = self.inner.park(Pending::Height(done));
        self.inner.send(ScriptedCall::GetHeight { call });
    }

    fn height_stream(&self) -> Option<Arc<dyn HeightStream>> {
        self.inner
            .info
            .can_stream
            .then(|| Arc::new(self.clone()) as Arc<dyn HeightStream>)
    }
}

impl HeightStream for ScriptedSource {
    fn open(&self, _clock: Arc<dyn Clock>, sink: Arc<dyn StreamSink>) -> StreamHandle {
        *self.inner.stream.lock() = Some(sink);
        self.inner.send(ScriptedCall::SetStream { enabled: true });
        Box::new(ScriptedStream {
            inner: self.inner.clone(),
        })
    }
}

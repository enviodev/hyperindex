//! The indexer's Prometheus metrics: what a scrape reads, how it renders, and
//! how a split run folds its workers' readings into one. Rust keeps every
//! number it can know itself; JavaScript reports the rest when asked
//! ([`HostReport`]). The text is what dashboards were built on, so its
//! families, labels and number formatting stay exactly as they were.

use indexmap::IndexMap;
use napi_derive::napi;
use serde::{Deserialize, Serialize};

use crate::config_parsing::system_config::VERSION;

pub(crate) const CONTENT_TYPE: &str = "text/plain; version=0.0.4; charset=utf-8";

/// One chain's readings, as Rust has them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChainMetrics {
    pub chain_id: i64,
    pub powered_by_hyper_sync: bool,
    pub first_event_block_number: Option<i64>,
    /// When the chain caught up to its head or end block, in milliseconds
    /// since the epoch.
    pub ready_at: Option<f64>,
    pub num_events_processed: f64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    /// The source's height, not clamped to the end block.
    pub source_block_number: i64,
    /// The last block processing committed: -1 before the first.
    pub progress_block_number: i64,
    /// Unix seconds.
    pub progress_block_time: Option<i64>,
    pub progress_latency_ms: Option<i64>,
    /// The highest block fully fetched: -1 before the first.
    pub buffer_block_number: i64,
    /// Every live registration, an address registered for two contracts
    /// counted twice.
    pub num_addresses: i64,
    /// Contract name and count, in the chain's contract-id order.
    pub addresses_by_contract: Vec<(String, i64)>,
    /// Partition queries in flight.
    pub concurrency: u32,
    pub partitions_count: u32,
    pub buffer_size: u32,
    pub buffer_bytes: f64,
    pub address_store_bytes: f64,
    pub idle_seconds: f64,
    pub waiting_for_new_block_seconds: f64,
    pub querying_seconds: f64,
    pub block_range_fetch_seconds: f64,
    pub parse_seconds: f64,
    pub block_range_fetch_count: f64,
    pub block_range_fetched_events: f64,
    pub block_range_fetched_blocks: f64,
    pub reorg_count: u32,
    pub reorg_detected_block: Option<i64>,
    pub rollback_target_block: Option<i64>,
    /// Rate-limit waits, the one in progress included.
    pub rate_limit_time_ms: f64,
    /// Until the longest rate-limit window in progress resets.
    pub rate_limit_reset_in_ms: Option<f64>,
}

impl ChainMetrics {
    /// Agrees with `processing::chain::Chain::has_processed_to_end_block`,
    /// which is what a live chain is read from.
    pub(crate) fn has_processed_to_end_block(&self) -> bool {
        self.end_block
            .is_some_and(|end_block| self.progress_block_number >= end_block)
    }

    /// The end block once the chain has processed to it, so its progress
    /// reads complete; the source's height otherwise.
    pub(crate) fn known_height(&self) -> i64 {
        match self.end_block {
            Some(end_block) if self.has_processed_to_end_block() => end_block,
            _ => self.source_block_number,
        }
    }

    pub(crate) fn is_ready(&self) -> bool {
        self.ready_at.is_some()
    }

    pub(crate) fn latest_processed_block(&self) -> Option<i64> {
        (self.progress_block_number != -1).then_some(self.progress_block_number)
    }

    pub(crate) fn latest_fetched_block_number(&self) -> i64 {
        self.buffer_block_number.max(0)
    }
}

/// One method's requests on one source, summed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceRequestMetrics {
    pub source: String,
    pub chain_id: i64,
    pub method: String,
    pub count: u32,
    pub seconds: f64,
    /// None for methods whose responses aren't measured in blocks: they
    /// render no block series at all.
    pub response_blocks: Option<i64>,
    pub empty_response_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceHeightMetrics {
    pub source: String,
    pub chain_id: i64,
    pub height: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceHeightStreamMetrics {
    pub source: String,
    pub chain_id: i64,
    pub connect_count: u32,
    pub disconnects_by_reason: Vec<(String, u32)>,
}

/// Per contract and event, summed over every chain.
#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandlerMetrics {
    pub contract: String,
    pub event: String,
    pub processing_seconds: f64,
    pub processing_count: f64,
    /// Wall-clock preload time: overlapping preloads of one handler count
    /// once.
    pub preload_seconds: f64,
    pub preload_count: f64,
    /// Per call, so it exceeds `preload_seconds` under parallel execution.
    pub preload_seconds_total: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectMetrics {
    pub effect: String,
    pub scope: String,
    pub call_seconds: f64,
    pub call_seconds_total: f64,
    pub call_count: f64,
    pub active_calls_count: f64,
    pub queue_count: f64,
    pub queue_wait_seconds: f64,
    /// `queue_count` is a delivery's backlog, reported at 0 as well.
    pub is_delivery: bool,
    pub invalidations_count: f64,
    /// None for an effect that doesn't persist its cache.
    pub cache_count: Option<f64>,
    /// How many of `cache_count`'s rows the storage held when the process
    /// started, so workers that read the same rows count them once.
    pub cache_count_at_start: f64,
    pub retry_count: f64,
    pub timeout_count: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageLoadMetrics {
    pub operation: String,
    pub storage: String,
    /// Wall-clock load time: overlapping loads of one operation count once.
    pub seconds: f64,
    pub seconds_total: f64,
    pub count: f64,
    pub where_size: f64,
    pub size: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageWriteMetrics {
    pub storage: String,
    pub seconds: f64,
    pub count: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPruneMetrics {
    pub entity: String,
    pub seconds: f64,
    pub count: f64,
}

/// What only JavaScript counts: handlers, effects and storage calls. Each
/// total is cumulative since the process started.
#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCounters {
    pub preload_seconds: f64,
    pub processing_seconds: f64,
    pub processing_stalled_on_storage_write_seconds: f64,
    pub handlers: Vec<HandlerMetrics>,
    pub effects: Vec<EffectMetrics>,
    pub storage_loads: Vec<StorageLoadMetrics>,
    pub storage_writes: Vec<StorageWriteMetrics>,
    pub history_prunes: Vec<HistoryPruneMetrics>,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeapSpace {
    pub space: String,
    pub size: f64,
    pub used: f64,
    pub available: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveResources {
    pub resource_type: String,
    pub count: f64,
}

#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GcPauses {
    /// One of major, minor, incremental or weakcb.
    pub kind: String,
    pub count: f64,
    pub seconds: f64,
}

/// One Node process's runtime readings at one moment.
#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSample {
    pub cpu_user_seconds: f64,
    pub cpu_system_seconds: f64,
    pub process_start_time_seconds: f64,
    pub resident_memory_bytes: f64,
    pub heap_total_bytes: f64,
    pub heap_used_bytes: f64,
    pub external_memory_bytes: f64,
    pub event_loop_utilization: f64,
    pub event_loop_lag_mean_seconds: f64,
    pub event_loop_lag_min_seconds: f64,
    pub event_loop_lag_max_seconds: f64,
    pub event_loop_lag_stddev_seconds: f64,
    pub event_loop_lag_p50_seconds: f64,
    pub event_loop_lag_p90_seconds: f64,
    pub event_loop_lag_p99_seconds: f64,
    pub heap_spaces: Vec<HeapSpace>,
    pub active_resources: Vec<ActiveResources>,
    pub gc: Vec<GcPauses>,
    pub node_version: String,
}

/// JavaScript's answer when asked for its numbers.
#[napi(object, object_to_js = false)]
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostReport {
    pub counters: HostCounters,
    pub runtime: RuntimeSample,
}

/// Every reading of a run at one moment: one process's, or a split run's
/// workers' merged.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    /// Milliseconds since the epoch.
    pub start_time: f64,
    /// When the snapshot was taken, so a scrape can be dated.
    pub metric_time: f64,
    /// Measured on the run's clock, not as `metric_time - start_time`: a
    /// wall-clock correction would otherwise skew the shares derived from it.
    pub elapsed_seconds: f64,
    pub target_buffer_size: f64,
    pub is_in_reorg_threshold: bool,
    /// The process has got as far as it can without the run's leave: what a
    /// supervisor reads to decide a split run may go realtime as one.
    pub has_arrived_at_head: bool,
    pub rollback_enabled: bool,
    pub max_batch_size: u32,
    pub processing_stalled_on_fetch_seconds: f64,
    pub rollback_seconds: f64,
    pub rollback_count: u32,
    pub rollback_events_count: f64,
    pub chains: Vec<ChainMetrics>,
    pub source_requests: Vec<SourceRequestMetrics>,
    /// A source with no height yet is left out.
    pub source_heights: Vec<SourceHeightMetrics>,
    /// Every source a wait asked for a height stream, one that never
    /// connected included.
    pub source_height_streams: Vec<SourceHeightStreamMetrics>,
    pub host: HostCounters,
}

/// What a worker sends its supervisor: its snapshot and its own runtime.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkerReport {
    pub snapshot: Snapshot,
    pub runtime: RuntimeSample,
}

/// The clock and the buffer target of a merged snapshot: both belong to the
/// run rather than to any of its workers, and the target is what the run was
/// configured with rather than anything a worker could add up to.
pub(crate) struct RunReading {
    pub start_time: f64,
    pub metric_time: f64,
    pub elapsed_seconds: f64,
    pub target_buffer_size: f64,
}

/// Folds items that share a key into one, keeping first-seen order so a
/// rendered series doesn't reshuffle between scrapes.
fn sum_by_key<T, K: std::hash::Hash + Eq>(
    items: impl IntoIterator<Item = T>,
    key: impl Fn(&T) -> K,
    add: impl Fn(&mut T, T),
) -> Vec<T> {
    let mut by_key: IndexMap<K, T> = IndexMap::new();
    for item in items {
        match by_key.entry(key(&item)) {
            indexmap::map::Entry::Occupied(mut existing) => add(existing.get_mut(), item),
            indexmap::map::Entry::Vacant(vacant) => {
                vacant.insert(item);
            }
        }
    }
    by_key.into_values().collect()
}

/// Combines a split run's worker snapshots into the one an unsplit run would
/// have produced. Series keyed by chain concatenate, since a chain belongs to
/// exactly one worker; series keyed by name are summed, since every worker
/// runs the same handlers and effects over its own chains.
pub(crate) fn merge(snapshots: &[Snapshot], run: &RunReading) -> Snapshot {
    let every = |read: fn(&Snapshot) -> bool| !snapshots.is_empty() && snapshots.iter().all(read);
    let sum = |read: fn(&Snapshot) -> f64| snapshots.iter().map(read).sum::<f64>();
    fn concat<T: Clone>(snapshots: &[Snapshot], read: fn(&Snapshot) -> &Vec<T>) -> Vec<T> {
        snapshots
            .iter()
            .flat_map(|s| read(s).iter().cloned())
            .collect()
    }
    let hosts: Vec<&HostCounters> = snapshots.iter().map(|s| &s.host).collect();
    fn concat_host<T: Clone>(
        hosts: &[&HostCounters],
        read: fn(&HostCounters) -> &Vec<T>,
    ) -> Vec<T> {
        hosts.iter().flat_map(|h| read(h).iter().cloned()).collect()
    }
    Snapshot {
        start_time: run.start_time,
        metric_time: run.metric_time,
        elapsed_seconds: run.elapsed_seconds,
        target_buffer_size: run.target_buffer_size,
        // Chains cross into the threshold as one indexer, so a run is in it
        // once every process is, the same reading as the arrival below.
        is_in_reorg_threshold: every(|s| s.is_in_reorg_threshold),
        // One process still backfilling speaks for the whole indexer.
        has_arrived_at_head: every(|s| s.has_arrived_at_head),
        rollback_enabled: snapshots.iter().any(|s| s.rollback_enabled),
        max_batch_size: snapshots
            .iter()
            .map(|s| s.max_batch_size)
            .max()
            .unwrap_or(0),
        processing_stalled_on_fetch_seconds: sum(|s| s.processing_stalled_on_fetch_seconds),
        rollback_seconds: sum(|s| s.rollback_seconds),
        rollback_count: snapshots.iter().map(|s| s.rollback_count).sum(),
        rollback_events_count: sum(|s| s.rollback_events_count),
        chains: concat(snapshots, |s| &s.chains),
        source_requests: concat(snapshots, |s| &s.source_requests),
        source_heights: concat(snapshots, |s| &s.source_heights),
        source_height_streams: concat(snapshots, |s| &s.source_height_streams),
        host: HostCounters {
            preload_seconds: hosts.iter().map(|h| h.preload_seconds).sum(),
            processing_seconds: hosts.iter().map(|h| h.processing_seconds).sum(),
            processing_stalled_on_storage_write_seconds: hosts
                .iter()
                .map(|h| h.processing_stalled_on_storage_write_seconds)
                .sum(),
            handlers: sum_by_key(
                concat_host(&hosts, |h| &h.handlers),
                |h| (h.contract.clone(), h.event.clone()),
                |a, b| {
                    a.processing_seconds += b.processing_seconds;
                    a.processing_count += b.processing_count;
                    a.preload_seconds += b.preload_seconds;
                    a.preload_count += b.preload_count;
                    a.preload_seconds_total += b.preload_seconds_total;
                },
            ),
            effects: sum_by_key(
                concat_host(&hosts, |h| &h.effects),
                |e| (e.effect.clone(), e.scope.clone()),
                |a, b| {
                    // Every worker of a cross-chain cache starts from the rows
                    // it already held: those count once, and each worker's own
                    // writes on top. Absent unless some worker persists it.
                    a.cache_count = match (a.cache_count, b.cache_count) {
                        (Some(x), Some(y)) => Some(
                            a.cache_count_at_start.max(b.cache_count_at_start) + x
                                - a.cache_count_at_start
                                + y
                                - b.cache_count_at_start,
                        ),
                        (Some(x), None) => Some(x),
                        (None, y) => y,
                    };
                    a.cache_count_at_start = a.cache_count_at_start.max(b.cache_count_at_start);
                    a.call_seconds += b.call_seconds;
                    a.call_seconds_total += b.call_seconds_total;
                    a.call_count += b.call_count;
                    a.active_calls_count += b.active_calls_count;
                    a.queue_count += b.queue_count;
                    a.queue_wait_seconds += b.queue_wait_seconds;
                    a.is_delivery |= b.is_delivery;
                    a.invalidations_count += b.invalidations_count;
                    a.retry_count += b.retry_count;
                    a.timeout_count += b.timeout_count;
                },
            ),
            storage_loads: sum_by_key(
                concat_host(&hosts, |h| &h.storage_loads),
                |l| (l.storage.clone(), l.operation.clone()),
                |a, b| {
                    a.seconds += b.seconds;
                    a.seconds_total += b.seconds_total;
                    a.count += b.count;
                    a.where_size += b.where_size;
                    a.size += b.size;
                },
            ),
            storage_writes: sum_by_key(
                concat_host(&hosts, |h| &h.storage_writes),
                |w| w.storage.clone(),
                |a, b| {
                    a.seconds += b.seconds;
                    a.count += b.count;
                },
            ),
            history_prunes: sum_by_key(
                concat_host(&hosts, |h| &h.history_prunes),
                |p| p.entity.clone(),
                |a, b| {
                    a.seconds += b.seconds;
                    a.count += b.count;
                },
            ),
        },
    }
}

/// JavaScript's `Math.round`: halves round up, towards positive infinity.
fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.
    } else {
        floor
    }
}

/// A number as JavaScript's `String(number)` spells it, which is what every
/// sample was rendered with.
fn js_number_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value.is_infinite() {
        return if value > 0. { "Infinity" } else { "-Infinity" }.to_string();
    }
    if value == 0. {
        // -0 too.
        return "0".to_string();
    }
    let magnitude = value.abs();
    if (1e-6..1e21).contains(&magnitude) {
        format!("{value}")
    } else {
        // Rust spells the exponent `e21` where JavaScript spells `e+21`.
        let spelled = format!("{value:e}");
        match spelled.split_once('e') {
            Some((mantissa, exponent)) if !exponent.starts_with('-') => {
                format!("{mantissa}e+{exponent}")
            }
            _ => spelled,
        }
    }
}

/// At most 3 decimals; an integral value renders without a fractional part.
pub(crate) fn format_value(value: f64) -> String {
    js_number_string(js_round(value * 1000.) / 1000.)
}

/// Exposition-format escaping for a label value: a raw `"`, `\` or newline in
/// a user-supplied name would otherwise break the scrape.
pub(crate) fn escape_label_value(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}

/// The text being rendered, one metric family after another.
#[derive(Default)]
struct Builder {
    out: String,
}

impl Builder {
    /// A family's HELP and TYPE header, after a blank line.
    fn block(&mut self, name: &str, help: &str, kind: &str) {
        if !self.out.is_empty() {
            self.out.push_str("\n\n");
        }
        self.out
            .push_str(&format!("# HELP {name} {help}\n# TYPE {name} {kind}"));
    }

    fn sample(&mut self, name: &str, labels: &str, value: f64) {
        self.out
            .push_str(&format!("\n{name}{labels} {}", format_value(value)));
    }

    /// A family with a sample per entry, each with its labels rendered.
    fn series<T>(
        &mut self,
        name: &str,
        help: &str,
        kind: &str,
        entries: &[(String, T)],
        value: impl Fn(&T) -> f64,
    ) {
        self.series_opt(name, help, kind, entries, |entry| Some(value(entry)));
    }

    /// Same as `series`, but an entry can opt out of its sample, e.g. a
    /// counter that was never incremented.
    fn series_opt<T>(
        &mut self,
        name: &str,
        help: &str,
        kind: &str,
        entries: &[(String, T)],
        value: impl Fn(&T) -> Option<f64>,
    ) {
        self.block(name, help, kind);
        for (labels, entry) in entries {
            if let Some(value) = value(entry) {
                self.sample(name, labels, value);
            }
        }
    }

    fn single(&mut self, name: &str, help: &str, kind: &str, value: f64) {
        self.block(name, help, kind);
        self.sample(name, "", value);
    }

    fn finish(mut self) -> String {
        self.out.push('\n');
        self.out
    }
}

/// Every per-source series shares this label set: a scrape whose labels
/// disagree between two of them is one nothing can join on.
fn source_labels(source: &str, chain_id: i64, extra: Option<(&str, &str)>) -> String {
    let pair = format!(
        "{{source=\"{}\",chainId=\"{chain_id}\"",
        escape_label_value(source)
    );
    match extra {
        Some((name, value)) => format!("{pair},{name}=\"{}\"}}", escape_label_value(value)),
        None => format!("{pair}}}"),
    }
}

fn int(value: impl Into<i64>) -> f64 {
    #[expect(
        clippy::cast_precision_loss,
        reason = "a block number or a count stays within a JavaScript number"
    )]
    let value = value.into() as f64;
    value
}

/// The `/metrics` body: the indexer's version, then every family of the
/// snapshot when there is one.
pub(crate) fn render(snapshot: Option<&Snapshot>) -> String {
    let mut b = Builder::default();
    b.series(
        "envio_info",
        "Information about the indexer",
        "gauge",
        &[(
            format!("{{version=\"{}\"}}", escape_label_value(VERSION)),
            (),
        )],
        |()| 1.,
    );
    if let Some(snapshot) = snapshot {
        render_snapshot(&mut b, snapshot);
    }
    b.finish()
}

fn render_snapshot(b: &mut Builder, metrics: &Snapshot) {
    let host = &metrics.host;
    let chains: Vec<(String, &ChainMetrics)> = metrics
        .chains
        .iter()
        .map(|m| (format!("{{chainId=\"{}\"}}", m.chain_id), m))
        .collect();
    let handlers: Vec<(String, &HandlerMetrics)> = host
        .handlers
        .iter()
        .map(|s| {
            (
                format!(
                    "{{contract=\"{}\",event=\"{}\"}}",
                    escape_label_value(&s.contract),
                    escape_label_value(&s.event)
                ),
                s,
            )
        })
        .collect();
    let effects: Vec<(String, &EffectMetrics)> = host
        .effects
        .iter()
        .map(|s| {
            (
                format!(
                    "{{effect=\"{}\",scope=\"{}\"}}",
                    escape_label_value(&s.effect),
                    escape_label_value(&s.scope)
                ),
                s,
            )
        })
        .collect();
    let storage_loads: Vec<(String, &StorageLoadMetrics)> = host
        .storage_loads
        .iter()
        .map(|s| {
            (
                format!(
                    "{{operation=\"{}\",storage=\"{}\"}}",
                    escape_label_value(&s.operation),
                    escape_label_value(&s.storage)
                ),
                s,
            )
        })
        .collect();
    let storage_writes: Vec<(String, &StorageWriteMetrics)> = host
        .storage_writes
        .iter()
        .map(|s| {
            (
                format!("{{storage=\"{}\"}}", escape_label_value(&s.storage)),
                s,
            )
        })
        .collect();
    let history_prunes: Vec<(String, &HistoryPruneMetrics)> = host
        .history_prunes
        .iter()
        .map(|s| {
            (
                format!("{{entity=\"{}\"}}", escape_label_value(&s.entity)),
                s,
            )
        })
        .collect();

    // Two sources can share a name (e.g. primary and fallback RPC urls on the
    // same host), so aggregate by label set: duplicate samples would make
    // Prometheus reject the scrape.
    let source_requests: Vec<(String, SourceRequestMetrics)> = {
        let mut by_labels: IndexMap<String, SourceRequestMetrics> = IndexMap::new();
        for s in &metrics.source_requests {
            let labels = source_labels(&s.source, s.chain_id, Some(("method", &s.method)));
            match by_labels.get_mut(&labels) {
                Some(existing) => {
                    existing.count += s.count;
                    existing.seconds += s.seconds;
                    existing.response_blocks = match (existing.response_blocks, s.response_blocks) {
                        (Some(a), Some(b)) => Some(a + b),
                        (some, None) | (None, some) => some,
                    };
                    existing.empty_response_count += s.empty_response_count;
                }
                None => {
                    by_labels.insert(labels, s.clone());
                }
            }
        }
        by_labels.into_iter().collect()
    };
    let sources: Vec<(String, u64)> = {
        let mut by_labels: IndexMap<String, u64> = IndexMap::new();
        for s in &metrics.source_heights {
            let height = by_labels
                .entry(source_labels(&s.source, s.chain_id, None))
                .or_insert(s.height);
            *height = (*height).max(s.height);
        }
        by_labels.into_iter().collect()
    };
    // Zero connects is the one count worth rendering flat: a stream that has
    // never come up, which the disconnects say nothing about, and which is
    // otherwise indistinguishable from a chain never configured to stream.
    let height_stream_connects: Vec<(String, u32)> = {
        let mut by_labels: IndexMap<String, u32> = IndexMap::new();
        for s in &metrics.source_height_streams {
            *by_labels
                .entry(source_labels(&s.source, s.chain_id, None))
                .or_default() += s.connect_count;
        }
        by_labels.into_iter().collect()
    };
    let height_stream_disconnects: Vec<(String, u32)> = {
        let mut by_labels: IndexMap<String, u32> = IndexMap::new();
        for s in &metrics.source_height_streams {
            for (reason, count) in &s.disconnects_by_reason {
                *by_labels
                    .entry(source_labels(
                        &s.source,
                        s.chain_id,
                        Some(("reason", reason)),
                    ))
                    .or_default() += count;
            }
        }
        by_labels.into_iter().collect()
    };

    b.single(
        "envio_process_start_time_seconds",
        "Start time of the process since unix epoch in seconds.",
        "gauge",
        metrics.start_time / 1000.,
    );
    b.single(
        "envio_process_metric_time_seconds",
        "The time these metrics were collected. Use it to tell how fresh a snapshot is, or to measure rates between two snapshots.",
        "gauge",
        metrics.metric_time / 1000.,
    );
    b.single(
        "envio_process_elapsed_seconds",
        "How long the indexer has been running. Divide a cumulative seconds metric by this to get the share of the run it took, eg envio_processing_seconds for time spent in event handlers.",
        "gauge",
        metrics.elapsed_seconds,
    );
    b.single(
        "envio_preload_seconds",
        "Cumulative time spent on preloading entities during batch processing.",
        "counter",
        host.preload_seconds,
    );
    b.single(
        "envio_processing_seconds",
        "Cumulative time spent executing event handlers during batch processing.",
        "counter",
        host.processing_seconds,
    );
    b.single(
        "envio_processing_stalled_on_fetch_seconds",
        "Time the indexer had nothing to process while waiting for events to be fetched. A high rate means fetching is the bottleneck: check the data-source latency and whether it can be queried with more concurrency. Waiting at the chain head for new blocks is not counted.",
        "counter",
        metrics.processing_stalled_on_fetch_seconds,
    );
    b.single(
        "envio_processing_stalled_on_storage_write_seconds",
        "Time the indexer paused processing because too many changes were still waiting to be written. A high rate means storage writes are the bottleneck: check envio_storage_write_seconds and the database performance.",
        "counter",
        host.processing_stalled_on_storage_write_seconds,
    );
    b.series(
        "envio_progress_ready",
        "Whether the chain is fully synced to the head.",
        "gauge",
        &chains,
        |m| if m.is_ready() { 1. } else { 0. },
    );
    // The legacy name, kept for the dashboards built on it.
    b.single(
        "hyperindex_synced_to_head",
        "All chains fully synced",
        "gauge",
        if !metrics.chains.is_empty() && metrics.chains.iter().all(ChainMetrics::is_ready) {
            1.
        } else {
            0.
        },
    );
    b.series(
        "envio_processing_handler_seconds",
        "Cumulative time spent inside individual event handler executions.",
        "counter",
        &handlers,
        |s| s.processing_seconds,
    );
    b.series(
        "envio_processing_handler_total",
        "Total number of individual event handler executions.",
        "counter",
        &handlers,
        |s| s.processing_count,
    );
    b.series(
        "envio_preload_handler_seconds",
        "Wall-clock time spent inside individual preload handler executions.",
        "counter",
        &handlers,
        |s| s.preload_seconds,
    );
    b.series(
        "envio_preload_handler_total",
        "Total number of individual preload handler executions.",
        "counter",
        &handlers,
        |s| s.preload_count,
    );
    b.series(
        "envio_preload_handler_seconds_total",
        "Cumulative time spent inside individual preload handler executions. Can exceed wall-clock time due to parallel execution.",
        "counter",
        &handlers,
        |s| s.preload_seconds_total,
    );
    b.series(
        "envio_fetching_block_range_seconds",
        "Cumulative time spent fetching block ranges.",
        "counter",
        &chains,
        |m| m.block_range_fetch_seconds,
    );
    b.series(
        "envio_fetching_block_range_parse_seconds",
        "Cumulative time spent turning fetched rows into a batch's handler events, including the wait for their block and transaction fields, which are read off the main thread alongside other chains'.",
        "counter",
        &chains,
        |m| m.parse_seconds,
    );
    b.series(
        "envio_fetching_block_range_total",
        "Total number of block range fetch operations.",
        "counter",
        &chains,
        |m| m.block_range_fetch_count,
    );
    b.series(
        "envio_fetching_block_range_events_total",
        "Cumulative number of events fetched across all block range operations.",
        "counter",
        &chains,
        |m| m.block_range_fetched_events,
    );
    b.series(
        "envio_fetching_block_range_size",
        "Cumulative number of blocks covered across all block range fetch operations.",
        "counter",
        &chains,
        |m| m.block_range_fetched_blocks,
    );
    b.series(
        "envio_indexing_known_height",
        "The latest known block number reported by the active indexing source. This value may lag behind the actual chain height, as it is updated only when needed.",
        "gauge",
        &chains,
        |m| int(m.source_block_number),
    );
    b.series(
        "envio_indexing_concurrency",
        "The number of executing concurrent queries to the chain data-source.",
        "gauge",
        &chains,
        |m| int(m.concurrency),
    );
    b.series(
        "envio_indexing_partitions",
        "The number of partitions used to split fetching logic by addresses and block ranges.",
        "gauge",
        &chains,
        |m| int(m.partitions_count),
    );
    b.series(
        "envio_indexing_idle_seconds",
        "The time the indexer source syncing has been idle. A high value may indicate the source sync is a bottleneck.",
        "counter",
        &chains,
        |m| m.idle_seconds,
    );
    b.series(
        "envio_indexing_source_waiting_seconds",
        "The time the indexer has been waiting for new blocks.",
        "counter",
        &chains,
        |m| m.waiting_for_new_block_seconds,
    );
    b.series(
        "envio_indexing_source_querying_seconds",
        "The time spent performing queries to the chain data-source.",
        "counter",
        &chains,
        |m| m.querying_seconds,
    );
    b.series(
        "envio_indexing_source_rate_limited_seconds",
        "The time the chain spent waiting for a data-source rate limit to reset. Rate limits that overlap in time are counted once. A steadily climbing value means the source plan's limits are holding the indexer back.",
        "counter",
        &chains,
        |m| m.rate_limit_time_ms / 1000.,
    );
    b.series(
        "envio_indexing_buffer_size",
        "The current number of items in the indexing buffer.",
        "gauge",
        &chains,
        |m| int(m.buffer_size),
    );
    b.series(
        "envio_indexing_buffer_bytes",
        "The memory the chain's buffer of fetched rows holds.",
        "gauge",
        &chains,
        |m| m.buffer_bytes,
    );
    b.series(
        "envio_indexing_address_store_bytes",
        "The memory the chain's registered addresses and their index hold.",
        "gauge",
        &chains,
        |m| m.address_store_bytes,
    );
    b.single(
        "envio_indexing_target_buffer_size",
        "The indexer-wide target buffer size shared across all chains. The actual number of items in the queue may exceed this value, but the indexer always tries to keep the buffer filled up to this target.",
        "gauge",
        metrics.target_buffer_size,
    );
    b.series(
        "envio_indexing_buffer_block",
        "The highest block number that has been fully fetched by the indexer.",
        "gauge",
        &chains,
        |m| int(m.buffer_block_number),
    );
    b.series_opt(
        "envio_indexing_end_block",
        "The block number to stop indexing at. (inclusive)",
        "gauge",
        &chains,
        |m| m.end_block.map(int),
    );
    b.series_opt(
        "envio_source_request_total",
        "The number of requests made to data sources. Heights pushed by a subscription stream are counted here too, under the heightPush and heightPushIgnored methods.",
        "counter",
        &source_requests,
        |s| (s.count > 0).then(|| int(s.count)),
    );
    // A method with no timing (heightPush only ever records a count) gets no
    // seconds line.
    b.series_opt(
        "envio_source_request_seconds_total",
        "Cumulative time spent on data source requests.",
        "counter",
        &source_requests,
        |s| (s.seconds != 0.).then_some(s.seconds),
    );
    b.series_opt(
        "envio_source_response_blocks_total",
        "The number of blocks a data source returned, summed over its responses. Counted as the source sent them, before the indexer drops the blocks no event needs. Only sources whose responses are measured in blocks report it.",
        "counter",
        &source_requests,
        |s| s.response_blocks.map(int),
    );
    // Flat at zero for any method that reports blocks: a chain scanning ranges
    // it finds nothing in is the reading this exists for, and a series that
    // only appears with the first empty response can't be alerted on.
    b.series_opt(
        "envio_source_response_empty_total",
        "The number of responses that came back with no blocks at all: a range the source scanned and matched nothing in. Compare against envio_source_request_total for the share of requests that returned nothing.",
        "counter",
        &source_requests,
        |s| s.response_blocks.map(|_| int(s.empty_response_count)),
    );
    if !height_stream_connects.is_empty() {
        b.series(
            "envio_source_height_stream_connects_total",
            "The number of times a source's height subscription connected. Compare against the disconnects total, which is absent until the first disconnect and counts as zero while it is: one more connect than disconnects means the stream is up, and equal counts mean it is down and the indexer is polling instead. Zero connects means the stream has not come up, which is the normal reading for a chain that is still backfilling: subscriptions are only opened once a chain reaches the head.",
            "counter",
            &height_stream_connects,
            |count| int(*count),
        );
    }
    if !height_stream_disconnects.is_empty() {
        b.series(
            "envio_source_height_stream_disconnects_total",
            "The number of times a source's height subscription lost a connection, by reason. Failed retries are not counted, so this is outages rather than their length. A rotated disconnect is a connection that served its time; unsubscribed is the source being benched; every other reason ended a connection early.",
            "counter",
            &height_stream_disconnects,
            |count| int(*count),
        );
    }
    b.series(
        "envio_source_known_height",
        "The latest known block number reported by the source. This value may lag behind the actual chain height, as it is updated only when queried.",
        "gauge",
        &sources,
        |height| {
            #[expect(
                clippy::cast_precision_loss,
                reason = "a block number stays within a JavaScript number"
            )]
            let height = *height as f64;
            height
        },
    );
    b.series_opt(
        "envio_reorg_detected_total",
        "Total number of reorgs detected",
        "counter",
        &chains,
        |m| (m.reorg_count > 0).then(|| int(m.reorg_count)),
    );
    b.series_opt(
        "envio_reorg_detected_block",
        "The block number where reorg was detected the last time. This doesn't mean that the block was reorged, this is simply where we found block hash to be different.",
        "gauge",
        &chains,
        |m| m.reorg_detected_block.map(int),
    );
    b.single(
        "envio_reorg_threshold",
        "Whether indexing is currently within the reorg threshold",
        "gauge",
        if metrics.is_in_reorg_threshold {
            1.
        } else {
            0.
        },
    );
    b.single(
        "envio_rollback_enabled",
        "Whether rollback on reorg is enabled",
        "gauge",
        if metrics.rollback_enabled { 1. } else { 0. },
    );
    b.single(
        "envio_rollback_seconds",
        "Rollback on reorg total time.",
        "counter",
        metrics.rollback_seconds,
    );
    b.single(
        "envio_rollback_total",
        "Number of successful rollbacks on reorg",
        "counter",
        int(metrics.rollback_count),
    );
    b.single(
        "envio_rollback_events",
        "Number of events rollbacked on reorg",
        "counter",
        metrics.rollback_events_count,
    );
    b.series(
        "envio_rollback_history_prune_seconds",
        "The total time spent pruning entity history which is not in the reorg threshold.",
        "counter",
        &history_prunes,
        |s| s.seconds,
    );
    b.series(
        "envio_rollback_history_prune_total",
        "Number of successful entity history prunes",
        "counter",
        &history_prunes,
        |s| s.count,
    );
    b.series_opt(
        "envio_rollback_target_block",
        "The block number reorg was rollbacked to the last time.",
        "gauge",
        &chains,
        |m| m.rollback_target_block.map(int),
    );
    b.single(
        "envio_processing_max_batch_size",
        "The maximum number of items to process in a single batch.",
        "gauge",
        int(metrics.max_batch_size),
    );
    b.series(
        "envio_progress_block",
        "The block number of the latest block processed and stored in the database.",
        "gauge",
        &chains,
        |m| int(m.progress_block_number),
    );
    b.series(
        "envio_progress_events",
        "The number of events processed and reflected in the database.",
        "gauge",
        &chains,
        |m| m.num_events_processed,
    );
    b.series_opt(
        "envio_progress_block_time_seconds",
        "Unix timestamp of the block the chain has processed up to. Subtract it from the scrape time for how far behind chain time the indexer is, which stays honest when the data source itself is behind the chain. Best effort in realtime mode, absent during backfill.",
        "gauge",
        &chains,
        |m| m.progress_block_time.map(int),
    );
    b.series_opt(
        "envio_progress_latency",
        "The latency in milliseconds between the latest processed event creation and the time it was written to storage.",
        "gauge",
        &chains,
        |m| m.progress_latency_ms.map(int),
    );
    // An effect never called (e.g. seeded from the persisted cache only) gets
    // no call samples.
    let if_called = |s: &EffectMetrics, value: f64| {
        (s.call_count > 0. || s.active_calls_count > 0.).then_some(value)
    };
    b.series_opt(
        "envio_effect_call_seconds",
        "Processing time taken to call the Effect function.",
        "counter",
        &effects,
        |s| if_called(s, s.call_seconds),
    );
    b.series_opt(
        "envio_effect_call_seconds_total",
        "Cumulative time spent calling the Effect function during the indexing process.",
        "counter",
        &effects,
        |s| if_called(s, s.call_seconds_total),
    );
    b.series_opt(
        "envio_effect_call_total",
        "Cumulative number of runs of the Effect function that finished, retries included.",
        "counter",
        &effects,
        |s| if_called(s, s.call_count),
    );
    b.series_opt(
        "envio_effect_active_calls",
        "The number of Effect function calls that are currently running.",
        "gauge",
        &effects,
        |s| if_called(s, s.active_calls_count),
    );
    b.series_opt(
        "envio_effect_retry_total",
        "Failed attempts of the Effect function scheduled for retry.",
        "counter",
        &effects,
        |s| if_called(s, s.retry_count),
    );
    b.series_opt(
        "envio_effect_timeout_total",
        "Attempts of the Effect function ended by its timeout.",
        "counter",
        &effects,
        |s| if_called(s, s.timeout_count),
    );
    // Only an effect that persists its cache gets a sample, a zero for an
    // existing but empty table included.
    b.series_opt(
        "envio_effect_cache",
        "The number of items in the effect cache.",
        "gauge",
        &effects,
        |s| s.cache_count,
    );
    // Unlike the rest of the effect metrics, invalidations and queue waits
    // keep the effect-only label set, summed across scopes.
    let effect_totals: Vec<(String, (f64, f64))> = {
        let mut by_effect: IndexMap<&str, (f64, f64)> = IndexMap::new();
        for s in &host.effects {
            let totals = by_effect.entry(&s.effect).or_default();
            totals.0 += s.invalidations_count;
            totals.1 += s.queue_wait_seconds;
        }
        by_effect
            .into_iter()
            .map(|(effect, totals)| {
                (
                    format!("{{effect=\"{}\"}}", escape_label_value(effect)),
                    totals,
                )
            })
            .collect()
    };
    b.series_opt(
        "envio_effect_cache_invalidations",
        "The number of effect cache invalidations.",
        "counter",
        &effect_totals,
        |&(invalidations, _)| (invalidations > 0.).then_some(invalidations),
    );
    b.series_opt(
        "envio_effect_queue",
        "The number of effect calls waiting to run: for a delivery, every saved one with no attempt on its way, whether it waits for a rate-limit slot, a retry or its turn in storage.",
        "gauge",
        &effects,
        |s| (s.is_delivery || s.queue_count > 0. || s.queue_wait_seconds > 0.)
            .then_some(s.queue_count),
    );
    b.series_opt(
        "envio_effect_queue_wait_seconds",
        "The time spent waiting in the rate limit queue.",
        "counter",
        &effect_totals,
        |&(_, queue_wait_seconds)| (queue_wait_seconds != 0.).then_some(queue_wait_seconds),
    );
    b.series(
        "envio_storage_load_seconds",
        "Processing time taken to load data from storage.",
        "counter",
        &storage_loads,
        |s| s.seconds,
    );
    b.series(
        "envio_storage_load_seconds_total",
        "Cumulative time spent loading data from storage during the indexing process.",
        "counter",
        &storage_loads,
        |s| s.seconds_total,
    );
    b.series(
        "envio_storage_load_total",
        "Cumulative number of successful storage load operations during the indexing process.",
        "counter",
        &storage_loads,
        |s| s.count,
    );
    b.series(
        "envio_storage_load_where_size",
        "Cumulative number of filter conditions ('where' items) used in storage load operations during the indexing process.",
        "counter",
        &storage_loads,
        |s| s.where_size,
    );
    b.series(
        "envio_storage_load_size",
        "Cumulative number of records loaded from storage during the indexing process.",
        "counter",
        &storage_loads,
        |s| s.size,
    );
    b.series(
        "envio_storage_write_seconds",
        "Cumulative time spent writing batch data to storage.",
        "counter",
        &storage_writes,
        |s| s.seconds,
    );
    b.series(
        "envio_storage_write_total",
        "Cumulative number of successful storage write operations during the indexing process.",
        "counter",
        &storage_writes,
        |s| s.count,
    );
    b.series(
        "envio_indexing_addresses",
        "The number of address registrations on chain, static and dynamic. An address shared by N contracts counts N times.",
        "gauge",
        &chains,
        |m| int(m.num_addresses),
    );
    let contract_addresses: Vec<(String, i64)> = metrics
        .chains
        .iter()
        .flat_map(|m| {
            m.addresses_by_contract.iter().map(|(contract, count)| {
                (
                    format!(
                        "{{chainId=\"{}\",contract=\"{}\"}}",
                        m.chain_id,
                        escape_label_value(contract)
                    ),
                    *count,
                )
            })
        })
        .collect();
    b.series(
        "envio_indexing_contract_addresses",
        "The number of address registrations per contract on chain, static and dynamic. An address shared by N contracts counts N times.",
        "gauge",
        &contract_addresses,
        |count| int(*count),
    );
}

/// A runtime family: its name, its help and how a sample reads it.
type Reading<T> = (&'static str, &'static str, fn(&T) -> f64);

/// The `/metrics/runtime` body: every sample under the worker it came from
/// (`worker="1;137"`), or None for a run that is one process. The names are
/// the ones prom-client's default collectors exposed, so existing dashboards
/// keep working.
pub(crate) fn render_runtime(samples: &[(Option<&str>, &RuntimeSample)]) -> String {
    let samples: Vec<(String, &RuntimeSample)> = samples
        .iter()
        .map(|(worker, sample)| {
            let scope = worker.map_or(String::new(), |worker| {
                format!("worker=\"{}\"", escape_label_value(worker))
            });
            (scope, *sample)
        })
        .collect();
    let mut b = Builder::default();
    let labels = |scope: &str, own: &str| match (scope, own) {
        ("", "") => String::new(),
        ("", own) | (own, "") => format!("{{{own}}}"),
        (scope, own) => format!("{{{scope},{own}}}"),
    };
    let scoped: Vec<(String, &RuntimeSample)> = samples
        .iter()
        .map(|(scope, sample)| (labels(scope, ""), *sample))
        .collect();
    let each = |select: &dyn Fn(&RuntimeSample) -> Vec<(String, f64)>| -> Vec<(String, f64)> {
        samples
            .iter()
            .flat_map(|(scope, sample)| {
                select(sample)
                    .into_iter()
                    .map(|(own, value)| (labels(scope, &own), value))
                    .collect::<Vec<_>>()
            })
            .collect()
    };
    let counters: [Reading<RuntimeSample>; 3] = [
        (
            "process_cpu_user_seconds_total",
            "Total user CPU time spent in seconds.",
            |s| s.cpu_user_seconds,
        ),
        (
            "process_cpu_system_seconds_total",
            "Total system CPU time spent in seconds.",
            |s| s.cpu_system_seconds,
        ),
        (
            "process_cpu_seconds_total",
            "Total user and system CPU time spent in seconds.",
            |s| s.cpu_user_seconds + s.cpu_system_seconds,
        ),
    ];
    for (name, help, value) in counters {
        b.series(name, help, "counter", &scoped, |s| value(s));
    }
    let gauges: [Reading<RuntimeSample>; 13] = [
        (
            "process_start_time_seconds",
            "Start time of the process since unix epoch in seconds.",
            |s| s.process_start_time_seconds,
        ),
        (
            "process_resident_memory_bytes",
            "Resident memory size in bytes.",
            |s| s.resident_memory_bytes,
        ),
        (
            "nodejs_heap_size_total_bytes",
            "Process heap size from Node.js in bytes.",
            |s| s.heap_total_bytes,
        ),
        (
            "nodejs_heap_size_used_bytes",
            "Process heap size used from Node.js in bytes.",
            |s| s.heap_used_bytes,
        ),
        (
            "nodejs_external_memory_bytes",
            "Node.js external memory size in bytes.",
            |s| s.external_memory_bytes,
        ),
        (
            "nodejs_eventloop_utilization",
            "Ratio of time the event loop is active, since process start.",
            |s| s.event_loop_utilization,
        ),
        (
            "nodejs_eventloop_lag_mean_seconds",
            "The mean of the recorded event loop delays.",
            |s| s.event_loop_lag_mean_seconds,
        ),
        (
            "nodejs_eventloop_lag_min_seconds",
            "The minimum recorded event loop delay.",
            |s| s.event_loop_lag_min_seconds,
        ),
        (
            "nodejs_eventloop_lag_max_seconds",
            "The maximum recorded event loop delay.",
            |s| s.event_loop_lag_max_seconds,
        ),
        (
            "nodejs_eventloop_lag_stddev_seconds",
            "The standard deviation of the recorded event loop delays.",
            |s| s.event_loop_lag_stddev_seconds,
        ),
        (
            "nodejs_eventloop_lag_p50_seconds",
            "The 50th percentile of the recorded event loop delays.",
            |s| s.event_loop_lag_p50_seconds,
        ),
        (
            "nodejs_eventloop_lag_p90_seconds",
            "The 90th percentile of the recorded event loop delays.",
            |s| s.event_loop_lag_p90_seconds,
        ),
        (
            "nodejs_eventloop_lag_p99_seconds",
            "The 99th percentile of the recorded event loop delays.",
            |s| s.event_loop_lag_p99_seconds,
        ),
    ];
    for (name, help, value) in gauges {
        b.series(name, help, "gauge", &scoped, |s| value(s));
    }

    let heap_spaces: [Reading<HeapSpace>; 3] = [
        (
            "nodejs_heap_space_size_total_bytes",
            "Process heap space size total from Node.js in bytes.",
            |h| h.size,
        ),
        (
            "nodejs_heap_space_size_used_bytes",
            "Process heap space size used from Node.js in bytes.",
            |h| h.used,
        ),
        (
            "nodejs_heap_space_size_available_bytes",
            "Process heap space size available from Node.js in bytes.",
            |h| h.available,
        ),
    ];
    for (name, help, value) in heap_spaces {
        let entries = each(&|s| {
            s.heap_spaces
                .iter()
                .map(|h| (format!("space=\"{}\"", h.space), value(h)))
                .collect()
        });
        b.series(name, help, "gauge", &entries, |v| *v);
    }

    let active_resources = each(&|s| {
        s.active_resources
            .iter()
            .map(|r| {
                (
                    format!("type=\"{}\"", escape_label_value(&r.resource_type)),
                    r.count,
                )
            })
            .collect()
    });
    b.series(
        "nodejs_active_resources",
        "Number of active resources that are currently keeping the event loop alive, grouped by async resource type.",
        "gauge",
        &active_resources,
        |count| *count,
    );
    b.series(
        "nodejs_active_resources_total",
        "Total number of active resources.",
        "gauge",
        &scoped,
        |s| s.active_resources.iter().map(|r| r.count).sum(),
    );

    let gc: [Reading<GcPauses>; 2] = [
        (
            "nodejs_gc_duration_seconds_sum",
            "Cumulative garbage collection pause time by kind, one of major, minor, incremental or weakcb.",
            |g| g.seconds,
        ),
        (
            "nodejs_gc_duration_seconds_count",
            "Number of garbage collection pauses by kind, one of major, minor, incremental or weakcb.",
            |g| g.count,
        ),
    ];
    for (name, help, value) in gc {
        let entries = each(&|s| {
            s.gc.iter()
                .map(|g| (format!("kind=\"{}\"", g.kind), value(g)))
                .collect()
        });
        b.series(name, help, "counter", &entries, |v| *v);
    }

    let versions = each(&|s| {
        let version = s.node_version.replacen('v', "", 1);
        let parts: Vec<&str> = version.split('.').collect();
        let part = |i: usize| parts.get(i).copied().unwrap_or("0");
        vec![(
            format!(
                "version=\"{}\",major=\"{}\",minor=\"{}\",patch=\"{}\"",
                s.node_version,
                part(0),
                part(1),
                part(2)
            ),
            1.,
        )]
    });
    b.series(
        "nodejs_version_info",
        "Node.js version info.",
        "gauge",
        &versions,
        |v| *v,
    );
    b.finish()
}

#[cfg(test)]
mod tests;

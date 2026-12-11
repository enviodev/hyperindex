use std::collections::{HashMap, VecDeque};

use crate::indexer::metrics::ChainMetrics;

#[napi_derive::napi(object)]
#[derive(Clone, Debug, Default)]
pub struct TuiInfo {
    /// `"evm"`, `"fuel"` or `"svm"`.
    pub ecosystem: String,
    pub version: String,
    pub project_dir: String,
    pub graphql_url: String,
    /// Shown next to the GraphQL link, only while it is the default password.
    pub graphql_password: Option<String>,
    pub dev_console_url: Option<String>,
    pub clickhouse_url: Option<String>,
    /// Where the messages shown under the chains are asked for, and what
    /// with.
    pub envio_app_url: String,
    pub envio_api_token: Option<String>,
    /// The chains config.yaml has on HyperSync, and the rest.
    pub hyper_sync_networks: Vec<i64>,
    pub rpc_networks: Vec<i64>,
}

/// What the display reads of a chain.
#[derive(Clone, Debug, Default)]
pub(super) struct TuiChain {
    pub chain_id: String,
    pub powered_by_hyper_sync: bool,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub first_event_block_number: Option<i64>,
    /// Committed progress; -1 before the first batch.
    pub progress_block_number: i64,
    pub processed_to_endblock: bool,
    pub latest_fetched_block_number: i64,
    /// Clamped to the end block once the chain has processed to it.
    pub known_height: i64,
    /// Raw source height, unlike `known_height`.
    pub source_block_number: i64,
    /// Epoch milliseconds.
    pub timestamp_caught_up_to_head_or_endblock: Option<f64>,
    pub num_events_processed: f64,
    pub rate_limit_time_ms: f64,
    pub rate_limit_reset_in_ms: Option<f64>,
}

impl From<&ChainMetrics> for TuiChain {
    fn from(chain: &ChainMetrics) -> Self {
        TuiChain {
            chain_id: chain.chain_id.to_string(),
            powered_by_hyper_sync: chain.powered_by_hyper_sync,
            start_block: chain.start_block,
            end_block: chain.end_block,
            first_event_block_number: chain.first_event_block_number,
            progress_block_number: chain.progress_block_number,
            processed_to_endblock: chain.has_processed_to_end_block(),
            latest_fetched_block_number: chain.latest_fetched_block_number(),
            known_height: chain.known_height(),
            source_block_number: chain.source_block_number,
            timestamp_caught_up_to_head_or_endblock: chain.ready_at,
            num_events_processed: chain.num_events_processed,
            rate_limit_time_ms: chain.rate_limit_time_ms,
            rate_limit_reset_in_ms: chain.rate_limit_reset_in_ms,
        }
    }
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub(super) struct TuiMessage {
    pub color: MessageColor,
    pub content: String,
}

/// The colours envio's server names its messages by.
#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum MessageColor {
    Primary,
    Secondary,
    Info,
    Danger,
    Success,
    White,
    Gray,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Messages {
    Loading,
    Loaded(Vec<TuiMessage>),
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Progress {
    SearchingForEvents,
    Syncing {
        first_event_block: i64,
        latest_processed_block: i64,
    },
    Synced {
        first_event_block: i64,
        latest_processed_block: i64,
        caught_up_at: f64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Chain {
    pub chain_id: String,
    pub name: Option<String>,
    pub events_processed: f64,
    /// Clamped into `[start_block, to_block]`: the source height is 0 until the
    /// first height fetch lands, and the buffer starts one block below the start
    /// block, so raw values can fall outside the range the bar counts up to.
    pub progress_block: i64,
    pub buffer_block: i64,
    pub to_block: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub powered_by_hyper_sync: bool,
    pub progress: Progress,
    pub latest_fetched_block_number: i64,
    pub known_height: i64,
    pub rate_limit_time_ms: f64,
    pub rate_limit_reset_in_ms: Option<f64>,
}

/// Chain ids name networks only on EVM.
fn chain_name(ecosystem: &str, chain_id: &str) -> Option<String> {
    use crate::config_parsing::chain_helpers::Network;
    if ecosystem != "evm" {
        return None;
    }
    Some(
        match Network::from_network_id(chain_id.parse().ok()?).ok()? {
            Network::EthereumMainnet => "Ethereum".to_string(),
            network => network
                .to_string()
                .split('-')
                .map(|word| {
                    let mut chars = word.chars();
                    chars.next().map_or(String::new(), |first| {
                        first.to_uppercase().chain(chars).collect()
                    })
                })
                .collect::<Vec<_>>()
                .join(" "),
        },
    )
}

impl Chain {
    /// Waits are counted once they pass a second, so a single throttled
    /// request doesn't raise an alarm.
    pub(super) fn is_rate_limited(&self) -> bool {
        self.rate_limit_time_ms > 1000.
    }

    /// The blocks the chain has got through: processed from its first event
    /// once it has one, fetched from its start block until then.
    fn covered_range(&self) -> (i64, i64) {
        match self.progress {
            Progress::Syncing {
                first_event_block,
                latest_processed_block,
            }
            | Progress::Synced {
                first_event_block,
                latest_processed_block,
                ..
            } => (first_event_block, latest_processed_block),
            Progress::SearchingForEvents => (self.start_block, self.latest_fetched_block_number),
        }
    }

    pub(super) fn from_metrics(m: &TuiChain, ecosystem: &str, now: f64) -> Self {
        let first_event_block = m.first_event_block_number.unwrap_or(m.start_block);
        let latest_processed_block = m.progress_block_number;
        let synced = |caught_up_at| Progress::Synced {
            first_event_block,
            latest_processed_block,
            caught_up_at,
        };
        // A chain can reach its head or end block without ever matching an
        // event, so it still renders as synced.
        let progress = if m.processed_to_endblock {
            synced(m.timestamp_caught_up_to_head_or_endblock.unwrap_or(now))
        } else {
            match (
                m.first_event_block_number,
                m.timestamp_caught_up_to_head_or_endblock,
            ) {
                (_, Some(caught_up_at)) => synced(caught_up_at),
                (Some(_), None) => Progress::Syncing {
                    first_event_block,
                    latest_processed_block,
                },
                (None, _) => Progress::SearchingForEvents,
            }
        };
        let to_block = m
            .end_block
            .map_or(m.source_block_number, |end| m.source_block_number.min(end))
            .max(m.start_block);
        let clamp = |block: i64| block.max(m.start_block).min(to_block);
        Chain {
            chain_id: m.chain_id.clone(),
            name: chain_name(ecosystem, &m.chain_id),
            events_processed: m.num_events_processed,
            progress_block: clamp(m.progress_block_number),
            buffer_block: clamp(m.latest_fetched_block_number),
            to_block,
            start_block: m.start_block,
            end_block: m.end_block,
            powered_by_hyper_sync: m.powered_by_hyper_sync,
            progress,
            latest_fetched_block_number: m.latest_fetched_block_number,
            known_height: m.known_height,
            rate_limit_time_ms: m.rate_limit_time_ms,
            rate_limit_reset_in_ms: m.rate_limit_reset_in_ms,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Eta {
    Calculating,
    Syncing(String),
    /// How long this run took to sync; `None` when it resumed already synced.
    Synced(Option<String>),
}

const EVENTS_PER_SECOND_WINDOW_MS: f64 = 60_000.;

#[derive(Clone, Debug)]
pub(super) struct State {
    pub info: TuiInfo,
    /// The run's start, in epoch milliseconds.
    pub start_time: f64,
    pub chains: Vec<Chain>,
    pub messages: Messages,
    /// `(time, total events)` over the last minute.
    samples: VecDeque<(f64, f64)>,
    /// Once every chain has a height and fetched something, the ETA stays on
    /// rather than flickering back to "calculating".
    eta_ready: bool,
    /// The block each chain had covered when first seen. A resumed run's
    /// earlier progress took longer than the time since this start, so it
    /// stays out of the pace.
    covered_at_start: HashMap<String, i64>,
}

impl State {
    pub(super) fn new(info: TuiInfo, start_time: f64) -> Self {
        State {
            info,
            start_time,
            chains: Vec::new(),
            messages: Messages::Loading,
            samples: VecDeque::new(),
            eta_ready: false,
            covered_at_start: HashMap::new(),
        }
    }

    pub(super) fn update(&mut self, chains: &[TuiChain], now: f64) {
        self.chains = chains
            .iter()
            .map(|chain| Chain::from_metrics(chain, &self.info.ecosystem, now))
            .collect();
        for chain in &self.chains {
            self.covered_at_start
                .entry(chain.chain_id.clone())
                .or_insert_with(|| chain.covered_range().1);
        }
        if !self.eta_ready {
            self.eta_ready = self
                .chains
                .iter()
                .all(|chain| chain.known_height > 0 && chain.latest_fetched_block_number > 0);
        }
        while self
            .samples
            .front()
            .is_some_and(|(time, _)| *time < now - EVENTS_PER_SECOND_WINDOW_MS)
        {
            self.samples.pop_front();
        }
        self.samples.push_back((now, self.total_events()));
        // Measured from the last sample before events started moving; two
        // stay so a stall still reads as zero.
        while self.samples.len() > 2 && self.samples[0].1 == self.samples[1].1 {
            self.samples.pop_front();
        }
    }

    pub(super) fn total_events(&self) -> f64 {
        self.chains.iter().map(|chain| chain.events_processed).sum()
    }

    pub(super) fn events_per_second(&self) -> Option<f64> {
        match (self.samples.front(), self.samples.back()) {
            (Some(first), Some(last)) if last.0 > first.0 => {
                Some((last.1 - first.1) / ((last.0 - first.0) / 1000.))
            }
            _ => None,
        }
    }

    /// A supervised run draws before any worker has reported, and a run with
    /// nothing to report hasn't finished syncing.
    pub(super) fn is_fully_synced(&self) -> bool {
        !self.chains.is_empty()
            && self
                .chains
                .iter()
                .all(|chain| matches!(chain.progress, Progress::Synced { .. }))
    }

    fn remaining_blocks(&self) -> i64 {
        self.chains
            .iter()
            .map(|chain| chain.end_block.unwrap_or(chain.known_height) - chain.covered_range().1)
            .sum()
    }

    fn processed_blocks(&self) -> i64 {
        self.chains
            .iter()
            .map(|chain| {
                let (from, to) = chain.covered_range();
                (to - from.max(self.covered_at_start[&chain.chain_id])).max(0)
            })
            .sum()
    }

    pub(super) fn eta(&self, now: f64) -> Eta {
        if self.is_fully_synced() {
            let caught_up_at = self
                .chains
                .iter()
                .filter_map(|chain| match chain.progress {
                    Progress::Synced { caught_up_at, .. } => Some(caught_up_at),
                    _ => None,
                })
                .fold(0., f64::max);
            let took = caught_up_at - self.start_time;
            return Eta::Synced((took > 0.).then(|| super::format::duration(took)));
        }
        let processed = self.processed_blocks();
        if !self.eta_ready || processed <= 0 {
            return Eta::Calculating;
        }
        let elapsed = now - self.start_time;
        let remaining_ms = elapsed / processed as f64 * self.remaining_blocks() as f64;
        Eta::Syncing(super::format::duration(remaining_ms))
    }

    /// The slowest chain's accumulated rate-limit wait, once it passes a second,
    /// with the longest time until any chain's limit resets.
    pub(super) fn rate_limit(&self) -> Option<(f64, f64)> {
        let time_ms = self
            .chains
            .iter()
            .map(|chain| chain.rate_limit_time_ms)
            .fold(0., f64::max);
        let reset_in_ms = self
            .chains
            .iter()
            .filter_map(|chain| chain.rate_limit_reset_in_ms)
            .fold(0., f64::max);
        (time_ms > 1000.).then_some((time_ms, reset_in_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chain_metrics() -> TuiChain {
        TuiChain {
            chain_id: "1".to_string(),
            powered_by_hyper_sync: true,
            start_block: 100,
            end_block: None,
            first_event_block_number: None,
            progress_block_number: -1,
            processed_to_endblock: false,
            latest_fetched_block_number: 99,
            known_height: 0,
            source_block_number: 0,
            timestamp_caught_up_to_head_or_endblock: None,
            num_events_processed: 0.,
            rate_limit_time_ms: 0.,
            rate_limit_reset_in_ms: None,
        }
    }

    /// Every chain is first seen at its start block, as on a fresh run.
    fn state(chains: &[TuiChain], now: f64) -> State {
        let mut state = State::new(TuiInfo::default(), 0.);
        let fresh: Vec<TuiChain> = chains
            .iter()
            .map(|chain| TuiChain {
                chain_id: chain.chain_id.clone(),
                start_block: chain.start_block,
                latest_fetched_block_number: chain.start_block - 1,
                ..chain_metrics()
            })
            .collect();
        state.update(&fresh, 0.);
        state.update(chains, now);
        state
    }

    #[test]
    fn clamps_blocks_into_the_bar_range_before_the_first_height() {
        let chain = Chain::from_metrics(&chain_metrics(), "evm", 0.);
        assert_eq!(
            chain,
            Chain {
                chain_id: "1".to_string(),
                name: Some("Ethereum".to_string()),
                events_processed: 0.,
                progress_block: 100,
                buffer_block: 100,
                to_block: 100,
                start_block: 100,
                end_block: None,
                powered_by_hyper_sync: true,
                progress: Progress::SearchingForEvents,
                latest_fetched_block_number: 99,
                known_height: 0,
                rate_limit_time_ms: 0.,
                rate_limit_reset_in_ms: None,
            }
        );
    }

    // The source height is unknown until the first height fetch lands, so a
    // resumed chain would otherwise render progress beyond the block it counts up to.
    #[test]
    fn keeps_resumed_progress_inside_the_bar_range() {
        let chain = Chain::from_metrics(
            &TuiChain {
                first_event_block_number: Some(150),
                progress_block_number: 400,
                latest_fetched_block_number: 450,
                ..chain_metrics()
            },
            "evm",
            0.,
        );
        assert_eq!(
            (chain.progress_block, chain.buffer_block, chain.to_block),
            (100, 100, 100)
        );
    }

    #[test]
    fn caps_the_bar_at_the_end_block() {
        let chain = Chain::from_metrics(
            &TuiChain {
                end_block: Some(500),
                first_event_block_number: Some(150),
                progress_block_number: 400,
                latest_fetched_block_number: 600,
                known_height: 500,
                source_block_number: 1000,
                ..chain_metrics()
            },
            "evm",
            0.,
        );
        assert_eq!(
            (
                chain.progress_block,
                chain.buffer_block,
                chain.to_block,
                chain.progress
            ),
            (
                400,
                500,
                500,
                Progress::Syncing {
                    first_event_block: 150,
                    latest_processed_block: 400
                }
            )
        );
    }

    #[test]
    fn a_chain_at_its_end_block_without_events_is_synced() {
        let chain = Chain::from_metrics(
            &TuiChain {
                end_block: Some(500),
                progress_block_number: 500,
                processed_to_endblock: true,
                ..chain_metrics()
            },
            "evm",
            42.,
        );
        assert_eq!(
            chain.progress,
            Progress::Synced {
                first_event_block: 100,
                latest_processed_block: 500,
                caught_up_at: 42.,
            }
        );
    }

    // https://github.com/enviodev/hyperindex/issues/1691
    #[test]
    fn a_chain_caught_up_to_head_without_events_is_synced() {
        let at_head = TuiChain {
            progress_block_number: 900,
            latest_fetched_block_number: 900,
            known_height: 900,
            source_block_number: 900,
            timestamp_caught_up_to_head_or_endblock: Some(30_000.),
            ..chain_metrics()
        };
        let state = state(&[at_head], 42_000.);
        assert_eq!(
            (state.chains[0].progress, state.eta(42_000.)),
            (
                Progress::Synced {
                    first_event_block: 100,
                    latest_processed_block: 900,
                    caught_up_at: 30_000.,
                },
                Eta::Synced(Some("30s".to_string()))
            )
        );
    }

    // A chain that reached its end block without an event covered the blocks
    // from its start block, not from genesis, which would make every other
    // chain's remaining blocks look like a sliver of the run.
    #[test]
    fn projects_the_eta_past_a_chain_that_ended_without_events() {
        let ended = TuiChain {
            end_block: Some(500),
            progress_block_number: 500,
            processed_to_endblock: true,
            latest_fetched_block_number: 500,
            known_height: 500,
            source_block_number: 500,
            ..chain_metrics()
        };
        let syncing = TuiChain {
            chain_id: "2".to_string(),
            first_event_block_number: Some(100),
            progress_block_number: 200,
            latest_fetched_block_number: 300,
            known_height: 1100,
            source_block_number: 1100,
            ..chain_metrics()
        };
        // 400 + 100 blocks in 10s, 900 to go.
        assert_eq!(
            state(&[ended, syncing], 10_000.).eta(10_000.),
            Eta::Syncing("18s".to_string())
        );
    }

    #[test]
    fn a_chain_caught_up_to_head_is_synced() {
        let chain = Chain::from_metrics(
            &TuiChain {
                first_event_block_number: Some(150),
                progress_block_number: 900,
                timestamp_caught_up_to_head_or_endblock: Some(7.),
                ..chain_metrics()
            },
            "evm",
            42.,
        );
        assert_eq!(
            chain.progress,
            Progress::Synced {
                first_event_block: 150,
                latest_processed_block: 900,
                caught_up_at: 7.,
            }
        );
    }

    #[test]
    fn no_chains_is_not_synced() {
        assert_eq!(state(&[], 0.).eta(0.), Eta::Calculating);
    }

    #[test]
    fn calculates_until_every_chain_has_a_height() {
        let syncing = TuiChain {
            first_event_block_number: Some(100),
            progress_block_number: 200,
            latest_fetched_block_number: 300,
            known_height: 1100,
            source_block_number: 1100,
            ..chain_metrics()
        };
        let waiting = TuiChain {
            chain_id: "2".to_string(),
            ..chain_metrics()
        };
        assert_eq!(
            state(&[syncing, waiting], 0.).eta(10_000.),
            Eta::Calculating
        );
    }

    #[test]
    fn projects_the_eta_from_the_pace_so_far() {
        let syncing = TuiChain {
            first_event_block_number: Some(100),
            progress_block_number: 200,
            latest_fetched_block_number: 300,
            known_height: 1100,
            source_block_number: 1100,
            ..chain_metrics()
        };
        // 100 blocks in 10s, 900 to go.
        assert_eq!(
            state(&[syncing], 10_000.).eta(10_000.),
            Eta::Syncing("1m 30s".to_string())
        );
    }

    // https://github.com/enviodev/hyperindex/issues/497
    #[test]
    fn projects_the_eta_from_the_pace_since_a_restart() {
        let resumed = |progress_block_number| TuiChain {
            first_event_block_number: Some(100),
            progress_block_number,
            latest_fetched_block_number: progress_block_number,
            known_height: 1_000_100,
            source_block_number: 1_000_100,
            ..chain_metrics()
        };
        let mut state = State::new(TuiInfo::default(), 0.);
        state.update(&[resumed(900_100)], 0.);
        state.update(&[resumed(910_100)], 10_000.);
        // 10,000 blocks in 10s, 90,000 to go.
        assert_eq!(state.eta(10_000.), Eta::Syncing("1m 30s".to_string()));
    }

    // A chain still searching for its first event has covered the blocks it
    // fetched since its start block, not every block since genesis.
    #[test]
    fn projects_the_eta_of_a_chain_searching_from_its_start_block() {
        let searching = TuiChain {
            start_block: 18_000_000,
            latest_fetched_block_number: 18_001_000,
            known_height: 19_000_000,
            source_block_number: 19_000_000,
            ..chain_metrics()
        };
        // 1,000 blocks in 10s, 999,000 to go.
        assert_eq!(
            state(&[searching], 10_000.).eta(10_000.),
            Eta::Syncing("2h 46m".to_string())
        );
    }

    #[test]
    fn reports_the_time_to_the_last_chain_caught_up() {
        let synced = |chain_id: &str, caught_up_at| TuiChain {
            chain_id: chain_id.to_string(),
            first_event_block_number: Some(100),
            progress_block_number: 900,
            timestamp_caught_up_to_head_or_endblock: Some(caught_up_at),
            ..chain_metrics()
        };
        assert_eq!(
            state(&[synced("1", 30_000.), synced("2", 150_000.)], 0.).eta(0.),
            Eta::Synced(Some("2m 30s".to_string()))
        );
    }

    // A run resumed with every chain caught up took no time to sync here, and
    // the earlier runs' time isn't known.
    #[test]
    fn reports_no_sync_time_for_a_run_resumed_synced() {
        let synced = TuiChain {
            first_event_block_number: Some(100),
            progress_block_number: 900,
            timestamp_caught_up_to_head_or_endblock: Some(30_000.),
            ..chain_metrics()
        };
        let mut state = State::new(TuiInfo::default(), 60_000.);
        state.update(&[synced], 61_000.);
        assert_eq!(state.eta(61_000.), Eta::Synced(None));
    }

    #[test]
    fn names_known_evm_chains() {
        let named = |ecosystem, chain_id| chain_name(ecosystem, chain_id);
        assert_eq!(
            [
                named("evm", "1"),
                named("evm", "42161"),
                named("evm", "8453"),
                named("evm", "424242424242"),
                named("fuel", "1"),
            ],
            [
                Some("Ethereum".to_string()),
                Some("Arbitrum One".to_string()),
                Some("Base".to_string()),
                None,
                None,
            ]
        );
    }

    #[test]
    fn measures_events_per_second_over_the_last_minute() {
        let at = |events| TuiChain {
            num_events_processed: events,
            ..chain_metrics()
        };
        let mut state = state(&[at(0.)], 0.);
        assert_eq!(state.events_per_second(), None);
        state.update(&[at(1000.)], 10_000.);
        state.update(&[at(7000.)], 70_000.);
        // The first sample fell out of the window: 6000 events over 60s.
        assert_eq!(state.events_per_second(), Some(100.));
    }

    // Startup takes a while before the first batch lands, and averaging
    // those idle seconds in would understate the rate for the whole first
    // minute.
    #[test]
    fn measures_events_per_second_from_the_first_events() {
        let at = |events| TuiChain {
            num_events_processed: events,
            ..chain_metrics()
        };
        let mut state = state(&[at(0.)], 0.);
        state.update(&[at(0.)], 1_000.);
        state.update(&[at(0.)], 2_000.);
        state.update(&[at(500.)], 3_000.);
        state.update(&[at(1500.)], 4_000.);
        assert_eq!(state.events_per_second(), Some(750.));
    }

    #[test]
    fn surfaces_rate_limits_over_a_second() {
        let limited = |time_ms, reset_in_ms| TuiChain {
            rate_limit_time_ms: time_ms,
            rate_limit_reset_in_ms: reset_in_ms,
            ..chain_metrics()
        };
        assert_eq!(
            (
                state(&[limited(1000., Some(5.))], 0.).rate_limit(),
                state(&[limited(2500., None), limited(10., Some(3000.))], 0.).rate_limit(),
            ),
            (None, Some((2500., 3000.)))
        );
    }
}

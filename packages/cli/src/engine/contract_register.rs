//! contractRegister runs, decided with no I/O: each chain's backlog of blocks
//! with registering events goes to JavaScript one run at a time, and what it
//! answers becomes registered addresses. Its executor is
//! `contract_register_executor.rs`.

use anyhow::Result;
use serde_json::json;

use super::chain::log_notice;
use super::state::{ChainState, IndexerState};
use super::tasks::{Failure, Lent, Task};
use super::{TaskError, TaskResult};
use crate::address_store::AddressRegistration;
use crate::fetching::chain::Chain;
use crate::logger::Level;

/// One run over the front of a chain's backlog.
pub(crate) struct ContractRegisterRun {
    /// The chain's handler thread.
    pub(crate) thread_index: usize,
    pub(crate) chain_index: usize,
    pub(crate) block_numbers: Vec<i64>,
    /// Items it builds at most: it ends at the first block boundary past it.
    pub(crate) target_items: u32,
    /// A rollback since the run started drops what it registers.
    reorg_epoch: u64,
}

/// What JavaScript registered for the run's items.
pub(crate) struct Registered {
    /// The last block the run built: a run stops at the first block boundary
    /// past its item target. `None` when it built nothing.
    pub(crate) last_block: Option<i64>,
    pub(crate) items: usize,
    pub(crate) registrations: Vec<AddressRegistration>,
}

pub(crate) struct ContractRegisterRan {
    pub(crate) run: ContractRegisterRun,
    pub(crate) result: TaskResult<Registered>,
}

const TARGET_ITEMS: u32 = 5_000;

impl IndexerState {
    /// Starts a run over the chain's backlog, unless one is in flight, the
    /// backlog is empty, the run stopped, a reorg takes the chain back, or it is
    /// to leave its thread. What doesn't fit beside a rollback loaded again would
    /// be blamed on the rollback.
    pub(super) fn start_contract_register(&mut self, chain_index: usize) {
        let thread_index = self.handler_thread_of(chain_index);
        let thread = &self.handler_threads[thread_index];
        let is_paused = self.is_paused(chain_index)
            || !thread.takes_work()
            || thread.is_repeating_rollback
            || self.is_leaving(chain_index)
            || (self.runs_one_thing_at_a_time(thread_index)
                && !(thread.is_idle() && !self.is_registering_contracts(thread_index)));
        let chain_state = &mut self.chains[chain_index];
        let fetch_state = &mut chain_state.fetch;
        // The block it stopped at is tried again on its own later.
        let up_to_block = chain_state
            .indexing_error
            .filter(|error| !error.is_running())
            .map_or(i64::MAX, |error| error.at_block - 1);
        let has_none_to_run = fetch_state
            .contract_register_backlog
            .iter()
            .all(|&block_number| block_number > up_to_block);
        if self.stopped || is_paused || has_none_to_run || fetch_state.is_registering_contracts() {
            return;
        }
        let block_numbers = fetch_state.begin_contract_register_run(up_to_block);
        self.tasks
            .push(Task::RunContractRegister(ContractRegisterRun {
                thread_index,
                chain_index,
                block_numbers,
                target_items: chain_state.item_limit.unwrap_or(TARGET_ITEMS),
                reorg_epoch: chain_state.reorg_epoch,
            }));
    }

    pub(super) fn start_contract_registers(&mut self, thread_index: usize) {
        for chain_index in self.handler_threads[thread_index].chain_indexes.clone() {
            self.start_contract_register(chain_index);
        }
    }

    /// Whether a run of any of the thread's chains is in flight.
    pub(super) fn is_registering_contracts(&self, thread_index: usize) -> bool {
        self.handler_threads[thread_index]
            .chain_indexes
            .iter()
            .any(|&chain_index| self.chains[chain_index].fetch.is_registering_contracts())
    }

    /// Registers what the run added, unless a rollback started meanwhile, and
    /// starts the next run over what is left.
    pub(super) fn apply_contract_register(&mut self, lent: &Lent, ran: ContractRegisterRan) {
        let ContractRegisterRan { run, result } = ran;
        let chain_index = run.chain_index;
        let readded = self.chains[chain_index].fetch.end_contract_register_run();
        let registered = match result {
            Ok(registered) => registered,
            Err(TaskError::Stopped) => return,
            Err(TaskError::HandlersCutOff(by)) => {
                if let Some(&block_number) = run.block_numbers.iter().min() {
                    self.handler_threads[run.thread_index]
                        .lost_work
                        .entry(chain_index)
                        .or_insert(block_number);
                }
                self.cut_off_handler_thread(lent, run.thread_index, by);
                return;
            }
            Err(TaskError::Failed(error)) => {
                self.fail(
                    lent,
                    Failure::new(FAILED_MESSAGE, Some(format!("{error:#}"))),
                );
                return;
            }
        };
        let stale = self.is_reorg_stale(chain_index, run.reorg_epoch);
        let chain = &lent.chains[chain_index];
        let chain_state = &mut self.chains[chain_index];
        chain.logger.log(
            Level::TRACE,
            "Finished contractRegister run",
            &json!({
                "blocks": run.block_numbers.len(),
                "lastBlock": registered.last_block,
                "items": registered.items,
                "registrations": registered.registrations.len(),
                "stale": stale,
                "backlog": chain_state.fetch.contract_register_backlog.len(),
            }),
        );
        if !stale {
            // The blocks the run built, but for those a response re-added
            // while it ran.
            let covered: Vec<i64> = match registered.last_block {
                Some(last_block) => run
                    .block_numbers
                    .into_iter()
                    .filter(|block| *block <= last_block && !readded.contains(block))
                    .collect(),
                None => Vec::new(),
            };
            if let Err(error) =
                register_contracts(chain, chain_state, registered.registrations, &covered)
            {
                self.fail(
                    lent,
                    Failure::new(FAILED_MESSAGE, Some(format!("{error:#}"))),
                );
                return;
            }
        }
        self.stage_chain_meta(lent);
        self.plan_fetch(lent);
        let thread_index = self.handler_thread_of(chain_index);
        self.kick_handler_thread(lent, thread_index);
        self.start_contract_registers(thread_index);
    }
}

const FAILED_MESSAGE: &str = "Failed running contractRegister";

/// Registers what a contractRegister run added, the address store keeping
/// each address's earliest registration, and takes the backlog blocks it
/// covered out of the backlog.
fn register_contracts(
    chain: &Chain,
    chain_state: &mut ChainState,
    registrations: Vec<AddressRegistration>,
    covered: &[i64],
) -> Result<()> {
    let count = registrations.len();
    let fetch_state = &mut chain_state.fetch;
    let mut notices = Vec::new();
    if !registrations.is_empty() {
        // A run comes out of no response, so a query claims no further than
        // the chain has fetched or knows of.
        let claim_ceiling = fetch_state
            .known_height
            .max(fetch_state.highest_fetched_block());
        fetch_state
            .register_dynamic_contracts(
                &chain.address_store,
                &mut |notice| notices.push(notice),
                claim_ceiling,
                registrations,
            )
            .map_err(anyhow::Error::msg)?;
    }
    fetch_state.pop_contract_register_backlog(covered);
    for notice in notices {
        log_notice(&chain.logger, notice);
    }
    chain.logger.log(
        Level::TRACE,
        "Registered contracts",
        &json!({
            "registrations": count,
            "partitions": fetch_state.partitions_count(),
            "backlog": fetch_state.contract_register_backlog.len(),
            "addresses": chain.address_store.size(),
        }),
    );
    Ok(())
}

//! contractRegister runs: each chain's backlog of blocks with registering
//! events, handed to JavaScript and turned into registered addresses.

use std::sync::Arc;

use anyhow::Result;
use serde_json::json;

use super::chain::log_notice;
use super::host::{HostAnswer, HostRequest};
use super::state::ChainState;
use super::{Engine, Step};
use crate::address_store::AddressRegistration;
use crate::fetching::chain::Chain;
use crate::js_number::u64_to_js;
use crate::logger::Level;

/// Items one contractRegister run builds at most; a run ends at the first
/// block boundary past it.
const CONTRACT_REGISTER_TARGET_ITEMS: u32 = 5_000;

impl Engine {
    /// At most one run in flight per chain; a run drains the backlog and
    /// kicks fetching and processing after each pass.
    pub(super) fn schedule_contract_register(self: &Arc<Self>, chain_id: u64) {
        let engine = self.clone();
        self.launch(async move { engine.drain_contract_register(chain_id).await });
    }

    async fn drain_contract_register(self: Arc<Self>, chain_id: u64) {
        let Some(chain_index) = self.chain_index(chain_id) else {
            return;
        };
        loop {
            let reorg_epoch = {
                let state = self.state();
                let fetch_state = &state.chains[chain_index].fetch;
                if state.stopped
                    || state.reorg.is_resolving()
                    || fetch_state.contract_register_backlog.is_empty()
                    || fetch_state.is_registering_contracts()
                {
                    return;
                }
                state.reorg_epoch
            };
            let ran = self.run_contract_register(chain_index, reorg_epoch).await;
            self.state().chains[chain_index]
                .fetch
                .end_contract_register_run();
            match ran {
                Ok(()) => {
                    self.stage_chain_meta();
                    self.schedule_fetch();
                    self.schedule_processing();
                }
                Err(error) => {
                    self.fail_step("Failed running contractRegister", error);
                    return;
                }
            }
        }
    }

    /// One run over the front of the chain's backlog. Its result is dropped
    /// when a rollback started meanwhile.
    async fn run_contract_register(&self, chain_index: usize, reorg_epoch: u64) -> Step {
        let chain = &self.chains[chain_index];
        let block_numbers = self.state().chains[chain_index]
            .fetch
            .begin_contract_register_run();
        let built = chain
            .chain_buffer
            .build_contract_registers(&block_numbers, CONTRACT_REGISTER_TARGET_ITEMS)
            .await?;
        let last_block = built.last_block();
        let items = built.meta.len();
        let HostAnswer::Registrations { registrations } = self
            .host
            .ask(|request| HostRequest::RunContractRegister {
                request,
                chain_id: u64_to_js(chain.config.chain_id),
                items: built.hand_over(),
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the run's registrations").into());
        };
        let mut state = self.state();
        let stale = state.is_reorg_stale(reorg_epoch);
        let chain_state = &mut state.chains[chain_index];
        chain.logger.log(
            Level::TRACE,
            "Finished contractRegister run",
            &json!({
                "blocks": block_numbers.len(),
                "lastBlock": last_block,
                "items": items,
                "registrations": registrations.len(),
                "stale": stale,
                "backlog": chain_state.fetch.contract_register_backlog.len(),
            }),
        );
        if !stale {
            let built_block_numbers: Vec<i64> = match last_block {
                Some(last_block) => block_numbers
                    .into_iter()
                    .filter(|block| *block <= last_block)
                    .collect(),
                None => Vec::new(),
            };
            register_contracts(chain, chain_state, registrations, &built_block_numbers)?;
        }
        Ok(())
    }
}

/// Registers what a contractRegister run added, the address store keeping
/// each address's earliest registration, and takes the backlog blocks it
/// covered out of the backlog.
fn register_contracts(
    chain: &Chain,
    chain_state: &mut ChainState,
    registrations: Vec<AddressRegistration>,
    built_block_numbers: &[i64],
) -> Result<()> {
    let count = registrations.len();
    let fetch_state = &mut chain_state.fetch;
    let covered = fetch_state.covered_by_run(built_block_numbers);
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
    fetch_state.pop_contract_register_backlog(&covered);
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

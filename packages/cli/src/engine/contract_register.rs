//! contractRegister runs: each chain's backlog of blocks with registering
//! events, handed to JavaScript and turned into registered addresses.

use std::sync::Arc;

use anyhow::Result;
use serde_json::json;

use super::chain::{Chain, log_notice};
use super::host::{HostAnswer, HostRequest};
use super::{Engine, Step};
use crate::address_store::AddressRegistration;
use crate::js_number::u64_to_js;
use crate::logger::Level;

/// Items one contractRegister run builds at most; a run ends at the first
/// block boundary past it.
const CONTRACT_REGISTER_TARGET_ITEMS: u32 = 5_000;

impl Engine {
    /// At most one run in flight per chain; a run drains the backlog and
    /// kicks fetching and processing after each pass.
    pub(super) fn schedule_contract_register(self: &Arc<Self>, chain_id: u64) {
        let indexer = self.clone();
        self.launch(async move { indexer.drain_contract_register(chain_id).await });
    }

    pub(super) async fn drain_contract_register(self: Arc<Self>, chain_id: u64) {
        let Some(chain) = self.chain(chain_id) else {
            return;
        };
        loop {
            let epoch = self.run().epoch;
            let has_backlog = !chain
                .fetch
                .fetch_state()
                .contract_register_backlog
                .is_empty();
            if self.fetcher.is_stopped()
                || self.fetcher.is_resolving_reorg()
                || !has_backlog
                || chain.fetch.is_registering_contracts()
            {
                return;
            }
            let ran = self.run_contract_register(chain, epoch).await;
            chain.fetch.end_contract_register_run();
            match ran {
                Ok(()) => {
                    self.stage_chain_meta();
                    self.fetcher.schedule_fetch();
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
    pub(super) async fn run_contract_register(&self, chain: &Chain, epoch: u64) -> Step {
        let block_numbers = chain.fetch.begin_contract_register_run();
        let built = chain
            .fetch
            .chain_buffer
            .build_contract_registers(&block_numbers, CONTRACT_REGISTER_TARGET_ITEMS)
            .await?;
        let last_block = built.last_block();
        let items = built.meta.len();
        let HostAnswer::Registrations { registrations } = self
            .host
            .ask(|request| HostRequest::RunContractRegister {
                request,
                chain_id: u64_to_js(chain.id),
                items: built.hand_over(),
            })
            .await?
        else {
            return Err(anyhow::anyhow!("Expected the run's registrations").into());
        };
        let stale = self.is_stale(epoch);
        chain.logger().log(
            Level::TRACE,
            "Finished contractRegister run",
            &json!({
                "blocks": block_numbers.len(),
                "lastBlock": last_block,
                "items": items,
                "registrations": registrations.len(),
                "stale": stale,
                "backlog": chain.fetch.fetch_state().contract_register_backlog.len(),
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
            register_contracts(chain, registrations, &built_block_numbers)?;
        }
        Ok(())
    }
}

/// Registers what a contractRegister run added, the address store keeping
/// each address's earliest registration, and takes the backlog blocks it
/// covered out of the backlog.
fn register_contracts(
    chain: &Chain,
    registrations: Vec<AddressRegistration>,
    built_block_numbers: &[i64],
) -> Result<()> {
    let count = registrations.len();
    let covered = chain.fetch.covered_by_run(built_block_numbers);
    let mut notices = Vec::new();
    {
        let mut fetch_state = chain.fetch.fetch_state();
        if !registrations.is_empty() {
            // A run comes out of no response, so a query claims no further
            // than the chain has fetched or knows of.
            let claim_ceiling = fetch_state
                .known_height
                .max(fetch_state.highest_fetched_block());
            fetch_state
                .register_dynamic_contracts(
                    &chain.fetch.address_store,
                    &mut |notice| notices.push(notice),
                    claim_ceiling,
                    registrations,
                )
                .map_err(anyhow::Error::msg)?;
        }
        fetch_state.pop_contract_register_backlog(&covered);
    }
    for notice in notices {
        log_notice(chain.logger(), notice);
    }
    let (partitions, backlog) = {
        let fetch_state = chain.fetch.fetch_state();
        (
            fetch_state.partitions_count(),
            fetch_state.contract_register_backlog.len(),
        )
    };
    chain.logger().log(
        Level::TRACE,
        "Registered contracts",
        &json!({
            "registrations": count,
            "partitions": partitions,
            "backlog": backlog,
            "addresses": chain.fetch.address_store.size(),
        }),
    );
    Ok(())
}

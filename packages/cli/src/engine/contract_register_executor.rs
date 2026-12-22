//! contractRegister's executor: builds a run's items from the chain's buffer
//! and asks JavaScript to run the handlers, for the decisions in
//! `contract_register.rs`.

use std::sync::Arc;

use super::contract_register::{ContractRegisterRan, ContractRegisterRun, Registered};
use super::host::{HostAnswer, HostRequest};
use super::tasks::Outcome;
use super::{Engine, Step, StepError};
use crate::js_number::u64_to_js;

/// Items one contractRegister run builds at most; a run ends at the first
/// block boundary past it.
const CONTRACT_REGISTER_TARGET_ITEMS: u32 = 5_000;

impl Engine {
    pub(super) fn run_contract_register(self: &Arc<Self>, run: ContractRegisterRun) {
        let engine = self.clone();
        self.launch(async move {
            let result = match engine.ask_to_register(&run).await {
                Ok(registered) => Ok(registered),
                Err(StepError::Stopped) => Err(None),
                Err(StepError::Failed(error)) => Err(Some(format!("{error:#}"))),
            };
            engine.drive(Outcome::ContractRegisterRan(Box::new(
                ContractRegisterRan { run, result },
            )));
        });
    }

    async fn ask_to_register(&self, run: &ContractRegisterRun) -> Step<Registered> {
        let chain = &self.chains[run.chain_index];
        let built = chain
            .chain_buffer
            .build_contract_registers(&run.block_numbers, CONTRACT_REGISTER_TARGET_ITEMS)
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
        Ok(Registered {
            last_block,
            items,
            registrations,
        })
    }
}

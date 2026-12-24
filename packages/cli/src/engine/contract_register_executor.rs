//! contractRegister's executor: builds a run's items from the chain's buffer
//! and asks JavaScript to run the handlers, for the decisions in
//! `contract_register.rs`.

use std::sync::Arc;

use super::contract_register::{ContractRegisterRan, ContractRegisterRun, Registered};
use super::host::{HostAnswer, HostRequest};
use super::tasks::Outcome;
use super::{Engine, TaskError, TaskResult};
use crate::js_number::u64_to_js;

impl Engine {
    pub(super) fn run_contract_register(self: &Arc<Self>, run: ContractRegisterRun) {
        let engine = self.clone();
        self.launch(async move {
            let result = engine
                .ask_to_register(&run)
                .await
                .map_err(TaskError::into_unfinished);
            engine.drive(Outcome::ContractRegisterRan(Box::new(
                ContractRegisterRan { run, result },
            )));
        });
    }

    async fn ask_to_register(&self, run: &ContractRegisterRun) -> TaskResult<Registered> {
        let chain = &self.chains[run.chain_index];
        let built = chain
            .chain_buffer
            .build_contract_registers(&run.block_numbers, run.target_items)
            .await?;
        let last_block = built.last_block();
        let items = built.meta.len();
        let HostAnswer::Registrations { registrations } = self
            .host(run.thread_index)
            .ask_handlers(|request| HostRequest::RunContractRegister {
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

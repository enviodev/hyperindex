//! Makes the storage fit the config, then reads what the process starts from:
//! builds the storage when there is none, refuses one the config can't
//! continue, adds a chain the config only gained, starts the chains of a
//! `--chain --reset` over, and resolves a `latest` start block the one time a
//! chain's row is written.

use anyhow::{Result, anyhow};
use napi_derive::napi;
use serde_json::json;

use super::config::{Chain, StartBlock, StartupConfig};
use super::config_diff::{
    PerChainCommands, SET_UP_MEANWHILE_MESSAGE, diverged_message, incompatible_message,
    stranded_message,
};
use super::resume_plan::{
    CONFIG_REGISTRATION_BLOCK, OLDER_ENVIO, Plan, Stored, chain_ids_to_reset_when_only_change,
    changed_config_address_paths, new_chain_ids_when_only_change, plan,
};
use crate::address_store::address_key;
use crate::logger::{BoundLogger, Level};
use crate::storage::types::{Addresses, ChainConfig, Frontier, ResumedChain};
use crate::storage::{AddChain, Holding, Initialize, Resumed};

/// What a start needs of the storage.
pub(crate) trait StartupStorage {
    async fn holding(&self) -> Result<Holding>;
    async fn read_stored_config(&self) -> Result<Stored>;
    async fn initialize(&self, input: Initialize) -> Result<()>;
    /// Uploads the saved effect caches, once at initialize.
    async fn upload_effect_cache(&self) -> Result<()>;
    async fn add_chain(&self, input: AddChain) -> Result<()>;
    /// Deletes what is stored of the chains and adds each again, with the
    /// effect caches saved for them.
    async fn reset_chains(&self, inputs: Vec<AddChain>) -> Result<()>;
    async fn resume(&self, chain_ids: &[i64]) -> Result<Resumed>;
    async fn take_over_clickhouse(&self, committed: Frontier) -> Result<()>;
    async fn read_chain_progress(&self, chain_ids: &[i64]) -> Result<Vec<ResumedChain>>;
}

/// Where a `latest` start block reads the chain's head.
pub(crate) trait Heads {
    async fn head(&self, chain: &Chain) -> Result<i64, String>;
}

/// What the start is for.
#[napi(string_enum, js_name = "IndexerPurpose")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    /// A process about to index the config's chains.
    Index,
    /// A split run's supervisor, which indexes none of them: each worker
    /// resumes its own.
    Supervise,
    /// `envio local db-migrate up/setup`.
    Migrate,
}

pub(crate) enum Started {
    Indexing(Box<Resumed>),
    Supervising(Vec<ResumedChain>),
    Migrated,
}

pub(crate) enum StartupError {
    /// A start the operator has to act on, not a failure: what it says is all
    /// they need.
    Refused(String),
    Failed(anyhow::Error),
}

impl From<anyhow::Error> for StartupError {
    fn from(error: anyhow::Error) -> Self {
        StartupError::Failed(error)
    }
}

pub(crate) struct Options {
    pub purpose: Purpose,
    /// Wipes the storage first: `envio start -r`. An isolated process wipes
    /// only the chains it drives: `envio start --chain <id> --reset`.
    pub reset: bool,
    /// Whether every entity belongs to one chain, which lets an existing
    /// schema take a chain in under its own `envio start --chain`.
    pub is_per_chain: bool,
}

struct Commands {
    reset: String,
    run: Option<String>,
    /// Only a per-chain schema can add or reset some of a database's chains,
    /// under an `envio start --chain` naming them.
    can_run_chains_apart: bool,
}

fn commands(config: &StartupConfig, options: &Options) -> Commands {
    let (reset, run) = match options.purpose {
        Purpose::Migrate => (config.command("envio local db-migrate setup"), None),
        Purpose::Index | Purpose::Supervise => {
            let run = config.run_command.name();
            (
                config.command(&format!("{run} -r")),
                Some(config.command(run)),
            )
        }
    };
    Commands {
        reset,
        run,
        can_run_chains_apart: options.is_per_chain,
    }
}

/// `None` when only starting every chain over applies the change.
fn per_chain_commands(
    changed_paths: &[String],
    stored: &Stored,
    config: &StartupConfig,
    commands: &Commands,
) -> Option<PerChainCommands> {
    if !commands.can_run_chains_apart {
        return None;
    }
    let new_chain_ids = new_chain_ids_when_only_change(changed_paths, stored, config);
    if !new_chain_ids.is_empty() {
        return Some(PerChainCommands::AddChains(
            new_chain_ids
                .into_iter()
                .map(|chain_id| config.command(&format!("envio start --chain {chain_id}")))
                .collect(),
        ));
    }
    let reset_chain_ids = chain_ids_to_reset_when_only_change(changed_paths, stored, config);
    (!reset_chain_ids.is_empty()).then(|| {
        let named = reset_chain_ids
            .into_iter()
            .map(|chain_id| format!("--chain {chain_id}"))
            .collect::<Vec<_>>()
            .join(" ");
        PerChainCommands::ResetChains(config.command(&format!("envio start {named} --reset")))
    })
}

pub(crate) async fn start(
    storage: &impl StartupStorage,
    heads: &impl Heads,
    config: &StartupConfig,
    options: &Options,
    logger: &BoundLogger,
) -> Result<Started, StartupError> {
    let commands = commands(config, options);
    let chain_ids: Vec<i64> = config.chains.iter().map(|chain| chain.id).collect();
    let created = prepare(storage, heads, config, options, &commands, logger).await?;
    Ok(match options.purpose {
        Purpose::Migrate => Started::Migrated,
        Purpose::Supervise => Started::Supervising(storage.read_chain_progress(&chain_ids).await?),
        Purpose::Index => {
            let resumed = storage.resume(&chain_ids).await?;
            let changed_paths = changed_config_address_paths(config, &resumed.addresses);
            if !changed_paths.is_empty() {
                let stored = storage.read_stored_config().await?;
                return Err(StartupError::Refused(incompatible_message(
                    &changed_paths,
                    &commands.reset,
                    commands.run.as_deref(),
                    config.has_clickhouse,
                    per_chain_commands(&changed_paths, &stored, config, &commands).as_ref(),
                )));
            }
            storage
                .take_over_clickhouse(
                    resumed
                        .chains
                        .iter()
                        .map(|chain| (chain.id, chain.checkpoint_id))
                        .collect::<Frontier>(),
                )
                .await?;
            if !created {
                let progress: serde_json::Map<String, serde_json::Value> = resumed
                    .chains
                    .iter()
                    .map(|chain| (chain.id.to_string(), chain.progress_block.into()))
                    .collect();
                logger.log(
                    Level::INFO,
                    "Successfully resumed indexing state! Continuing from the last checkpoint.",
                    &json!({ "progress": progress }),
                );
            }
            Started::Indexing(Box::new(resumed))
        }
    })
}

/// Whether every chain starts from nothing, rather than resumes.
async fn prepare(
    storage: &impl StartupStorage,
    heads: &impl Heads,
    config: &StartupConfig,
    options: &Options,
    commands: &Commands,
    logger: &BoundLogger,
) -> Result<bool, StartupError> {
    let holding = if options.reset && !config.isolated {
        Holding::Nothing
    } else {
        storage.holding().await?
    };
    match holding {
        Holding::Stranded => Err(StartupError::Refused(stranded_message(&commands.reset))),
        Holding::Nothing if config.isolated => Err(StartupError::Refused(
            "`envio start --chain` needs a database that is already set up. Run `envio local \
             db-migrate up` once with the full config, then start a process per chain."
                .to_string(),
        )),
        Holding::Nothing => {
            logger.log(
                Level::INFO,
                "Initializing the indexer storage...",
                &json!({}),
            );
            let waits_on_a_head = config
                .chains
                .iter()
                .any(|chain| chain.start_block == StartBlock::Latest);
            let mut chains = Vec::with_capacity(config.chains.len());
            let mut addresses = Addresses::default();
            for chain in &config.chains {
                // The one time this chain's row is written: every later resume
                // reads `envio_chains.start_block` back verbatim.
                let start_block = resolved_start_block(heads, chain).await?;
                chains.push(chain_row(config, chain, start_block)?);
                addresses.extend_from(&config_address_rows(config, chain)?);
            }
            // The head answers when it does, and another indexer can set the
            // storage up meanwhile: it's checked again before it's built over.
            if waits_on_a_head && !options.reset && storage.holding().await? != Holding::Nothing {
                return Err(StartupError::Refused(SET_UP_MEANWHILE_MESSAGE.to_string()));
            }
            storage
                .initialize(Initialize {
                    chains,
                    envio_info: config.envio_info.to_string(),
                    contract_names: config.contract_names.clone(),
                    addresses,
                })
                .await?;
            storage.upload_effect_cache().await?;
            logger.log(
                Level::INFO,
                "The indexer storage is ready. Starting indexing!",
                &json!({}),
            );
            Ok(true)
        }
        Holding::Initialized | Holding::Diverged | Holding::Outdated => {
            logger.log(Level::INFO, "Found existing indexer storage.", &json!({}));
            let stored = storage.read_stored_config().await?;
            let incompatible = |changed_paths: Vec<String>| {
                // An `envio start --chain` run meets the same storage, and is
                // refused for it before it adds or resets anything.
                let per_chain_commands = if holding == Holding::Initialized {
                    per_chain_commands(&changed_paths, &stored, config, commands)
                } else {
                    None
                };
                StartupError::Refused(incompatible_message(
                    &changed_paths,
                    &commands.reset,
                    commands.run.as_deref(),
                    config.has_clickhouse,
                    per_chain_commands.as_ref(),
                ))
            };
            // Nothing stored of a chain that starts over is kept, so only what
            // every chain shares has to match.
            let continued_chains = if options.reset {
                &[]
            } else {
                &config.chains[..]
            };
            match plan(
                &stored,
                &config.envio_info,
                continued_chains,
                &config.contract_names,
                config.isolated,
            ) {
                Plan::Incompatible(changed_paths) => return Err(incompatible(changed_paths)),
                // After Incompatible: a config change is reported first, since
                // its message names what to revert.
                _ if holding == Holding::Diverged => {
                    return Err(StartupError::Refused(diverged_message(&commands.reset)));
                }
                _ if holding == Holding::Outdated => {
                    return Err(incompatible(vec![OLDER_ENVIO.to_string()]));
                }
                Plan::Resume if !options.reset => {}
                Plan::AddChain(chain) => {
                    logger.log(
                        Level::INFO,
                        "Adding the chain to the existing indexer storage...",
                        &json!({ "chainId": chain.id }),
                    );
                    storage
                        .add_chain(new_chain(heads, config, chain).await?)
                        .await?;
                }
                Plan::Resume => {
                    // Every head first: one that never answers leaves the
                    // stored chains as they were.
                    let mut chains = Vec::with_capacity(config.chains.len());
                    for chain in &config.chains {
                        chains.push(new_chain(heads, config, chain).await?);
                    }
                    logger.log(
                        Level::INFO,
                        "Deleting the data of the chains named with --chain, to index them again \
                         from their start block. The other chains keep theirs.",
                        &json!({
                            "chainIds": config.chains.iter().map(|chain| chain.id).collect::<Vec<_>>(),
                        }),
                    );
                    storage.reset_chains(chains).await?;
                    return Ok(true);
                }
            }
            Ok(false)
        }
    }
}

/// A chain as it's first stored.
async fn new_chain(
    heads: &impl Heads,
    config: &StartupConfig,
    chain: &Chain,
) -> Result<AddChain, StartupError> {
    let start_block = resolved_start_block(heads, chain).await?;
    Ok(AddChain {
        chain: chain_row(config, chain, start_block)?,
        addresses: config_address_rows(config, chain)?,
    })
}

async fn resolved_start_block(heads: &impl Heads, chain: &Chain) -> Result<i64, StartupError> {
    match chain.start_block {
        StartBlock::Block(block) => Ok(block),
        StartBlock::Latest => heads
            .head(chain)
            .await
            .map_err(|message| StartupError::Failed(anyhow!(message))),
    }
}

fn block_column(block: i64, what: &str) -> Result<i32> {
    i32::try_from(block)
        .map_err(|_| anyhow!("The {what} {block} doesn't fit a stored block number."))
}

fn chain_row(config: &StartupConfig, chain: &Chain, start_block: i64) -> Result<ChainConfig> {
    Ok(ChainConfig {
        id: chain.id,
        ecosystem: config.ecosystem.name().to_string(),
        start_block: block_column(start_block, "start block")?,
        end_block: chain
            .end_block
            .map(|end_block| block_column(end_block, "end block"))
            .transpose()?,
        max_reorg_depth: block_column(chain.max_reorg_depth, "max reorg depth")?,
    })
}

/// The rows of the addresses config.yaml lists for the chain.
fn config_address_rows(config: &StartupConfig, chain: &Chain) -> Result<Addresses> {
    let mut rows = Addresses::default();
    for contract in &chain.contracts {
        let contract_id = config
            .contract_names
            .iter()
            .position(|name| *name == contract.name)
            .ok_or_else(|| {
                anyhow!(
                    "Contract \"{}\" is missing from the indexer's contract list.",
                    contract.name
                )
            })?;
        for address in &contract.addresses {
            let key = address_key(config.ecosystem, address)
                .ok_or_else(|| anyhow!("Address \"{address}\" is not a valid address."))?;
            rows.chain_ids.push(chain.id);
            rows.addresses.push(key.into_vec());
            rows.contract_ids.push(u32::try_from(contract_id)?);
            rows.registration_blocks.push(CONFIG_REGISTRATION_BLOCK);
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use parking_lot::Mutex;
    use std::collections::VecDeque;

    use serde_json::{Value, json};

    use super::*;
    use crate::chain_buffer::Ecosystem;
    use crate::config_parsing::run_settings::RunCommand;
    use crate::indexer::config::Contract;
    use crate::indexer::resume_plan::StoredChain;
    use crate::logger::Logger;

    /// Answers `holding` from a script and records what was built.
    #[derive(Default)]
    struct FakeStorage {
        holdings: Mutex<VecDeque<Holding>>,
        stored: Option<Stored>,
        stored_addresses: Addresses,
        initialized: Mutex<Vec<Vec<ChainConfig>>>,
        added: Mutex<Vec<ChainConfig>>,
        reset: Mutex<Vec<ChainConfig>>,
        holding_calls: Mutex<usize>,
    }

    impl StartupStorage for FakeStorage {
        async fn holding(&self) -> Result<Holding> {
            *self.holding_calls.lock() += 1;
            Ok(self
                .holdings
                .lock()
                .pop_front()
                .expect("a scripted holding"))
        }
        async fn read_stored_config(&self) -> Result<Stored> {
            Ok(self.stored.clone().expect("a stored config"))
        }
        async fn initialize(&self, input: Initialize) -> Result<()> {
            self.initialized.lock().push(input.chains);
            Ok(())
        }
        async fn upload_effect_cache(&self) -> Result<()> {
            Ok(())
        }
        async fn add_chain(&self, input: AddChain) -> Result<()> {
            self.added.lock().push(input.chain);
            Ok(())
        }
        async fn reset_chains(&self, inputs: Vec<AddChain>) -> Result<()> {
            self.reset
                .lock()
                .extend(inputs.into_iter().map(|input| input.chain));
            Ok(())
        }
        async fn resume(&self, chain_ids: &[i64]) -> Result<Resumed> {
            Ok(Resumed {
                chains: chain_ids
                    .iter()
                    .map(|&id| ResumedChain {
                        id,
                        start_block: 0,
                        end_block: None,
                        max_reorg_depth: 199,
                        first_event_block: None,
                        ready_at: None,
                        events_processed: 0.0,
                        progress_block: -1,
                        progress_block_time: None,
                        source_block: 0,
                        checkpoint_id: 0,
                    })
                    .collect(),
                addresses: self.stored_addresses.clone(),
                reorg_checkpoints: vec![],
                caches: vec![],
                effects: Default::default(),
            })
        }
        async fn take_over_clickhouse(&self, _: Frontier) -> Result<()> {
            Ok(())
        }
        async fn read_chain_progress(&self, _: &[i64]) -> Result<Vec<ResumedChain>> {
            Ok(vec![])
        }
    }

    impl FakeStorage {
        fn holding(holdings: &[Holding]) -> Self {
            FakeStorage {
                holdings: Mutex::new(holdings.iter().copied().collect()),
                ..Default::default()
            }
        }

        fn initialized(&self) -> Vec<Vec<ChainConfig>> {
            self.initialized.lock().clone()
        }
    }

    struct FixedHead(i64);

    impl Heads for FixedHead {
        async fn head(&self, _: &Chain) -> Result<i64, String> {
            Ok(self.0)
        }
    }

    fn chain(id: i64, start_block: StartBlock) -> Chain {
        Chain {
            id,
            start_block,
            end_block: None,
            max_reorg_depth: 199,
            block_lag: 0,
            block_throttle: 0,
            contracts: vec![],
            powered_by_hyper_sync: false,
        }
    }

    fn config(chains: Vec<Chain>) -> StartupConfig {
        StartupConfig {
            ecosystem: Ecosystem::Evm,
            chains,
            isolated: false,
            run_command: RunCommand::Dev,
            batch_size: 5000,
            should_rollback_on_reorg: true,
            contract_names: vec![],
            envio_info: json!({"name": "demo"}),
            lowercase_addresses: false,
            has_clickhouse: false,
            project_flags: String::new(),
        }
    }

    fn options(purpose: Purpose, reset: bool) -> Options {
        Options {
            purpose,
            reset,
            is_per_chain: false,
        }
    }

    fn row(id: i64, start_block: i32) -> ChainConfig {
        ChainConfig {
            id,
            ecosystem: "evm".to_string(),
            start_block,
            end_block: None,
            max_reorg_depth: 199,
        }
    }

    fn stored(envio_info: Option<Value>) -> Stored {
        Stored {
            envio_info,
            chains: vec![StoredChain {
                id: 1,
                start_block: 0,
                end_block: None,
                max_reorg_depth: 199,
            }],
            contract_names: vec![],
        }
    }

    async fn refusal_of(
        storage: &FakeStorage,
        config: &StartupConfig,
        options: &Options,
    ) -> Option<String> {
        let logger = Logger::make_in_memory().bind(vec![]);
        match start(storage, &FixedHead(500), config, options, &logger).await {
            Err(StartupError::Refused(message)) => Some(message),
            Err(StartupError::Failed(error)) => Some(format!("failed: {error:#}")),
            Ok(_) => None,
        }
    }

    #[tokio::test]
    async fn builds_storage_holding_nothing_with_latest_resolved_and_a_reset_without_asking() {
        let storage = FakeStorage::holding(&[Holding::Nothing, Holding::Nothing]);
        let config = config(vec![
            chain(1, StartBlock::Block(10)),
            chain(5, StartBlock::Latest),
        ]);
        let first = refusal_of(&storage, &config, &options(Purpose::Index, false)).await;
        let reset = refusal_of(&storage, &config, &options(Purpose::Index, true)).await;
        assert_eq!(
            (
                first,
                reset,
                *storage.holding_calls.lock(),
                storage.initialized()
            ),
            (
                None,
                None,
                // The first start asks twice: once more after waiting on the head.
                2,
                vec![vec![row(1, 10), row(5, 500)], vec![row(1, 10), row(5, 500)]],
            )
        );
    }

    #[tokio::test]
    async fn refuses_storage_another_indexer_set_up_while_a_start_block_resolved() {
        let storage = FakeStorage::holding(&[Holding::Nothing, Holding::Initialized]);
        let config = config(vec![chain(1, StartBlock::Latest)]);
        assert_eq!(
            (
                refusal_of(&storage, &config, &options(Purpose::Index, false)).await,
                storage.initialized(),
            ),
            (Some(SET_UP_MEANWHILE_MESSAGE.to_string()), vec![])
        );
    }

    #[tokio::test]
    async fn an_isolated_run_needs_storage_set_up_and_adds_its_new_chain() {
        let mut isolated = config(vec![chain(5, StartBlock::Latest)]);
        isolated.isolated = true;
        let empty = FakeStorage::holding(&[Holding::Nothing]);
        let set_up = FakeStorage {
            stored: Some(stored(Some(json!({"name": "demo"})))),
            ..FakeStorage::holding(&[Holding::Initialized])
        };
        assert_eq!(
            (
                refusal_of(&empty, &isolated, &options(Purpose::Index, false)).await,
                refusal_of(&set_up, &isolated, &options(Purpose::Index, false)).await,
                set_up.added.lock().clone(),
            ),
            (
                Some(
                    "`envio start --chain` needs a database that is already set up. Run `envio \
                     local db-migrate up` once with the full config, then start a process per \
                     chain."
                        .to_string()
                ),
                None,
                vec![row(5, 500)],
            )
        );
    }

    #[tokio::test]
    async fn an_isolated_reset_starts_its_chains_over_whatever_is_stored_of_them() {
        // Chain 1 is stored from block 0, and chain 5 not at all.
        let mut isolated = config(vec![
            chain(1, StartBlock::Block(10)),
            chain(5, StartBlock::Latest),
        ]);
        isolated.isolated = true;
        let storage = |name: &str| FakeStorage {
            stored: Some(stored(Some(json!({ "name": name })))),
            ..FakeStorage::holding(&[Holding::Initialized])
        };
        let (matching, renamed) = (storage("demo"), storage("old"));
        let options = options(Purpose::Index, true);
        let accepted = refusal_of(&matching, &isolated, &options).await;
        let refused = refusal_of(&renamed, &isolated, &options).await;
        assert_eq!(
            (
                accepted,
                matching.reset.lock().clone(),
                refused,
                renamed.reset.lock().clone(),
                (matching.initialized(), renamed.initialized()),
            ),
            (
                None,
                vec![row(1, 10), row(5, 500)],
                Some(incompatible_message(
                    &["name".to_string()],
                    "envio dev -r",
                    Some("envio dev"),
                    false,
                    None
                )),
                vec![],
                (vec![], vec![]),
            )
        );
    }

    #[tokio::test]
    async fn names_the_change_before_the_stores_disagreeing() {
        let renamed = FakeStorage {
            stored: Some(stored(Some(json!({"name": "old"})))),
            ..FakeStorage::holding(&[Holding::Diverged])
        };
        let diverged = FakeStorage {
            stored: Some(stored(Some(json!({"name": "demo"})))),
            ..FakeStorage::holding(&[Holding::Diverged])
        };
        let stranded = FakeStorage::holding(&[Holding::Stranded]);
        let config = config(vec![chain(1, StartBlock::Block(0))]);
        let options = options(Purpose::Index, false);
        assert_eq!(
            (
                refusal_of(&renamed, &config, &options).await,
                refusal_of(&diverged, &config, &options).await,
                refusal_of(&stranded, &config, &options).await,
            ),
            (
                Some(incompatible_message(
                    &["name".to_string()],
                    "envio dev -r",
                    Some("envio dev"),
                    false,
                    None
                )),
                Some(diverged_message("envio dev -r")),
                Some(stranded_message("envio dev -r")),
            )
        );
    }

    #[tokio::test]
    async fn a_migration_names_its_own_reset_and_no_second_indexer() {
        let storage = FakeStorage {
            stored: Some(stored(None)),
            ..FakeStorage::holding(&[Holding::Initialized])
        };
        let config = config(vec![chain(1, StartBlock::Block(0))]);
        assert_eq!(
            refusal_of(&storage, &config, &options(Purpose::Migrate, false)).await,
            Some(
                "The following config changes are incompatible with the existing indexer \
                 data:\n\n    - storage was initialized by an older envio version\n\nPick one:\n  \
                 1. Revert the changes above      # resume indexing where it left off\n  2. \
                 envio local db-migrate setup  # delete all indexed data and start over"
                    .to_string()
            )
        );
    }

    #[tokio::test]
    async fn refuses_a_resume_whose_config_addresses_changed() {
        let mut configured = chain(1, StartBlock::Block(0));
        configured.contracts = vec![Contract {
            name: "Token".to_string(),
            addresses: vec!["0x00000000000000000000000000000000000000aa".to_string()],
            start_block: None,
        }];
        let mut config = config(vec![configured]);
        config.contract_names = vec!["Token".to_string()];
        let storage = FakeStorage {
            stored: Some(Stored {
                contract_names: vec!["Token".to_string()],
                ..stored(Some(json!({"name": "demo"})))
            }),
            ..FakeStorage::holding(&[Holding::Initialized])
        };
        assert_eq!(
            refusal_of(&storage, &config, &options(Purpose::Index, false)).await,
            Some(incompatible_message(
                // Storage holds no config address of the contract at all.
                &["chains.1.contracts.Token".to_string()],
                "envio dev -r",
                Some("envio dev"),
                false,
                None
            ))
        );
    }
}

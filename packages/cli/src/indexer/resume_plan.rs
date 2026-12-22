//! Whether the config a run starts under continues what storage holds.

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::config::{Chain, StartBlock, StartupConfig};
use super::config_diff::diff_paths;
use crate::address_store::{address_key, shown_address_string};
use crate::storage::types::Addresses;

/// The registration block of an address config.yaml lists rather than an
/// event registered.
pub(crate) const CONFIG_REGISTRATION_BLOCK: i32 = -1;

/// A chain as its storage holds it: what its `envio_chains` row keeps of its
/// config.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StoredChain {
    pub id: i64,
    pub start_block: i64,
    pub end_block: Option<i64>,
    pub max_reorg_depth: i64,
}

/// What a storage holds of the config it was built from. `envio_info` is
/// `None` for a storage an older envio built, which kept no such record.
#[derive(Clone, Debug)]
pub(crate) struct Stored {
    pub envio_info: Option<Value>,
    pub chains: Vec<StoredChain>,
    pub contract_names: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Plan<'a> {
    Resume,
    /// Configured since the storage was built, and the only chain its
    /// `envio start --chain` process drives.
    AddChain(&'a Chain),
    /// `envio start --chain --reset`: every chain the process drives is stored
    /// afresh, so nothing stored of them has to match.
    ResetChains,
    Incompatible(Vec<String>),
}

pub(crate) const OLDER_ENVIO: &str = "storage was initialized by an older envio version";

/// The part of a chain's config its storage keeps, shaped so a stored chain
/// and a configured one diff by the path config.yaml spells:
/// `chains.137.endBlock`.
fn chain_entry(start_block: Option<i64>, end_block: Option<i64>, max_reorg_depth: i64) -> Value {
    let mut entry = Map::new();
    entry.insert("maxReorgDepth".to_string(), max_reorg_depth.into());
    if let Some(start_block) = start_block {
        entry.insert("startBlock".to_string(), start_block.into());
    }
    if let Some(end_block) = end_block {
        entry.insert("endBlock".to_string(), end_block.into());
    }
    Value::Object(entry)
}

fn with_chains(envio_info: &Value, chains: Vec<(i64, Value)>) -> Value {
    let mut joined = envio_info.clone();
    if let Value::Object(fields) = &mut joined {
        fields.insert(
            "chains".to_string(),
            Value::Object(
                chains
                    .into_iter()
                    .map(|(id, entry)| (id.to_string(), entry))
                    .collect(),
            ),
        );
    }
    joined
}

/// `envio_info` is the running config's, `chains` the chains this process
/// drives. An isolated process answers for `envio_info` and its own chains
/// only: the ones it leaves out are checked, and added, by the processes that
/// drive them. `reset_chains` is set for an isolated process that starts its
/// chains over.
pub(crate) fn plan<'a>(
    stored: &Stored,
    envio_info: &Value,
    chains: &'a [Chain],
    contract_names: &[String],
    isolated: bool,
    reset_chains: bool,
) -> Plan<'a> {
    let Some(stored_envio_info) = &stored.envio_info else {
        return Plan::Incompatible(vec![OLDER_ENVIO.to_string()]);
    };
    let stored_chain_of = |id: i64| stored.chains.iter().find(|chain| chain.id == id);
    let added = match chains {
        [chain] if isolated && !reset_chains && stored_chain_of(chain.id).is_none() => Some(chain),
        _ => None,
    };
    // The chains whose stored settings the config has to match.
    let kept = if reset_chains { &[] } else { chains };
    let stored_entries = stored
        .chains
        .iter()
        .filter(|stored_chain| !isolated || kept.iter().any(|chain| chain.id == stored_chain.id))
        .map(|stored_chain| {
            (
                stored_chain.id,
                chain_entry(
                    Some(stored_chain.start_block),
                    stored_chain.end_block,
                    stored_chain.max_reorg_depth,
                ),
            )
        })
        .collect();
    let current_entries = kept
        .iter()
        .filter(|chain| added.is_none_or(|added| added.id != chain.id))
        .map(|chain| {
            let start_block = match chain.start_block {
                StartBlock::Block(block) => Some(block),
                // `latest` is whatever it resolved to when the chain was first
                // stored, so it matches any stored block.
                StartBlock::Latest => stored_chain_of(chain.id).map(|stored| stored.start_block),
            };
            (
                chain.id,
                chain_entry(start_block, chain.end_block, chain.max_reorg_depth),
            )
        })
        .collect();
    let mut changed_paths = diff_paths(
        &with_chains(stored_envio_info, stored_entries),
        &with_chains(envio_info, current_entries),
    );
    if stored.contract_names != contract_names {
        changed_paths.push("contracts".to_string());
    }
    match (changed_paths.is_empty(), added) {
        (true, None) if reset_chains => Plan::ResetChains,
        (true, None) => Plan::Resume,
        (true, Some(chain)) => Plan::AddChain(chain),
        (false, _) => Plan::Incompatible(changed_paths),
    }
}

/// The configured chains the storage holds nothing of, when adding them is
/// the whole of what changed. `changed_paths` names only the first tier that
/// differs, so a change in a later tier, an entity say, is caught by planning
/// each new chain's own `envio start --chain` run, which checks everything but
/// the chains it leaves out.
pub(crate) fn new_chain_ids_when_only_change(
    changed_paths: &[String],
    stored: &Stored,
    config: &StartupConfig,
) -> Vec<i64> {
    let new_chains: Vec<&Chain> = config
        .chains
        .iter()
        .filter(|chain| !stored.chains.iter().any(|stored| stored.id == chain.id))
        .collect();
    let is_new_chain_path = |path: &String| {
        new_chains
            .iter()
            .any(|chain| *path == format!("chains.{}", chain.id))
    };
    let adds_alone = |chain: &Chain| {
        matches!(
            plan(
                stored,
                &config.envio_info,
                std::slice::from_ref(chain),
                &config.contract_names,
                true,
                false,
            ),
            Plan::AddChain(_)
        )
    };
    if changed_paths.iter().all(is_new_chain_path)
        && new_chains.iter().all(|chain| adds_alone(chain))
    {
        new_chains.iter().map(|chain| chain.id).collect()
    } else {
        vec![]
    }
}

/// The configured chains `changed_paths` are all about, when
/// `envio start --chain --reset` naming them would start and another chain's
/// data would outlive it. A chain new to the storage counts as changed: the
/// same command stores it.
pub(crate) fn chain_ids_to_reset_when_only_change(
    changed_paths: &[String],
    stored: &Stored,
    config: &StartupConfig,
) -> Vec<i64> {
    let changed_chain = |path: &String| {
        let chain_id = path.strip_prefix("chains.")?.split('.').next()?;
        config
            .chains
            .iter()
            .find(|chain| chain.id.to_string() == chain_id)
    };
    let Some(mut chains) = changed_paths
        .iter()
        .map(changed_chain)
        .collect::<Option<Vec<&Chain>>>()
    else {
        return vec![];
    };
    chains.dedup_by_key(|chain| chain.id);
    let chain_ids: Vec<i64> = chains.iter().map(|chain| chain.id).collect();
    let keeps_a_chain = stored
        .chains
        .iter()
        .any(|stored| !chain_ids.contains(&stored.id));
    // `changed_paths` names only the first tier that differs, and a reset is
    // refused for a change in any other.
    let resets = plan(
        stored,
        &config.envio_info,
        &[],
        &config.contract_names,
        true,
        true,
    ) == Plan::ResetChains;
    if keeps_a_chain && resets {
        chain_ids
    } else {
        vec![]
    }
}

/// The paths of the config addresses each resumed chain gained or lost since
/// it was stored, as config.yaml spells them:
/// `chains.137.contracts.Token.addresses.0x…`. A chain's stored rows are read
/// whole to resume it, and its config ones are those no event registered.
pub(crate) fn changed_config_address_paths(
    config: &StartupConfig,
    stored_addresses: &Addresses,
) -> Vec<String> {
    let should_checksum = !config.lowercase_addresses;
    let entry = |addresses: Vec<(&str, String)>| {
        let mut contracts = Map::new();
        for (contract_name, address) in addresses {
            let contract = contracts
                .entry(contract_name.to_string())
                .or_insert_with(|| serde_json::json!({"addresses": {}}));
            contract["addresses"][address] = Value::Bool(true);
        }
        serde_json::json!({ "contracts": contracts })
    };
    let mut stored_by_chain: HashMap<i64, Vec<(&str, String)>> = HashMap::new();
    for row in 0..stored_addresses.chain_ids.len() {
        if stored_addresses.registration_blocks[row] == CONFIG_REGISTRATION_BLOCK {
            stored_by_chain
                .entry(stored_addresses.chain_ids[row])
                .or_default()
                .push((
                    config.contract_names[stored_addresses.contract_ids[row] as usize].as_str(),
                    shown_address_string(
                        config.ecosystem,
                        should_checksum,
                        &stored_addresses.addresses[row],
                    ),
                ));
        }
    }
    let stored_entries = config
        .chains
        .iter()
        .map(|chain| {
            let addresses = stored_by_chain.remove(&chain.id).unwrap_or_default();
            (chain.id, entry(addresses))
        })
        .collect();
    let current_entries = config
        .chains
        .iter()
        .map(|chain| {
            let addresses = chain
                .contracts
                .iter()
                .flat_map(|contract| {
                    contract.addresses.iter().map(|address| {
                        let shown = address_key(config.ecosystem, address).map_or_else(
                            || address.clone(),
                            |key| shown_address_string(config.ecosystem, should_checksum, &key),
                        );
                        (contract.name.as_str(), shown)
                    })
                })
                .collect();
            (chain.id, entry(addresses))
        })
        .collect();
    let empty = Value::Object(Map::new());
    diff_paths(
        &with_chains(&empty, stored_entries),
        &with_chains(&empty, current_entries),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain_buffer::Ecosystem;
    use crate::config_parsing::run_settings::RunCommand;
    use crate::indexer::config::Contract;
    use serde_json::json;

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

    fn stored_chain(id: i64, start_block: i64) -> StoredChain {
        StoredChain {
            id,
            start_block,
            end_block: None,
            max_reorg_depth: 199,
        }
    }

    fn stored(chains: Vec<StoredChain>) -> Stored {
        Stored {
            envio_info: Some(json!({"name": "a"})),
            chains,
            contract_names: vec!["Token".to_string()],
        }
    }

    fn config(chains: Vec<Chain>, isolated: bool) -> StartupConfig {
        StartupConfig {
            ecosystem: Ecosystem::Evm,
            chains,
            isolated,
            run_command: RunCommand::Start,
            batch_size: 5000,
            should_rollback_on_reorg: true,
            contract_names: vec!["Token".to_string()],
            envio_info: json!({"name": "a"}),
            lowercase_addresses: false,
            has_clickhouse: false,
            project_flags: String::new(),
        }
    }

    fn plan_of<'a>(stored: &Stored, config: &'a StartupConfig) -> Plan<'a> {
        plan(
            stored,
            &config.envio_info,
            &config.chains,
            &config.contract_names,
            config.isolated,
            false,
        )
    }

    #[test]
    fn a_latest_start_block_matches_whatever_it_resolved_to() {
        let config = config(vec![chain(1, StartBlock::Latest)], false);
        assert_eq!(
            plan_of(&stored(vec![stored_chain(1, 500)]), &config),
            Plan::Resume
        );
    }

    #[test]
    fn names_each_changed_chain_field_by_its_config_path() {
        let mut changed = chain(1, StartBlock::Block(10));
        changed.end_block = Some(20);
        let config = config(vec![changed, chain(5, StartBlock::Block(0))], false);
        assert_eq!(
            plan_of(&stored(vec![stored_chain(1, 0)]), &config),
            Plan::Incompatible(vec![
                "chains.1.endBlock".to_string(),
                "chains.1.startBlock".to_string(),
                "chains.5".to_string(),
            ])
        );
    }

    #[test]
    fn an_isolated_run_adds_its_only_chain_and_ignores_the_others() {
        let config = config(vec![chain(5, StartBlock::Block(0))], true);
        assert_eq!(
            plan_of(&stored(vec![stored_chain(1, 0)]), &config),
            Plan::AddChain(&config.chains[0])
        );
    }

    #[test]
    fn a_storage_without_its_config_record_is_from_an_older_envio() {
        let config = config(vec![chain(1, StartBlock::Block(0))], false);
        let older = Stored {
            envio_info: None,
            chains: vec![],
            contract_names: vec![],
        };
        assert_eq!(
            plan_of(&older, &config),
            Plan::Incompatible(vec![OLDER_ENVIO.to_string()])
        );
    }

    #[test]
    fn offers_adding_new_chains_only_when_they_are_the_whole_change() {
        let stored = stored(vec![stored_chain(1, 0)]);
        let adds = config(
            vec![
                chain(1, StartBlock::Block(0)),
                chain(5, StartBlock::Block(0)),
            ],
            false,
        );
        let mut renamed = config(
            vec![
                chain(1, StartBlock::Block(0)),
                chain(5, StartBlock::Block(0)),
            ],
            false,
        );
        renamed.envio_info = json!({"name": "b"});
        assert_eq!(
            (
                new_chain_ids_when_only_change(&["chains.5".to_string()], &stored, &adds),
                new_chain_ids_when_only_change(&["chains.5".to_string()], &stored, &renamed),
            ),
            (vec![5], vec![])
        );
    }

    #[test]
    fn offers_resetting_chains_only_when_a_reset_would_start_and_keep_another_chain() {
        let stored = stored(vec![stored_chain(1, 0), stored_chain(5, 0)]);
        let moved = |ids: &[i64]| {
            config(
                [1, 5, 10]
                    .into_iter()
                    .map(|id| chain(id, StartBlock::Block(i64::from(ids.contains(&id)))))
                    .collect(),
                false,
            )
        };
        let mut renamed = moved(&[5]);
        renamed.envio_info = json!({"name": "b"});
        let offered = |paths: &[&str], config: &StartupConfig| {
            let paths: Vec<String> = paths.iter().map(ToString::to_string).collect();
            chain_ids_to_reset_when_only_change(&paths, &stored, config)
        };
        let both_of_5 = ["chains.5.endBlock", "chains.5.startBlock"];
        assert_eq!(
            [
                offered(&both_of_5, &moved(&[5])),
                offered(&["chains.10", "chains.5.startBlock"], &moved(&[5])),
                // Every stored chain changed, so nothing would be kept.
                offered(
                    &["chains.1.startBlock", "chains.5.startBlock"],
                    &moved(&[1, 5])
                ),
                // Another change rides along, hidden or not.
                offered(&both_of_5, &renamed),
                offered(&["chains.5.startBlock", "contracts"], &moved(&[5])),
                // A chain config.yaml no longer has.
                offered(&["chains.7", "chains.5.startBlock"], &moved(&[5])),
            ],
            [vec![5], vec![10, 5], vec![], vec![], vec![], vec![]]
        );
    }

    #[test]
    fn names_the_config_addresses_gained_and_lost_since_storing() {
        let mut configured = chain(1, StartBlock::Block(0));
        configured.contracts = vec![Contract {
            name: "Token".to_string(),
            addresses: vec!["0x00000000000000000000000000000000000000aa".to_string()],
            start_block: None,
        }];
        let config = config(vec![configured], false);
        let stored_addresses = Addresses {
            chain_ids: vec![1, 1],
            addresses: vec![vec![0xbb; 20], vec![0xcc; 20]],
            contract_ids: vec![0, 0],
            // The second was registered by an event, which config.yaml doesn't
            // list.
            registration_blocks: vec![CONFIG_REGISTRATION_BLOCK, 7],
        };
        assert_eq!(
            changed_config_address_paths(&config, &stored_addresses),
            vec![
                "chains.1.contracts.Token.addresses.0x00000000000000000000000000000000000000AA",
                "chains.1.contracts.Token.addresses.0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
            ]
        );
    }
}

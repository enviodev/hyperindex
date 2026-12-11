//! What starting an indexer reads off the public config the CLI writes: the
//! chains storage keeps a row for, the contract ids its address rows point at,
//! and the record it checks a restart against.

use std::collections::BTreeMap;

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::Value;

use crate::chain_buffer::Ecosystem;
use crate::utils::text::Capitalize;

/// `start_block` as config.yaml gives it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StartBlock {
    Block(i64),
    /// The chain's head when storage first writes the chain's row.
    Latest,
}

impl<'de> Deserialize<'de> for StartBlock {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::String(tag) if tag == "latest" => Ok(StartBlock::Latest),
            value => value
                .as_i64()
                .map(StartBlock::Block)
                .ok_or_else(|| serde::de::Error::custom("expected a block number or \"latest\"")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Contract {
    pub name: String,
    /// As config.yaml spells them.
    pub addresses: Vec<String>,
    pub start_block: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Chain {
    pub id: i64,
    pub start_block: StartBlock,
    pub end_block: Option<i64>,
    pub max_reorg_depth: i64,
    pub block_lag: i64,
    pub block_throttle: i64,
    pub contracts: Vec<Contract>,
}

/// One event (an SVM instruction) a contract (an SVM program) declares.
#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigEvent {
    pub name: String,
    /// SVM: the instruction's account slots, in order.
    #[serde(default)]
    pub svm: Option<ConfigSvmInstruction>,
}

#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigSvmInstruction {
    #[serde(default)]
    pub accounts: Vec<ConfigAccountSlot>,
}

/// An unnamed slot is one the config skips over.
#[derive(Clone, Debug, PartialEq, Eq, Default, Deserialize)]
pub(crate) struct ConfigAccountSlot {
    pub name: Option<String>,
}

#[derive(Default, Deserialize)]
struct ContractEventsJson {
    #[serde(default)]
    events: Vec<ConfigEvent>,
}

#[derive(Debug)]
pub(crate) struct StartupConfig {
    pub ecosystem: Ecosystem,
    /// The chains this process drives: every configured one, or the ones an
    /// `envio start --chain` names.
    pub chains: Vec<Chain>,
    /// Set for an `envio start --chain` process.
    pub isolated: bool,
    /// In id order, from every configured chain: an isolated process's ids
    /// must be the ones the whole schema was stored with.
    pub contract_names: Vec<String>,
    /// Each declared contract's events, by capitalized contract name.
    pub contract_events: BTreeMap<String, Vec<ConfigEvent>>,
    /// What `envio_info` records: the public config without the command's
    /// fields or its chains. A chain is recorded by its own `envio_chains` row
    /// and its config's `envio_addresses` rows instead, so adding one never
    /// rewrites this record.
    pub envio_info: Value,
    pub lowercase_addresses: bool,
    pub has_clickhouse: bool,
    /// The operator's `-d` / `--config` flags, repeated in every command
    /// printed for them to run next.
    pub project_flags: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicConfigJson {
    isolated_chains: Option<Vec<i64>>,
    #[serde(default)]
    project_flags: String,
    storage: StorageJson,
    evm: Option<EcosystemJson>,
    fuel: Option<EcosystemJson>,
    svm: Option<EcosystemJson>,
}

#[derive(Deserialize)]
struct StorageJson {
    #[serde(default)]
    clickhouse: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EcosystemJson {
    chains: Vec<ChainJson>,
    #[serde(default)]
    contracts: BTreeMap<String, Value>,
    /// SVM's name for its contracts.
    #[serde(default)]
    programs: BTreeMap<String, Value>,
    address_format: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChainJson {
    id: i64,
    start_block: StartBlock,
    end_block: Option<i64>,
    max_reorg_depth: Option<i64>,
    #[serde(default)]
    block_lag: i64,
    #[serde(default)]
    block_throttle: i64,
    #[serde(default)]
    contracts: BTreeMap<String, ChainContractJson>,
}

/// By default, one less than the 200 blocks behind the head a source checks
/// for a lagging node, so the backfill, which stops one block below the
/// window, ends exactly where those checks begin. For SVM the window counts
/// slots, which skipped slots make wider than the 32 blocks Tower BFT can
/// replace. Fuel doesn't reorg.
fn max_reorg_depth(ecosystem: Ecosystem, configured: Option<i64>) -> i64 {
    match ecosystem {
        Ecosystem::Evm | Ecosystem::Svm => configured.unwrap_or(199),
        Ecosystem::Fuel => 0,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChainContractJson {
    #[serde(default)]
    addresses: Vec<String>,
    start_block: Option<i64>,
}

/// What the command decided rather than the project's files.
const COMMAND_FIELDS: [&str; 3] = ["isDev", "isolatedChains", "projectFlags"];
const ECOSYSTEM_FIELDS: [&str; 3] = ["evm", "fuel", "svm"];

impl StartupConfig {
    pub(crate) fn from_public_json(json: &str) -> Result<Self> {
        let value: Value = serde_json::from_str(json).context("Invalid indexer config")?;
        let config: PublicConfigJson =
            serde_json::from_value(value.clone()).context("Invalid indexer config")?;
        let (ecosystem, ecosystem_json) = match (config.evm, config.fuel, config.svm) {
            (Some(evm), None, None) => (Ecosystem::Evm, evm),
            (None, Some(fuel), None) => (Ecosystem::Fuel, fuel),
            (None, None, Some(svm)) => (Ecosystem::Svm, svm),
            _ => anyhow::bail!("Invalid indexer config: expected exactly one of evm, fuel or svm"),
        };
        let lowercase_addresses = ecosystem_json.address_format.as_deref() == Some("lowercase");
        let contract_events = match ecosystem {
            Ecosystem::Svm => &ecosystem_json.programs,
            Ecosystem::Evm | Ecosystem::Fuel => &ecosystem_json.contracts,
        }
        .iter()
        .map(|(name, contract)| {
            let events = ContractEventsJson::deserialize(contract)
                .with_context(|| format!("Invalid indexer config: contract {name}"))?
                .events;
            Ok((name.capitalize(), events))
        })
        .collect::<Result<BTreeMap<_, _>>>()?;
        let declared: Vec<String> = match ecosystem {
            Ecosystem::Svm => ecosystem_json.programs.keys(),
            Ecosystem::Evm | Ecosystem::Fuel => ecosystem_json.contracts.keys(),
        }
        .map(|name| name.capitalize())
        .collect();
        let all_chains: Vec<Chain> = ecosystem_json
            .chains
            .into_iter()
            .map(|chain| Chain {
                id: chain.id,
                start_block: chain.start_block,
                end_block: chain.end_block,
                max_reorg_depth: max_reorg_depth(ecosystem, chain.max_reorg_depth),
                block_lag: chain.block_lag,
                block_throttle: chain.block_throttle,
                contracts: declared
                    .iter()
                    // An SVM program the config left off a chain has nothing
                    // to index there.
                    .filter(|name| {
                        ecosystem != Ecosystem::Svm || chain.contracts.contains_key(*name)
                    })
                    .map(|name| {
                        let on_chain = chain.contracts.get(name);
                        Contract {
                            name: name.clone(),
                            addresses: on_chain
                                .map(|contract| contract.addresses.clone())
                                .unwrap_or_default(),
                            start_block: on_chain.and_then(|contract| contract.start_block),
                        }
                    })
                    .collect(),
            })
            .collect();
        let contract_names = crate::address_store::canonical_contract_names(
            all_chains
                .iter()
                .flat_map(|chain| chain.contracts.iter().map(|contract| contract.name.clone()))
                .collect(),
        );
        let (chains, isolated) = match config.isolated_chains {
            // In config order, so a repeated `--chain` collapses.
            Some(ids) => (
                all_chains
                    .into_iter()
                    .filter(|chain| ids.contains(&chain.id))
                    .collect(),
                true,
            ),
            None => (all_chains, false),
        };
        Ok(StartupConfig {
            ecosystem,
            chains,
            isolated,
            contract_names,
            contract_events,
            envio_info: envio_info_of(value),
            lowercase_addresses,
            has_clickhouse: config.storage.clickhouse,
            project_flags: config.project_flags,
        })
    }

    /// `command` with the operator's project flags.
    pub(crate) fn command(&self, command: &str) -> String {
        if self.project_flags.is_empty() {
            command.to_string()
        } else {
            format!("{command} {}", self.project_flags)
        }
    }
}

fn envio_info_of(mut public_config: Value) -> Value {
    if let Value::Object(fields) = &mut public_config {
        for field in COMMAND_FIELDS {
            fields.remove(field);
        }
        for ecosystem in ECOSYSTEM_FIELDS {
            if let Some(Value::Object(ecosystem)) = fields.get_mut(ecosystem) {
                ecosystem.remove("chains");
            }
        }
    }
    public_config
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_what_starting_needs_off_the_public_config() {
        let json = json!({
            "name": "indexer",
            "isDev": true,
            "isolatedChains": [137],
            "projectFlags": "-d sub",
            "storage": {"postgres": true, "clickhouse": true},
            "evm": {
                "addressFormat": "lowercase",
                "contracts": {"token": {"abi": []}, "Pool": {"abi": []}},
                "chains": [
                    {"name": "1", "id": 1, "startBlock": 10},
                    {
                        "name": "137",
                        "id": 137,
                        "startBlock": "latest",
                        "endBlock": 500,
                        "maxReorgDepth": 50,
                        "blockLag": 3,
                        "blockThrottle": 7,
                        "contracts": {"Token": {"addresses": ["0xAb"], "startBlock": 20}}
                    }
                ]
            }
        });
        let config = StartupConfig::from_public_json(&json.to_string()).unwrap();
        let start_command = config.command("envio start");
        assert_eq!(
            (
                start_command,
                config.ecosystem,
                config.chains,
                config.isolated,
                config.contract_names,
                config.envio_info,
                config.lowercase_addresses,
                config.has_clickhouse,
            ),
            (
                "envio start -d sub".to_string(),
                Ecosystem::Evm,
                vec![Chain {
                    id: 137,
                    start_block: StartBlock::Latest,
                    end_block: Some(500),
                    max_reorg_depth: 50,
                    block_lag: 3,
                    block_throttle: 7,
                    contracts: vec![
                        Contract {
                            name: "Pool".to_string(),
                            addresses: vec![],
                            start_block: None
                        },
                        Contract {
                            name: "Token".to_string(),
                            addresses: vec!["0xAb".to_string()],
                            start_block: Some(20)
                        },
                    ],
                }],
                true,
                vec!["Pool".to_string(), "Token".to_string()],
                json!({
                    "name": "indexer",
                    "storage": {"postgres": true, "clickhouse": true},
                    "evm": {
                        "addressFormat": "lowercase",
                        "contracts": {"token": {"abi": []}, "Pool": {"abi": []}}
                    }
                }),
                true,
                true,
            )
        );
    }

    #[test]
    fn a_fuel_chain_never_reorgs() {
        let json = json!({
            "name": "indexer",
            "storage": {"postgres": true},
            "fuel": {
                "contracts": {},
                "chains": [{"name": "0", "id": 0, "startBlock": 0}]
            }
        });
        let config = StartupConfig::from_public_json(&json.to_string()).unwrap();
        assert_eq!(
            config
                .chains
                .iter()
                .map(|chain| (chain.id, chain.max_reorg_depth))
                .collect::<Vec<_>>(),
            vec![(0, 0)]
        );
    }
}

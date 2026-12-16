use crate::config_parsing::chain_helpers::{GraphNetwork, HypersyncChain, NetworkWithExplorer};
use anyhow::Result;
use convert_case::{Case, Casing};
use serde::Deserialize;
use std::collections::HashSet;
use strum::IntoEnumIterator;

const HIDDEN_TIERS: &[&str] = &["INTERNAL", "HIDDEN", "EXPERIMENTAL"];

// Chains whose endpoints answer on <id>.hypersync.xyz but which the
// active_chains listing omits. Reporting them as drift would be a false
// alarm.
const UNLISTED_BUT_SERVED: &[u64] = &[HypersyncChain::Arc as u64, HypersyncChain::Xdc as u64];

#[derive(Deserialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Ecosystem {
    Evm,
    Fuel,
    Solana,
}

#[derive(Deserialize, Debug)]
struct Chain {
    name: String,
    chain_id: Option<u64>, // None for non-EVM chains
    tier: Option<String>,
    ecosystem: Ecosystem,
}

impl Chain {
    fn is_public(&self) -> bool {
        match &self.tier {
            Some(tier) => !HIDDEN_TIERS.contains(&tier.as_str()),
            None => true,
        }
    }
}

pub struct Diff {
    pub missing_chains: Vec<String>,
    pub extra_chains: Vec<String>,
}

impl Diff {
    pub async fn get() -> Result<Self> {
        let url = "https://chains.enviodev.xyz/active_chains";
        let response = reqwest::get(url).await?;
        let chains: Vec<Chain> = response.json::<Vec<Chain>>().await?;

        let mut api_chain_ids = HashSet::new();
        let mut missing_chains = Vec::new();

        let public_chains = chains
            .into_iter()
            .filter(|c| c.name != *"gnosis-traces" && c.is_public());

        for chain in public_chains {
            let Some(chain_id) = chain.chain_id else {
                continue;
            };
            match chain.ecosystem {
                Ecosystem::Evm => (),
                // Only EVM chains have a `HypersyncChain` entry.
                Ecosystem::Fuel | Ecosystem::Solana => continue,
            }

            api_chain_ids.insert(chain_id);

            if HypersyncChain::from_repr(chain_id).is_none() {
                let subenums = vec![
                    Some("HypersyncChain"),
                    NetworkWithExplorer::from_repr(chain_id).map(|_| "NetworkWithExplorer"),
                    GraphNetwork::from_repr(chain_id).map(|_| "GraphNetwork"),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join(", ");

                missing_chains.push(format!(
                    "    #[subenum({})]\n    {} = {},",
                    subenums,
                    chain.name.to_case(Case::Pascal),
                    chain_id
                ));
            }
        }

        let mut extra_chains = Vec::new();
        for network in HypersyncChain::iter() {
            let network_id = network as u64;
            if !api_chain_ids.contains(&network_id) && !UNLISTED_BUT_SERVED.contains(&network_id) {
                extra_chains.push(format_extra_chain(network));
            }
        }

        Ok(Self {
            missing_chains,
            extra_chains,
        })
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.missing_chains.is_empty() && self.extra_chains.is_empty()
    }

    pub(crate) fn print_message(&self) {
        if self.is_empty() {
            println!(
                "All chains from the API are present in the HypersyncChain enum, and vice versa. \
                 Nothing to update."
            );
        } else {
            if !self.missing_chains.is_empty() {
                println!("\nThe following chains are missing from the Network enum:");
                for chain in &self.missing_chains {
                    println!("{}", chain);
                }
            }

            if !self.extra_chains.is_empty() {
                println!(
                    "\nThe following chains are in the HypersyncChain enum but not in the API \
                     (remove the HypersyncChain subEnum from the chain_helpers.rs file):"
                );
                for chain in &self.extra_chains {
                    println!("- {}", chain);
                }
            }
        }
    }
}

fn format_extra_chain(chain: HypersyncChain) -> String {
    format!("{} (ID: {})", chain.get_plain_name(), chain as u64)
}

pub(crate) async fn run() -> Result<()> {
    Diff::get().await?.print_message();
    Ok(())
}

#[cfg(test)]
#[path = "print_missing_networks_final_invariant_tests.rs"]
mod final_invariant_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_ecosystem_the_api_lists() {
        let chains: Vec<Chain> = serde_json::from_str(
            r#"[
                {"name": "eth", "chain_id": 1, "tier": "GOLD", "ecosystem": "evm"},
                {"name": "fuel-mainnet", "tier": "GOLD", "ecosystem": "fuel"},
                {"name": "solana-448h", "tier": "TESTNET", "ecosystem": "solana"}
            ]"#,
        )
        .unwrap();

        assert_eq!(
            chains
                .iter()
                .map(|c| (c.name.as_str(), &c.ecosystem))
                .collect::<Vec<_>>(),
            vec![
                ("eth", &Ecosystem::Evm),
                ("fuel-mainnet", &Ecosystem::Fuel),
                ("solana-448h", &Ecosystem::Solana)
            ]
        );
    }
}

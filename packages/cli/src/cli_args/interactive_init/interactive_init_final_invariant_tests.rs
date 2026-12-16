//! Final-wave invariants of `envio init`'s prompts that need the module's
//! private items: the flattened option lists, the inputs the prompts accept,
//! the path completer, and the contract selections the EVM and Fuel import
//! flows build when every answer comes from a flag.

use std::collections::BTreeSet;
use std::path::Path;

use inquire::autocompletion::Autocomplete;
use inquire::validator::{CustomTypeValidator, Validation};
use proptest::prelude::*;
use strum::IntoEnumIterator;

use super::inquire_helpers::FilePathCompleter;
use super::shared_prompts::SelectItem;
use super::validation::{
    UniqueValueValidator, contains_no_whitespace_validator, first_char_is_alphabet_validator,
    is_only_alpha_numeric_characters_validator,
};
use super::{EvmInitOption, FuelInitOption, evm_prompts, fuel_prompts, svm_prompts};
use crate::clap_definitions::{self, evm::NetworkOrChainId};
use crate::config_parsing::chain_helpers::{HypersyncChain, Network, NetworkWithExplorer};
use crate::config_parsing::contract_import::converters::NetworkKind;
use crate::init_config::{evm, fuel, svm};

fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime builds")
        .block_on(future)
}

// ── F1: mod.rs's flattened option lists ──────────────────────────────────

/// F1: `all_options` lists every variant exactly once. The matches are
/// exhaustive, so a variant added later fails to compile here until it is
/// numbered, and then fails the test until it is listed.
#[test]
fn flattened_option_lists_hold_every_variant_once() {
    fn evm_index(option: &EvmInitOption) -> usize {
        match option {
            EvmInitOption::ContractImportExplorer => 0,
            EvmInitOption::ContractImportLocal => 1,
            EvmInitOption::TemplateErc20 => 2,
            EvmInitOption::TemplateGreeter => 3,
            EvmInitOption::FeatureExternalCalls => 4,
            EvmInitOption::FeatureFactory => 5,
        }
    }
    fn fuel_index(option: &FuelInitOption) -> usize {
        match option {
            FuelInitOption::ContractImportLocal => 0,
            FuelInitOption::TemplateGreeter => 1,
        }
    }
    let evm_labels: BTreeSet<String> = EvmInitOption::all_options()
        .iter()
        .map(ToString::to_string)
        .collect();
    assert_eq!(
        (
            EvmInitOption::all_options()
                .iter()
                .map(evm_index)
                .collect::<Vec<_>>(),
            FuelInitOption::all_options()
                .iter()
                .map(fuel_index)
                .collect::<Vec<_>>(),
            evm_labels.len(),
        ),
        ((0..6).collect(), vec![0, 1], 6)
    );
}

// ── F2: svm_prompts.rs ───────────────────────────────────────────────────

/// F2: a template given on the command line is the one chosen, for every
/// SVM template.
#[test]
fn svm_template_flag_is_the_template_chosen() {
    let chosen: Vec<String> = svm::Template::iter()
        .map(|template| {
            let svm::InitFlow::Template(chosen) =
                svm_prompts::prompt_template_init_flow(clap_definitions::svm::TemplateArgs {
                    template: Some(template),
                })
                .expect("no prompt when the flag is given");
            chosen.to_string()
        })
        .collect();
    assert_eq!(
        chosen,
        svm::Template::iter()
            .map(|template| template.to_string())
            .collect::<Vec<_>>()
    );
}

// ── F3: validation.rs and shared_prompts.rs ──────────────────────────────

fn is_valid(validation: &Validation) -> bool {
    matches!(validation, Validation::Valid)
}

/// F3: the three validators on the contract-name prompt together accept
/// exactly an ASCII letter followed by ASCII letters and digits, over every
/// string of up to three characters from an alphabet holding one of each
/// kind of character.
#[test]
fn contract_name_validators_accept_exactly_ascii_identifiers() {
    let alphabet = ['a', 'Z', '7', '_', ' ', '\t', 'é', '-'];
    let mut names = vec![String::new()];
    for length in 1..=3 {
        let mut current = vec![String::new()];
        for _ in 0..length {
            current = current
                .iter()
                .flat_map(|prefix| alphabet.iter().map(move |c| format!("{prefix}{c}")))
                .collect();
        }
        names.extend(current);
    }
    let disagreements: Vec<&String> = names
        .iter()
        .filter(|name| {
            let accepted = is_valid(&contains_no_whitespace_validator(name).unwrap())
                && is_valid(&is_only_alpha_numeric_characters_validator(name).unwrap())
                && is_valid(&first_char_is_alphabet_validator(name).unwrap());
            let model = name.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                && name.chars().all(|c| c.is_ascii_alphanumeric());
            accepted != model
        })
        .collect();
    assert_eq!(disagreements, Vec::<&String>::new());
}

proptest! {
    /// F4: the unique-value validator refuses exactly the values already
    /// added; a select item shows exactly its display text.
    #[test]
    fn unique_value_validator_refuses_exactly_the_added_values(
        added in prop::collection::vec(0u8..8, 0..5),
        input in 0u8..8,
        display in ".{0,8}",
    ) {
        let validator = UniqueValueValidator::new(added.clone());
        let item = SelectItem { item: input, display: display.clone(), preselect: false };
        prop_assert_eq!(
            (is_valid(&validator.validate(&input).unwrap()), item.to_string()),
            (!added.contains(&input), display)
        );
    }
}

// ── F5-F6: inquire_helpers.rs ────────────────────────────────────────────

fn longest_common_prefix(paths: &[String]) -> String {
    let Some(first) = paths.first() else {
        return String::new();
    };
    let mut prefix: Vec<char> = first.chars().collect();
    for path in paths {
        let common = prefix
            .iter()
            .zip(path.chars())
            .take_while(|(a, b)| **a == *b)
            .count();
        prefix.truncate(common);
    }
    prefix.into_iter().collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    /// F5: typed as an absolute path, the completer suggests every entry of
    /// the folder that extends what was typed, folders with a trailing `/`,
    /// and completes to the longest prefix all of them share.
    #[test]
    fn completer_suggests_the_entries_extending_an_absolute_input(
        entries in prop::collection::btree_map("[ab]{1,3}", any::<bool>(), 0..6),
        typed in "[ab]{0,2}",
    ) {
        let folder = tempfile::tempdir().unwrap();
        for (name, is_dir) in &entries {
            let path = folder.path().join(name);
            if *is_dir {
                std::fs::create_dir(&path).unwrap();
            } else {
                std::fs::write(&path, "").unwrap();
            }
        }
        let input = format!("{}/{typed}", folder.path().display());
        let mut expected: Vec<String> = entries
            .iter()
            .map(|(name, is_dir)| {
                format!("{}/{name}{}", folder.path().display(), if *is_dir { "/" } else { "" })
            })
            .filter(|path| path.starts_with(&input) && path.len() != input.len())
            .collect();
        expected.sort();
        let mut completer = FilePathCompleter::default();
        let mut suggested = completer.get_suggestions(&input).unwrap();
        suggested.sort();
        let completion = completer.get_completion(&input, None).unwrap();
        let lcp = longest_common_prefix(&expected);
        prop_assert_eq!(
            (suggested, completion),
            (expected, (!lcp.is_empty()).then_some(lcp))
        );
    }
}

/// F6 (counterexample): a name typed without a folder is matched against
/// `./name`, the path `read_dir(".")` gives back, so it never matches.
#[test]
#[ignore = "counterexample: typing `Cargo` in packages/cli suggests nothing, not `Cargo.toml`"]
fn completer_suggests_entries_of_the_current_folder() {
    assert!(
        Path::new("Cargo.toml").is_file(),
        "cargo runs tests in the crate root"
    );
    let suggested = FilePathCompleter::default()
        .get_suggestions("Cargo")
        .unwrap();
    assert_eq!(suggested, vec!["Cargo.toml".to_string()]);
}

// ── F7: evm_prompts.rs, local import driven by flags ─────────────────────

fn evm_local_import(chain: NetworkOrChainId) -> evm::InitFlow {
    let abi_file = concat!(env!("CARGO_MANIFEST_DIR"), "/test/abis/Contract1.json");
    block_on(evm_prompts::prompt_contract_import_init_flow(
        clap_definitions::evm::ContractImportArgs {
            local_or_explorer: Some(clap_definitions::evm::LocalOrExplorerImport::Local(
                clap_definitions::evm::LocalImportArgs {
                    abi_file: Some(abi_file.to_string()),
                    contract_name: Some("Gravatar".to_string()),
                    blockchain: Some(chain),
                    rpc_url: Some("https://rpc.example".to_string()),
                    start_block: Some(7),
                    single_contract: true,
                    all_events: true,
                },
            )),
            contract_address: Some(
                "0x2E645469f354BB4F5c8a05B3b30A929361cf77eC"
                    .parse()
                    .expect("a valid address"),
            ),
            single_contract: true,
            all_events: true,
        },
    ))
    .expect("every answer comes from a flag")
}

/// F7: a chain given by id lands in the selection with that id, as a
/// HyperSync chain exactly when it is one and with the given RPC and start
/// block otherwise; every explorer chain's discriminant is its chain id, which
/// the explorer import's fallback to a local import relies on.
#[test]
fn evm_import_keeps_the_chain_id_given() {
    let unknown_chain_id = 987_654_321_u64;
    let mismatches: Vec<String> = Network::iter()
        .map(|network| network as u64)
        .chain([unknown_chain_id])
        .filter_map(|chain_id| {
            let evm::InitFlow::ContractImport(selection) =
                evm_local_import(NetworkOrChainId::ChainId(chain_id))
            else {
                return Some(format!("{chain_id}: not a contract import"));
            };
            let network = &selection.selected_contracts[0].chains[0].network;
            let is_hypersync = Network::from_network_id(chain_id)
                .ok()
                .and_then(|network| HypersyncChain::try_from(network).ok())
                .is_some();
            let agrees = network.get_network_id() == chain_id
                && match network {
                    NetworkKind::Supported(_) => is_hypersync,
                    NetworkKind::Unsupported {
                        rpc_url,
                        start_block,
                        ..
                    } => !is_hypersync && rpc_url == "https://rpc.example" && *start_block == 7,
                };
            (!agrees).then(|| format!("{chain_id}: {network:?}"))
        })
        .collect();
    let explorer_ids_disagree: Vec<String> = NetworkWithExplorer::iter()
        .filter(|network| Network::from(*network) as u64 != *network as u64)
        .map(|network| network.to_string())
        .collect();
    assert_eq!(
        (mismatches, explorer_ids_disagree),
        (Vec::<String>::new(), Vec::<String>::new())
    );
}

// ── F8: fuel_prompts.rs, local import driven by flags ────────────────────

const FUEL_GREETER_ABI: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/templates/static/greeteronfuel_template/shared/abis/greeter-abi.json"
));

/// The event names the Fuel import selects from `abi`, with every answer
/// given by a flag.
fn fuel_event_names(abi: &str) -> Vec<String> {
    let folder = tempfile::tempdir().unwrap();
    let abi_path = folder.path().join("abi.json");
    std::fs::write(&abi_path, abi).unwrap();
    let flow = block_on(fuel_prompts::prompt_contract_import_init_flow(
        clap_definitions::fuel::ContractImportArgs {
            local_or_explorer: Some(clap_definitions::fuel::LocalOrExplorerImport::Local(
                clap_definitions::fuel::LocalImportArgs {
                    abi_file: Some(abi_path.to_str().unwrap().to_string()),
                    contract_name: Some("Greeter".to_string()),
                    blockchain: Some(fuel::Network::Mainnet),
                    single_contract: true,
                    all_events: true,
                },
            )),
            contract_address: Some(
                "0x4a2ce054e3e94155f7092f7365b212f7f45105b74819c623744ebcc5d065c6ac"
                    .parse()
                    .expect("a valid Fuel contract id"),
            ),
            single_contract: true,
            all_events: true,
        },
    ))
    .expect("every answer comes from a flag");
    let fuel::InitFlow::ContractImport(selection) = flow else {
        panic!("a contract import");
    };
    selection.contracts[0]
        .selected_events
        .iter()
        .map(|event| event.name.clone())
        .collect()
}

fn duplicates(names: &[String]) -> Vec<String> {
    let mut seen = BTreeSet::new();
    names
        .iter()
        .filter(|name| !seen.insert(name.as_str()))
        .cloned()
        .collect()
}

/// F8: the greeter's selected events have distinct names: its three logs
/// and the four receipt events.
#[test]
fn fuel_import_selects_distinctly_named_events() {
    let names = fuel_event_names(FUEL_GREETER_ABI);
    assert_eq!((names.len(), duplicates(&names)), (7, Vec::<String>::new()));
}

/// F8 (counterexample): a log struct named like a receipt event is selected
/// twice under one name.
#[test]
#[ignore = "counterexample: a Fuel ABI logging `struct Transfer` selects two events named Transfer"]
fn fuel_log_named_like_a_receipt_event_gets_its_own_name() {
    let abi = FUEL_GREETER_ABI.replace("struct ClearGreeting", "struct Transfer");
    assert_eq!(duplicates(&fuel_event_names(&abi)), Vec::<String>::new());
}

/// F8 (counterexample): three logs of one type are named `UnitLog`,
/// `UnitLog2` and `UnitLog2`: `decode_logs` counts the suffixed name, not the
/// base one, so the third occurrence restarts at 2.
#[test]
#[ignore = "counterexample: three `()` logs are named UnitLog, UnitLog2, UnitLog2"]
fn fuel_logs_of_one_type_get_distinct_names() {
    let unit = "2e38e77b22c314a449e91fafed92a43826ac6aa403ae6a8acb6cf58239fbaf5d";
    let mut abi = FUEL_GREETER_ABI.to_string();
    for logged in [
        "3e3ffd83393027a4af2a81a6fd031daba84882b4117a89be43a798f807322e98\"\n    }",
        "4ed298ed0be3fc65895c5d5263885191731caa9f79ff63e56d98b449e5ba4b3f\"\n    }",
        "4d8812009a01dfce9ead2049933d9eb736fadce2d22525e8f451c3f5c00fc4fe\"\n    }",
    ] {
        assert!(abi.contains(logged), "the logged type entry is in the ABI");
        abi = abi.replace(logged, &format!("{unit}\"\n    }}"));
    }
    assert_eq!(duplicates(&fuel_event_names(&abi)), Vec::<String>::new());
}

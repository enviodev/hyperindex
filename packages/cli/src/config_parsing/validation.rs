// use super::chain_helpers;
use super::human_config::svm::{ArgDef, ArgType};
use super::human_config::{self, StartBlock, evm::HumanConfig};
use crate::constants::reserved_keywords::{CHAIN_FIELD_NAMES, RESERVED_NAMES};
use crate::storage::types::MAX_STORED_BLOCK;
use crate::utils::text::Capitalize;
use anyhow::{Context, anyhow};
use regex::Regex;
use std::sync::LazyLock;

// It must start with a letter or underscore.
// It can contain letters, numbers, and underscores.
// It must have a maximum length of 63 characters (the first character + 62 subsequent characters)
static POSTGRES_DB_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z_][a-zA-Z0-9_]{0,62}$").expect("a literal pattern compiles")
});

pub(crate) fn is_valid_postgres_db_name(name: &str) -> bool {
    POSTGRES_DB_NAME.is_match(name)
}

pub(crate) fn is_valid_ethereum_address(address: &str) -> bool {
    crate::address_store::parse_evm_address(address).is_some()
}

// Contracts must have unique names in the config file.
// Contract names are not case-sensitive.
// This is regardless of networks.
fn are_contract_names_unique(contract_names: &[String]) -> bool {
    let mut unique_names = std::collections::HashSet::new();

    for name in contract_names {
        let lowercase_name = name.to_lowercase();
        if !unique_names.insert(lowercase_name) {
            return false;
        }
    }
    true
}

// A chain contract without its own config only references a global contract by
// name, so it defines no name of its own.
fn defined_contract_names<'a, T: 'a>(
    global_contracts: Option<&'a Vec<human_config::GlobalContract<T>>>,
    chain_contracts: impl Iterator<Item = Option<&'a Vec<human_config::ChainContract<T>>>>,
) -> Vec<String> {
    let global_names = global_contracts
        .into_iter()
        .flatten()
        .map(|contract| contract.name.clone());
    let chain_names = chain_contracts
        .flatten()
        .flatten()
        .filter(|contract| contract.config.is_some())
        .map(|contract| contract.name.clone());
    global_names.chain(chain_names).collect()
}

fn validate_contract_names(contract_names: &[String]) -> anyhow::Result<()> {
    if !are_contract_names_unique(contract_names) {
        return Err(anyhow!(
            "Duplicate contract names detected. All contract names must be unique across all networks, and are case-insensitive. \
     For multichain indexing, consider using a global contract definition. More information is available at: https://docs.envio.dev/docs/HyperIndex/multichain-indexing",
        ));
    }
    for name in contract_names {
        validate_name_is_not_a_chain_field(name, "contract")?;
    }
    Ok(())
}

// Names from the config and the schema both become generated identifiers, so
// they are held to the same list.
fn check_reserved_words(words: &[String]) -> Vec<String> {
    words
        .iter()
        .filter(|word| RESERVED_NAMES.contains(&word.as_str()))
        .cloned()
        .collect()
}

fn is_valid_identifier(s: &str) -> bool {
    let Some(first_char) = s.chars().next() else {
        return false;
    };

    // Check the first character to ensure it's not a digit
    if let '0'..='9' = first_char {
        return false;
    }

    // Check that all characters are either alphanumeric or an underscore
    for c in s.chars() {
        match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '_' => (),
            _ => return false,
        }
    }

    true
}

fn validate_names_are_not_reserved(
    names_from_config: &[String],
    part_of_config: &str,
) -> anyhow::Result<()> {
    let detected_reserved_words = check_reserved_words(names_from_config);
    if !detected_reserved_words.is_empty() {
        return Err(anyhow!(
            "The config uses reserved {} names: {}. The generated code would read a built-in \
             JavaScript property in place of each one. Rename them in config.yaml.",
            part_of_config,
            detected_reserved_words
                .iter()
                .map(|w| format!("\"{}\"", w))
                .collect::<Vec<_>>()
                .join(", "),
        ));
    }
    Ok(())
}

/// Refuses a contract or program name that would stand on a chain field of
/// `indexer.chains[<id>]`.
fn validate_name_is_not_a_chain_field(name: &str, part_of_config: &str) -> anyhow::Result<()> {
    if CHAIN_FIELD_NAMES.contains(&name) {
        return Err(anyhow!(
            "The {part_of_config} name {name:?} is taken: `indexer.chains[<id>].{name}` is a \
             field of the chain itself. Rename the {part_of_config} in config.yaml, for example \
             to {:?}.",
            name.to_string().capitalize(),
        ));
    }
    Ok(())
}

// Check if all names in the config file are valid.
pub(crate) fn validate_names_are_identifiers(
    names_from_config: &[String],
    part_of_config: String,
) -> anyhow::Result<()> {
    validate_names_are_not_reserved(names_from_config, &part_of_config)?;

    let mut invalid_names = Vec::new();
    for name in names_from_config {
        if !is_valid_identifier(name) {
            invalid_names.push(name.clone());
        }
    }
    if !invalid_names.is_empty() {
        return Err(anyhow!(
            "The config contains invalid characters for {} names: {}. They are used for the \
             generated code and must be valid identifiers, containing only alphanumeric \
             characters and underscores.",
            part_of_config,
            invalid_names
                .iter()
                .map(|w| format!("\"{}\"", w))
                .collect::<Vec<_>>()
                .join(", "),
        ));
    }

    Ok(())
}

// A contract can't start before its chain, and a `latest` chain start block is
// only known once the indexer first runs - so any contract-level start_block is
// guaranteed to be in the past relative to it. Shared by the ecosystems whose
// chains carry contracts; svm programs have no start_block of their own.
pub(crate) fn validate_no_contract_start_block_with_latest<T>(
    chain_id: u64,
    start_block: StartBlock,
    contracts: Option<&Vec<human_config::ChainContract<T>>>,
) -> anyhow::Result<()> {
    if let StartBlock::Tag(_) = start_block
        && let Some(contract) = contracts
            .into_iter()
            .flatten()
            .find(|contract| contract.start_block.is_some())
    {
        return Err(anyhow!(
            "Contract {:?} on chain {} sets start_block, but the chain's start_block is \
                 \"latest\". A contract can't start before its chain does, and \"latest\" \
                 isn't known until the indexer first runs. Remove the contract's start_block, \
                 or pin the chain's start_block to a fixed value.",
            contract.name,
            chain_id
        ));
    }
    Ok(())
}

/// Refuses a configured block that storage's 32-bit block columns can't hold.
/// Heights a source reports are checked at runtime, in `fetching::chain::Chain::stored_height`.
fn validate_blocks_fit_storage(
    chain: &str,
    blocks: [(&str, Option<u64>); 2],
) -> anyhow::Result<()> {
    for (field, block) in blocks {
        let Some(block) = block else { continue };
        if !i64::try_from(block).is_ok_and(|block| block <= MAX_STORED_BLOCK) {
            return Err(anyhow!(
                "Chain {chain} has {field} {block}, past {MAX_STORED_BLOCK}, the highest block \
                 number envio's storage keeps. Set {field} to {MAX_STORED_BLOCK} or lower in \
                 config.yaml."
            ));
        }
    }
    Ok(())
}

/// Rejects a contract listed twice on a chain, and an address listed twice for
/// one contract, which would write the same address row twice. Addresses are
/// compared case-insensitively: checksum and lowercase spellings are one address
/// at runtime. The same address under two different contracts is allowed: each
/// contract indexes it with its own events.
fn validate_contracts_and_addresses_listed_once<T>(
    chain_id: impl std::fmt::Display,
    contracts: Option<&[human_config::ChainContract<T>]>,
) -> anyhow::Result<()> {
    let mut contract_names = std::collections::HashSet::new();
    for contract in contracts.unwrap_or_default() {
        if !contract_names.insert(&contract.name) {
            return Err(anyhow!(
                "Contract {} is listed more than once on chain {chain_id}. Keep one entry in \
                 config.yaml and list all its addresses there: `address: [<first>, <second>]`.",
                contract.name,
            ));
        }
        let mut addresses = std::collections::HashSet::new();
        for contract_address in contract.address.clone().into_iter() {
            if !addresses.insert(contract_address.to_lowercase()) {
                return Err(anyhow!(
                    "Address {} is listed multiple times for the contract {} on chain {}. \
                     Please remove the duplicate from your config.",
                    contract_address,
                    contract.name,
                    chain_id
                ));
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_deserialized_fuel_config_yaml(
    fuel_config: &human_config::fuel::HumanConfig,
) -> anyhow::Result<()> {
    for chain in &fuel_config.chains {
        validate_blocks_fit_storage(
            &chain.id.to_string(),
            [
                ("start_block", chain.start_block.number()),
                ("end_block", chain.end_block),
            ],
        )?;
        validate_no_contract_start_block_with_latest(
            chain.id,
            chain.start_block,
            chain.contracts.as_ref(),
        )?;
        validate_contracts_and_addresses_listed_once(chain.id, chain.contracts.as_deref())?;
    }
    validate_contract_names(&defined_contract_names(
        fuel_config.contracts.as_ref(),
        fuel_config
            .chains
            .iter()
            .map(|chain| chain.contracts.as_ref()),
    ))?;
    Ok(())
}

impl human_config::evm::Chain {
    pub(crate) fn validate_endblock_lte_startblock(&self) -> anyhow::Result<()> {
        // A `latest` start block isn't known until runtime, so it can't be
        // checked here - the indexer re-validates once it resolves "latest"
        // to a concrete block (see `indexer::latest_start_block`).
        if let (Some(network_endblock), StartBlock::Number(start_block)) =
            (self.end_block, self.start_block)
            && network_endblock < start_block
        {
            return Err(anyhow!(
                "The config has an end_block smaller than start_block for chain {}. end_block \
                     must be greater than or equal to start_block.",
                self.id
            ));
        }
        Ok(())
    }

    pub(crate) fn validate_no_contract_start_block_with_latest(&self) -> anyhow::Result<()> {
        validate_no_contract_start_block_with_latest(
            self.id,
            self.start_block,
            self.contracts.as_ref(),
        )
    }
}

pub(crate) fn validate_deserialized_config_yaml(evm_config: &HumanConfig) -> anyhow::Result<()> {
    for chain in &evm_config.chains {
        validate_blocks_fit_storage(
            &chain.id.to_string(),
            [
                ("start_block", chain.start_block.number()),
                ("end_block", chain.end_block),
            ],
        )?;
        // validate endblock is a greater than the startblock
        chain.validate_endblock_lte_startblock()?;
        chain.validate_no_contract_start_block_with_latest()?;

        for contract in chain.contracts.as_ref().unwrap_or(&vec![]) {
            // Checking if contract addresses are valid addresses
            for contract_address in contract.address.clone().into_iter() {
                if !is_valid_ethereum_address(&contract_address) {
                    return Err(anyhow!(
                        "Contract {:?} on chain {} has invalid address {:?}. Expected a 20-byte \
                         hex string starting with 0x.",
                        contract.name,
                        chain.id,
                        contract_address,
                    ));
                }
            }
        }
        validate_contracts_and_addresses_listed_once(chain.id, chain.contracts.as_deref())?;
    }
    let contract_names = defined_contract_names(
        evm_config.contracts.as_ref(),
        evm_config
            .chains
            .iter()
            .map(|chain| chain.contracts.as_ref()),
    );
    validate_contract_names(&contract_names)?;
    validate_names_are_identifiers(&contract_names, "contract".to_string())?;

    Ok(())
}

pub(crate) fn is_valid_solana_pubkey(s: &str) -> bool {
    let mut decoded = [0_u8; 32];
    bs58::decode(s)
        .onto(&mut decoded)
        .is_ok_and(|decoded_len| decoded_len == decoded.len())
}

pub(crate) fn validate_svm_discriminator(s: &str) -> anyhow::Result<()> {
    // The prefix is what a handler reads back, so a config that carries it too
    // compares equal to `instruction.discriminator` rather than off by "0x".
    let Some(hex) = crate::hex::strip_prefix(s) else {
        return Err(anyhow!(
            "discriminator {s:?} must be written as 0x-prefixed hex. Write \"0x\" to match every \
             instruction of the program"
        ));
    };
    if !hex.len().is_multiple_of(2) {
        return Err(anyhow!(
            "discriminator {:?} must be a whole number of bytes (an even count of hex digits \
             after the `0x` prefix), got {} digits. Write \"0x\" to match every instruction of \
             the program.",
            s,
            hex.len()
        ));
    }
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(anyhow!("discriminator {:?} contains non-hex characters", s));
    }
    Ok(())
}

/// Every name a config.yaml gives an Svm program, instruction or arg becomes a
/// property of the generated types, so they are held to one rule. Account
/// slots carry their own grammar, read where the config is deserialized.
fn validate_svm_name(name: &str, what: &str) -> anyhow::Result<()> {
    if is_valid_identifier(name) {
        return Ok(());
    }
    Err(anyhow!(
        "{what} must be an identifier: letters, digits and underscores only, not starting with a \
         digit, got '{name}'"
    ))
}

/// One instruction's Borsh args, as a config.yaml row wrote them. Every defect
/// here would otherwise reach the decoder, which answers a layout it cannot
/// walk by dropping the instruction, so a config that can never decode must
/// not get past parsing. IDL-declared args come with their own checks in
/// `svm_idl`, which set the instruction aside with a reason instead.
pub(crate) fn validate_svm_args(args: &[ArgDef]) -> anyhow::Result<()> {
    validate_svm_named_fields(args, "an arg name", "args")
}

fn validate_svm_named_fields(fields: &[ArgDef], what: &str, path: &str) -> anyhow::Result<()> {
    let mut seen = std::collections::HashSet::new();
    for field in fields {
        validate_svm_name(&field.name, what).with_context(|| path.to_string())?;
        if !seen.insert(field.name.as_str()) {
            return Err(anyhow!(
                "{path}: '{}' is declared more than once",
                field.name
            ));
        }
    }
    for field in fields {
        validate_svm_arg_type(&field.ty, &format!("{path}.{}", field.name))?;
    }
    Ok(())
}

fn validate_svm_arg_type(ty: &ArgType, path: &str) -> anyhow::Result<()> {
    use super::human_config::svm::{ArgComposite as C, MAX_ARRAY_LEN, MAX_ENUM_VARIANTS};
    let ArgType::Composite(composite) = ty else {
        return Ok(());
    };
    match composite {
        C::Defined(_) => Err(anyhow!(
            "{path}: 'defined' is not supported in config.yaml: declare the type inline with \
             'struct' or 'enum', or take the instruction from an 'idl'"
        )),
        C::Option(inner) => {
            let path = format!("{path}.option");
            if matches!(**inner, ArgType::Composite(C::Option(_))) {
                return Err(anyhow!(
                    "{path}: a nested 'option' is not supported: Borsh tags each level with one \
                     byte, so Some(None) and None would decode the same"
                ));
            }
            validate_svm_arg_type(inner, &path)
        }
        C::Vec(inner) => validate_svm_arg_type(inner, &format!("{path}.vec")),
        C::Array(inner, len) => {
            let path = format!("{path}.array");
            if *len > MAX_ARRAY_LEN {
                return Err(anyhow!(
                    "{path}: {len} elements is more than the {MAX_ARRAY_LEN} an array may declare"
                ));
            }
            validate_svm_arg_type(inner, &path)
        }
        C::Struct(fields) => {
            validate_svm_named_fields(fields, "a field name", &format!("{path}.struct"))
        }
        C::Enum(variants) => {
            let path = format!("{path}.enum");
            if variants.is_empty() {
                return Err(anyhow!("{path}: an enum needs at least one variant"));
            }
            if variants.len() > MAX_ENUM_VARIANTS {
                return Err(anyhow!(
                    "{path}: {} variants is more than the {MAX_ENUM_VARIANTS} a one-byte Borsh \
                     tag can address",
                    variants.len()
                ));
            }
            let mut seen = std::collections::HashSet::new();
            for variant in variants {
                validate_svm_name(&variant.name, "a variant name").with_context(|| path.clone())?;
                if !seen.insert(variant.name.as_str()) {
                    return Err(anyhow!(
                        "{path}: '{}' is declared more than once",
                        variant.name
                    ));
                }
            }
            for variant in variants {
                if let Some(fields) = &variant.fields {
                    validate_svm_named_fields(
                        fields,
                        "a field name",
                        &format!("{path}.{}", variant.name),
                    )?;
                }
            }
            Ok(())
        }
    }
}

pub(crate) fn validate_deserialized_svm_config_yaml(
    svm_config: &super::human_config::svm::HumanConfig,
) -> anyhow::Result<()> {
    use super::human_config::svm::{ChainProgramId, ProgramId};

    for chain in &svm_config.chains {
        validate_blocks_fit_storage(
            &chain.id.token(),
            [
                ("start_slot", chain.start_slot.number()),
                ("end_slot", chain.end_slot),
            ],
        )?;
    }

    let mut all_program_names: Vec<String> = Vec::new();

    for program in &svm_config.programs {
        // Program and instruction names key generated objects, so a prototype
        // property would be looked up instead of what was stored. Arg, field
        // and variant names are not keys.
        validate_names_are_not_reserved(std::slice::from_ref(&program.name), "program")?;
        validate_name_is_not_a_chain_field(&program.name, "program")?;
        validate_svm_name(&program.name, "a program name")?;
        // A per-chain mapping has one address per chain, so the chain key is
        // what tells the user which entry to go fix.
        let addresses: Vec<(Option<&str>, &String)> = match &program.program_id {
            ProgramId::Single(address) => vec![(None, address)],
            ProgramId::PerChain(by_chain) => by_chain
                .iter()
                .filter_map(|(chain, id)| match id {
                    ChainProgramId::Address(address) => Some((Some(chain.as_str()), address)),
                    ChainProgramId::NotDeployed => None,
                })
                .collect(),
        };
        for (chain, address) in addresses {
            if !is_valid_solana_pubkey(address) {
                return Err(match chain {
                    Some(chain) => anyhow!(
                        "Program {:?} has an invalid program_id {:?} for chain {:?}: must be a \
                         base58-encoded 32-byte Solana pubkey",
                        program.name,
                        address,
                        chain
                    ),
                    None => anyhow!(
                        "Program {:?} has an invalid program_id {:?}: must be a base58-encoded \
                         32-byte Solana pubkey",
                        program.name,
                        address
                    ),
                });
            }
        }
        all_program_names.push(program.name.clone());

        let mut instruction_names = std::collections::HashSet::new();
        for instr in &program.instructions {
            validate_names_are_not_reserved(std::slice::from_ref(&instr.name), "instruction")
                .and_then(|()| validate_svm_name(&instr.name, "an instruction name"))
                .with_context(|| format!("Program '{}'", program.name))?;
            if !instruction_names.insert(instr.name.clone()) {
                return Err(anyhow!(
                    "Program {:?} declares the instruction {:?} more than once",
                    program.name,
                    instr.name
                ));
            }
            validate_svm_discriminator(&instr.discriminator).with_context(|| {
                format!("instruction {:?} in program {:?}", instr.name, program.name)
            })?;
        }
    }

    if !are_contract_names_unique(&all_program_names) {
        return Err(anyhow!(
            "Duplicate program names detected. All program names must be unique and are \
             case-insensitive."
        ));
    }

    Ok(())
}

pub(crate) fn check_names_from_schema_for_reserved_words(schema_words: Vec<String>) -> Vec<String> {
    check_reserved_words(&schema_words)
}

#[cfg(test)]
mod tests {
    use pretty_assertions::assert_eq;

    fn make_chain(
        start_block: super::StartBlock,
        end_block: Option<u64>,
    ) -> super::human_config::evm::Chain {
        super::human_config::evm::Chain {
            id: 1,
            skip: None,
            rpc: None,
            hypersync_config: None,
            max_reorg_depth: None,
            block_lag: None,
            block_throttle: None,
            start_block,
            end_block,
            contracts: None,
        }
    }

    #[test]
    fn endblock_lte_startblock_rejects_number_start_block_above_end_block() {
        let chain = make_chain(super::StartBlock::Number(100), Some(50));
        assert!(chain.validate_endblock_lte_startblock().is_err());
    }

    #[test]
    fn endblock_lte_startblock_accepts_number_start_block_at_or_below_end_block() {
        let chain = make_chain(super::StartBlock::Number(50), Some(100));
        assert!(chain.validate_endblock_lte_startblock().is_ok());
    }

    #[test]
    fn endblock_lte_startblock_cannot_check_latest_statically_so_it_always_passes() {
        // "latest" isn't known until runtime - the indexer re-validates once
        // it resolves to a concrete block (see `indexer::latest_start_block`).
        let chain = make_chain(
            super::StartBlock::Tag(super::human_config::StartBlockTag::Latest),
            Some(1),
        );
        assert!(chain.validate_endblock_lte_startblock().is_ok());

        let chain_no_end_block = make_chain(
            super::StartBlock::Tag(super::human_config::StartBlockTag::Latest),
            None,
        );
        assert!(
            chain_no_end_block
                .validate_endblock_lte_startblock()
                .is_ok()
        );
    }

    #[test]
    fn latest_start_block_rejects_a_contract_level_start_block() {
        let contracts = Some(vec![super::human_config::ChainContract {
            name: "C".to_string(),
            address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"
                .to_string()
                .into(),
            start_block: Some(100),
            config: None,
        }]);

        let mut latest = make_chain(
            super::StartBlock::Tag(super::human_config::StartBlockTag::Latest),
            None,
        );
        latest.contracts = contracts.clone();

        let mut numeric = make_chain(super::StartBlock::Number(0), None);
        numeric.contracts = contracts;

        assert_eq!(
            (
                latest
                    .validate_no_contract_start_block_with_latest()
                    .is_err(),
                numeric
                    .validate_no_contract_start_block_with_latest()
                    .is_ok(),
            ),
            (true, true)
        );
    }

    #[test]
    fn fuel_latest_start_block_rejects_a_contract_level_start_block() {
        // Parsed rather than constructed, so this also pins that a fuel config
        // accepts `start_block: latest` in the first place.
        let config = |start_block: &str| -> super::human_config::fuel::HumanConfig {
            let yaml = [
                "name: x",
                "ecosystem: fuel",
                "chains:",
                "  - id: 0",
                &format!("    start_block: {start_block}"),
                "    contracts:",
                "      - name: C",
                "        address: \"0x1234\"",
                "        start_block: 100",
            ]
            .join("\n");
            serde_yaml::from_str(&yaml).unwrap()
        };

        assert_eq!(
            (
                super::validate_deserialized_fuel_config_yaml(&config("latest")).is_err(),
                super::validate_deserialized_fuel_config_yaml(&config("0")).is_ok(),
            ),
            (true, true)
        );
    }

    #[test]
    fn valid_postgres_db_name() {
        let valid_name = "_helloPotter";
        let is_valid = super::is_valid_postgres_db_name(valid_name);
        assert!(is_valid);
    }

    #[test]
    fn invalid_postgres_db_name() {
        let invalid_name_space = "HarryShallNotReturn_to Hogwarts";
        let invalid_name_long =
            "Its_just_too_long_thats_what_she_said_michael_scott_the_office_series";
        let invalid_name_special_char = "HarryShallNotReturn_to Hogwart$";
        let is_not_valid_space = super::is_valid_postgres_db_name(invalid_name_space);
        let is_not_valid_long = super::is_valid_postgres_db_name(invalid_name_long);
        let is_not_special_chars = super::is_valid_postgres_db_name(invalid_name_special_char);
        assert!(!is_not_valid_space);
        assert!(!is_not_valid_long);
        assert!(!is_not_special_chars);
    }

    #[test]
    fn valid_ethereum_address() {
        let pure_number_address =
            super::is_valid_ethereum_address("0x1234567890123456789012345678901234567890");
        let mixed_case_address =
            super::is_valid_ethereum_address("0xabcdefABCDEF1234567890123456789012345678");
        assert!(pure_number_address);
        assert!(mixed_case_address);
    }

    #[test]
    fn invalid_ethereum_address() {
        let invalid_length_address =
            super::is_valid_ethereum_address("0x123456789012345678901234567890123456789");
        let invalid_characters =
            super::is_valid_ethereum_address("0xzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz");
        let invalid_start =
            super::is_valid_ethereum_address("123456789012345678901234567890123456789");
        assert!(!invalid_length_address);
        assert!(!invalid_characters);
        assert!(!invalid_start);
    }

    #[test]
    fn test_unique_contract_names() {
        let contract_names = vec![
            "Hello".to_string(),
            "HelloWorld".to_string(),
            "Hello_World".to_string(),
            "Hello_World_123".to_string(),
            "Hello_World_123_".to_string(),
            "_Hello_World_123".to_string(),
            "_Hello_World_123_".to_string(),
        ];
        let unique_contract_names = super::are_contract_names_unique(&contract_names);
        assert!(unique_contract_names);
    }

    #[test]
    fn test_non_unique_contract_names() {
        let contract_names = vec![
            "Hello".to_string(),
            "HelloWorld".to_string(),
            "Hello-World".to_string(),
            "Hello-world".to_string(),
            "Hello_World_123_".to_string(),
            "_Hello_World_123".to_string(),
            "_Hello_World_123".to_string(),
        ];
        let non_unique_contract_names = super::are_contract_names_unique(&contract_names);
        assert!(!non_unique_contract_names);
    }

    #[test]
    fn test_check_reserved_words() {
        let words = vec![
            "This".to_string(),
            "is".to_string(),
            "a".to_string(),
            "YAML".to_string(),
            "string".to_string(),
            "with".to_string(),
            "reserved".to_string(),
            "words".to_string(),
            "like".to_string(),
            "break".to_string(),
            "import".to_string(),
            "constructor".to_string(),
            "enum".to_string(),
            "plus".to_string(),
            "unreserved".to_string(),
            "word".to_string(),
            "like".to_string(),
            "match.".to_string(),
        ];
        let flagged_words = super::check_reserved_words(&words);
        assert_eq!(flagged_words, vec!["constructor"]);
    }

    #[test]
    fn test_check_no_reserved_words() {
        let words = vec![
            "This".to_string(),
            "is".to_string(),
            "a".to_string(),
            "YAML".to_string(),
            "without".to_string(),
            "reserved".to_string(),
            "words".to_string(),
            "but".to_string(),
            "has".to_string(),
            "words".to_string(),
            "like".to_string(),
            "avocado".to_string(),
            "plus".to_string(),
            "mayo.".to_string(),
        ];
        let flagged_words = super::check_reserved_words(&words);
        let empty_vec: Vec<String> = Vec::new();
        assert_eq!(flagged_words, empty_vec);
    }

    #[test]
    fn test_names_from_schema_for_reserved_words() {
        let names_from_schema = "Greeting id greetings lastGreeting lazy open constructor"
            .split(" ")
            .map(|s| s.to_string())
            .collect();
        let flagged_words = super::check_names_from_schema_for_reserved_words(names_from_schema);
        assert_eq!(flagged_words, vec!["constructor"]);
    }

    #[test]
    fn contract_named_like_a_prototype_key_is_rejected() {
        let result = super::validate_names_are_identifiers(
            &["MyContract".to_string(), "__proto__".to_string()],
            "contract".to_string(),
        );
        assert_eq!(
            result.unwrap_err().to_string(),
            "The config uses reserved contract names: \"__proto__\". The generated code would \
             read a built-in JavaScript property in place of each one. Rename them in config.yaml."
        );
    }

    #[test]
    fn test_contract_names_validation() {
        let valid_result = super::validate_names_are_identifiers(
            &[
                "foo".to_string(),
                "MyContract".to_string(),
                "_Bar".to_string(),
            ],
            "contract".to_string(),
        );
        assert!(valid_result.is_ok());

        let reserved_names = super::validate_names_are_identifiers(
            &[
                "foo".to_string(),
                "MyContract".to_string(),
                "_Bar".to_string(),
                "module".to_string(),
                "constructor".to_string(),
                "enum".to_string(),
                "1".to_string(),
            ],
            "contract".to_string(),
        );
        assert_eq!(
            reserved_names.unwrap_err().to_string(),
            "The config uses reserved contract names: \"constructor\". The generated code would \
             read a built-in JavaScript property in place of each one. Rename them in config.yaml."
        );

        let invalid_names = super::validate_names_are_identifiers(
            &[
                "foo".to_string(),
                "MyContract".to_string(),
                "_Bar".to_string(),
                "Let".to_string(),
                "1StartsWithNumber".to_string(),
                "Has1Number".to_string(),
                "Has-Hyphen".to_string(),
                "Has.Dot".to_string(),
                "Has Space".to_string(),
                "Has\"Quote".to_string(),
            ],
            "contract".to_string(),
        );
        assert_eq!(
            invalid_names.unwrap_err().to_string(),
            "The config contains invalid characters for contract names: \"1StartsWithNumber\", \
             \"Has-Hyphen\", \"Has.Dot\", \"Has Space\", \"Has\"Quote\". They are used for the \
             generated code and must be valid identifiers, containing only alphanumeric \
             characters and underscores."
        );
    }

    mod svm {
        use crate::config_parsing::human_config::svm::HumanConfig;
        use crate::config_parsing::validation::{
            is_valid_solana_pubkey, validate_deserialized_svm_config_yaml,
            validate_svm_discriminator,
        };

        const TOKEN_METADATA: &str = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";

        #[test]
        fn pubkey_accepts_real_program_ids() {
            assert!(is_valid_solana_pubkey(TOKEN_METADATA));
            // System program (32 ones; base58 lower bound).
            assert!(is_valid_solana_pubkey("11111111111111111111111111111111"));
        }

        #[test]
        fn pubkey_rejects_garbage() {
            assert!(!is_valid_solana_pubkey(""));
            assert!(!is_valid_solana_pubkey("short"));
            // Contains '0' which is not in the base58 alphabet.
            assert!(!is_valid_solana_pubkey(
                "0mp02000000000000000000000000000000000000000"
            ));
            // Too long.
            assert!(!is_valid_solana_pubkey(&"1".repeat(64)));
            // Valid base58 syntax and plausible encoded length, but decodes to 33 bytes.
            assert!(!is_valid_solana_pubkey(&"1".repeat(33)));
        }

        #[test]
        fn discriminator_accepts_any_whole_byte_length() {
            // Serum v3 dispatches on a version byte plus a 4-byte tag: 5 bytes.
            for s in [
                "0x0f",
                "0x0fff",
                "0x0fffff",
                "0x000a000000",
                "0x0fffffffffffffff",
            ] {
                assert!(
                    validate_svm_discriminator(s).is_ok(),
                    "expected {s:?} to be valid"
                );
            }
            // Either spelling of the prefix, read the same way.
            assert!(validate_svm_discriminator("0X0f").is_ok());
        }

        #[test]
        fn discriminator_rejects_anything_but_prefixed_whole_bytes() {
            for s in ["", "21", "0x0", "0x012", "0xgggggggg"] {
                assert!(
                    validate_svm_discriminator(s).is_err(),
                    "expected {s:?} to be rejected"
                );
            }
        }

        /// The empty prefix is what every call carries, so it is the value a
        /// row gives to match every instruction of the program. It is spelled
        /// the way every other value is, so there is one spelling and it is
        /// the one a handler reads back for a zero-byte key.
        #[test]
        fn discriminator_accepts_the_empty_prefix() {
            for s in ["0x", "0X"] {
                assert!(
                    validate_svm_discriminator(s).is_ok(),
                    "expected {s:?} to be accepted"
                );
            }
        }

        fn parse(yaml: &str) -> HumanConfig {
            serde_yaml::from_str(yaml).unwrap()
        }

        #[test]
        fn validation_accepts_a_minimal_program() {
            let cfg = parse(
                r#"
name: x
ecosystem: svm
chains:
  - id: solana
    start_slot: 0
programs:
  - name: TokenMetadata
    program_id: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s
    instructions:
      - name: UpdateMetadataAccountV2
        discriminator: "0x0f"
"#,
            );
            validate_deserialized_svm_config_yaml(&cfg).unwrap();
        }

        #[test]
        fn validation_accepts_a_chain_without_programs() {
            let cfg = parse(
                r#"
name: x
ecosystem: svm
chains:
  - id: solana
    rpc: https://api.mainnet-beta.solana.com
    start_slot: 0
"#,
            );
            validate_deserialized_svm_config_yaml(&cfg).unwrap();
        }
    }
}

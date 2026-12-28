//! Rewrites a config.yaml and schema.graphql written for an older envio release
//! into what this one reads, so there is one parser and one validation. A key
//! the release didn't have is refused, as the release itself refused it.

use super::{
    entity_parsing::ID_FIELD_NAME, hypersync_endpoints::get_default_hypersync_endpoint,
    indexer_config::VERSION,
};
use crate::constants::links;
use anyhow::{Result, anyhow};
use graphql_parser::schema::{
    Definition, Directive, Document, Type, TypeDefinition, Value as GraphqlValue,
};
use serde_yaml::{Mapping, Value};
use std::{collections::HashSet, fmt, str::FromStr};

/// A released envio version. A prerelease reads as the release it leads to:
/// `3.3.0-alpha.11` is `3.3.0`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct EnvioVersion {
    major: u64,
    minor: u64,
    patch: u64,
}

impl EnvioVersion {
    const OLDEST_SUPPORTED: Self = Self::new(2, 21, 5);
    const LAST_WITH_RESCRIPT: Self = Self::new(3, 20, u64::MAX);
    /// Solana programs moved from `chains[].experimental` to `programs`.
    const FIRST_WITH_SVM_PROGRAMS: Self = Self::new(3, 11, 0);

    const fn new(major: u64, minor: u64, patch: u64) -> Self {
        Self {
            major,
            minor,
            patch,
        }
    }

    fn from_semver(version: &str) -> Option<Self> {
        let (release, prerelease) = match version.split_once('-') {
            Some((release, prerelease)) => (release, Some(prerelease)),
            None => (version, None),
        };
        if prerelease.is_some_and(str::is_empty) {
            return None;
        }
        let mut numbers = release.split('.').map(|number| {
            number
                .bytes()
                .all(|byte| byte.is_ascii_digit())
                .then(|| number.parse::<u64>().ok())
                .flatten()
        });
        let version = Self::new(numbers.next()??, numbers.next()??, numbers.next()??);
        numbers.next().is_none().then_some(version)
    }

    /// A later minor release adds keys, and an unknown key fails to parse. Only
    /// a major release changes what an existing or a missing key means.
    fn refuse_newer_major_than(self, this_release: Option<Self>) -> Result<()> {
        match this_release {
            Some(this) if this.major < self.major => Err(anyhow!(
                "This is envio {this}, which can't read a project of a later major version. Run \
                 the command with envio {self} or later"
            )),
            Some(_) | None => Ok(()),
        }
    }

    pub(crate) fn is_newer_than_this_release(self) -> bool {
        self.is_newer_than(Self::this_release())
    }

    fn is_newer_than(self, this_release: Option<Self>) -> bool {
        this_release.is_some_and(|this| this < self)
    }

    /// Why a project newer than this release may fail to parse.
    pub(crate) fn newer_project_hint(self) -> Option<String> {
        self.newer_project_hint_for(Self::this_release())
    }

    fn newer_project_hint_for(self, this_release: Option<Self>) -> Option<String> {
        this_release.filter(|this| *this < self).map(|this| {
            format!(
                "The project is on envio {self} and this is envio {this}, which doesn't know what \
                 later versions added. Run the command with envio {self} or later"
            )
        })
    }

    /// Printed beside the record. Nothing for this version or a later one.
    pub(crate) fn upgrade_tip(self) -> Option<String> {
        self.upgrade_tip_for(Self::this_release())
    }

    fn upgrade_tip_for(self, this_release: Option<Self>) -> Option<String> {
        if this_release.is_some_and(|this| this <= self) {
            return None;
        }
        let how = if self.major < 3 {
            links::DOC_MIGRATE_TO_V3
        } else {
            "pnpm add envio@latest"
        };
        Some(format!(
            "Tip: this project is on envio {self}. Later releases sync faster and fix known \
             issues: {how}"
        ))
    }

    /// A development build has no release number of its own to compare to.
    fn this_release() -> Option<Self> {
        Self::from_semver(VERSION).filter(|this| this.major > 0)
    }

    /// Reserved, clashing and overlong column names were refused later.
    pub(crate) fn takes_any_column_name(self) -> bool {
        self < Self::new(3, 2, 0)
    }

    pub(crate) fn supports_rescript(self) -> bool {
        self <= Self::LAST_WITH_RESCRIPT
    }
}

impl fmt::Display for EnvioVersion {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

impl FromStr for EnvioVersion {
    type Err = anyhow::Error;

    fn from_str(version: &str) -> Result<Self> {
        let parsed = Self::from_semver(version).ok_or_else(|| {
            anyhow!("Pass the exact envio version the project has installed, such as 3.0.0")
        })?;
        if parsed < Self::OLDEST_SUPPORTED {
            return Err(anyhow!(
                "The oldest envio version supported is {}. Upgrade the project's envio",
                Self::OLDEST_SUPPORTED
            ));
        }
        parsed.refuse_newer_major_than(Self::this_release())?;
        Ok(parsed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeyChange {
    Added,
    RenamedFrom(&'static str),
    /// Nothing in the config record came from it.
    Removed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChangedIn {
    EveryEcosystem,
    Evm,
    Fuel,
    Svm,
}

struct ConfigKeyChange {
    release: EnvioVersion,
    /// Lists are passed through, so `chains.id` is the id of every chain.
    path: &'static str,
    change: KeyChange,
    changed_in: ChangedIn,
}

const fn change(
    (major, minor): (u64, u64),
    path: &'static str,
    change: KeyChange,
) -> ConfigKeyChange {
    ConfigKeyChange {
        release: EnvioVersion::new(major, minor, 0),
        path,
        change,
        changed_in: ChangedIn::EveryEcosystem,
    }
}

const fn only_in(changed_in: ChangedIn, change: ConfigKeyChange) -> ConfigKeyChange {
    ConfigKeyChange {
        changed_in,
        ..change
    }
}

/// Every config.yaml key that changed after the oldest supported version. A path
/// is spelled as it is today, so the rename of `networks` comes first.
const CONFIG_KEY_CHANGES: &[ConfigKeyChange] = &[
    change((3, 0), "chains", KeyChange::RenamedFrom("networks")),
    only_in(
        ChangedIn::Evm,
        change(
            (3, 0),
            "chains.max_reorg_depth",
            KeyChange::RenamedFrom("confirmed_block_threshold"),
        ),
    ),
    change((3, 0), "output", KeyChange::Removed),
    change((3, 0), "preload_handlers", KeyChange::Removed),
    change((3, 0), "event_decoder", KeyChange::Removed),
    change((3, 0), "unordered_multichain_mode", KeyChange::Removed),
    only_in(
        ChangedIn::Fuel,
        change((3, 21), "chains.max_reorg_depth", KeyChange::Removed),
    ),
    only_in(
        ChangedIn::Svm,
        change((3, 12), "programs.handler", KeyChange::Removed),
    ),
    change((2, 27), "chains.contracts.start_block", KeyChange::Added),
    change((2, 30), "address_format", KeyChange::Added),
    change((3, 0), "full_batch_size", KeyChange::Added),
    change((3, 0), "handlers", KeyChange::Added),
    change((3, 0), "storage", KeyChange::Added),
    change((3, 0), "chains.block_lag", KeyChange::Added),
    change((3, 0), "chains.rpc.ws", KeyChange::Added),
    change((3, 0), "chains.rpc.polling_interval", KeyChange::Added),
    change((3, 1), "chains.skip", KeyChange::Added),
    change(
        (3, 2),
        "storage.postgres.column_name_format",
        KeyChange::Added,
    ),
    change((3, 2), "storage.postgres.default", KeyChange::Added),
    change(
        (3, 2),
        "storage.clickhouse.column_name_format",
        KeyChange::Added,
    ),
    change((3, 2), "storage.clickhouse.default", KeyChange::Added),
    change((3, 3), "chains.rpc.headers", KeyChange::Added),
    only_in(
        ChangedIn::Svm,
        change((3, 22), "chains.rpc.headers", KeyChange::Added),
    ),
    only_in(
        ChangedIn::Svm,
        change((3, 22), "chains.rpc.url", KeyChange::Added),
    ),
    only_in(
        ChangedIn::Svm,
        change((3, 22), "chains.rpc.for", KeyChange::Added),
    ),
    change((3, 6), "disable_default_cross_chain", KeyChange::Added),
    change((3, 10), "bytes_type", KeyChange::Added),
    change((3, 15), "strict_hex_type", KeyChange::Added),
    change((3, 16), "chains.block_throttle", KeyChange::Added),
];

/// The config.yaml as this release would have it written.
pub(crate) fn upgrade_config(config: &mut Value, written_for: EnvioVersion) -> Result<()> {
    let ecosystem = match config.get("ecosystem").and_then(Value::as_str) {
        Some("fuel") => ChangedIn::Fuel,
        Some("svm") => ChangedIn::Svm,
        Some(_) | None => ChangedIn::Evm,
    };
    if ecosystem == ChangedIn::Svm && written_for < EnvioVersion::FIRST_WITH_SVM_PROGRAMS {
        return Err(anyhow!(
            "Reading a Solana config.yaml written for envio {written_for} isn't supported: \
             programs were experimental before {}. Upgrade the project's envio",
            EnvioVersion::FIRST_WITH_SVM_PROGRAMS
        ));
    }

    for key_change in CONFIG_KEY_CHANGES {
        let applies = matches!(key_change.changed_in, ChangedIn::EveryEcosystem)
            || key_change.changed_in == ecosystem;
        if applies && written_for < key_change.release {
            undo_key_change(config, key_change, written_for)?;
        } else if applies {
            refuse_renamed_key(config, key_change, written_for)?;
        }
    }

    if written_for < EnvioVersion::new(3, 0, 0) {
        for_each_mapping_at(config, &["chains"], &mut replace_rpc_config);
        for_each_mapping(config, &mut drop_removed_transaction_fields);
    }
    if written_for < EnvioVersion::new(3, 2, 0) {
        for_each_mapping_at(
            config,
            &["chains", "contracts"],
            &mut drop_repeated_addresses,
        );
    }
    if written_for < EnvioVersion::new(3, 22, 0) {
        for_each_mapping_at(config, &["chains"], &mut merge_repeated_contracts);
    }
    if ecosystem == ChangedIn::Evm {
        for_each_mapping_at(config, &["chains"], &mut name_dropped_hypersync_endpoint);
    }
    Ok(())
}

fn undo_key_change(
    config: &mut Value,
    ConfigKeyChange {
        release,
        path,
        change,
        changed_in: _,
    }: &ConfigKeyChange,
    written_for: EnvioVersion,
) -> Result<()> {
    let mut parents: Vec<&str> = path.split('.').collect();
    let key = parents.pop().unwrap_or_default();
    let mut has_newer_key = false;
    for_each_mapping_at(config, &parents, &mut |parent| match change {
        KeyChange::Added => has_newer_key |= parent.contains_key(key),
        KeyChange::RenamedFrom(old_key) => {
            has_newer_key |= parent.contains_key(key);
            if let Some(value) = parent.remove(*old_key) {
                parent.insert(key.into(), value);
            }
        }
        KeyChange::Removed => {
            parent.remove(key);
        }
    });
    if has_newer_key {
        let instead = match change {
            KeyChange::RenamedFrom(old_key) => format!("Use `{old_key}` instead"),
            KeyChange::Added | KeyChange::Removed => "Remove it".to_string(),
        };
        return Err(anyhow!(
            "config.yaml sets `{key}`, which envio {written_for} doesn't have: it was added in \
             {release}. {instead}, or upgrade the project to envio {release} or later."
        ));
    }
    Ok(())
}

fn refuse_renamed_key(
    config: &mut Value,
    ConfigKeyChange {
        release,
        path,
        change,
        changed_in: _,
    }: &ConfigKeyChange,
    written_for: EnvioVersion,
) -> Result<()> {
    let KeyChange::RenamedFrom(old_key) = change else {
        return Ok(());
    };
    let mut parents: Vec<&str> = path.split('.').collect();
    let key = parents.pop().unwrap_or_default();
    let mut has_old_key = false;
    for_each_mapping_at(config, &parents, &mut |parent| {
        has_old_key |= parent.contains_key(*old_key);
    });
    if has_old_key {
        return Err(anyhow!(
            "config.yaml sets `{old_key}`, which envio {written_for} doesn't have: it was renamed \
             to `{key}` in {release}. Use `{key}` instead."
        ));
    }
    Ok(())
}

/// Calls `visit` on every mapping the path leads to, going through lists.
fn for_each_mapping_at(value: &mut Value, path: &[&str], visit: &mut dyn FnMut(&mut Mapping)) {
    if let Value::Sequence(items) = value {
        for item in items {
            for_each_mapping_at(item, path, visit);
        }
    } else if let Value::Mapping(mapping) = value {
        match path {
            [] => visit(mapping),
            [key, rest @ ..] => {
                if let Some(child) = mapping.get_mut(*key) {
                    for_each_mapping_at(child, rest, visit);
                }
            }
        }
    }
}

fn for_each_mapping(value: &mut Value, visit: &mut dyn FnMut(&mut Mapping)) {
    if let Value::Sequence(items) = value {
        for item in items {
            for_each_mapping(item, visit);
        }
    } else if let Value::Mapping(mapping) = value {
        visit(mapping);
        for (_, child) in mapping {
            for_each_mapping(child, visit);
        }
    }
}

/// `rpc_config` was one endpoint, or several under one `url`, and always the
/// chain's main source.
fn replace_rpc_config(chain: &mut Mapping) {
    let Some(rpc_config) = chain.remove("rpc_config") else {
        return;
    };
    let urls = match rpc_config.get("url").cloned() {
        Some(Value::Sequence(urls)) => urls,
        Some(url) => vec![url],
        None => vec![],
    };
    let rpcs = urls
        .into_iter()
        .map(|url| {
            Value::Mapping(Mapping::from_iter([
                ("url".into(), url),
                ("for".into(), "sync".into()),
            ]))
        })
        .collect();
    chain.insert("rpc".into(), Value::Sequence(rpcs));
}

fn drop_removed_transaction_fields(mapping: &mut Mapping) {
    if let Some(Value::Sequence(fields)) = mapping.get_mut("transaction_fields") {
        fields.retain(|field| !matches!(field.as_str(), Some("chainId" | "kind")));
    }
}

fn drop_repeated_addresses(contract: &mut Mapping) {
    if let Some(Value::Sequence(addresses)) = contract.get_mut("address") {
        let mut seen = HashSet::new();
        addresses.retain(|address| {
            address
                .as_str()
                .is_none_or(|address| seen.insert(address.to_lowercase()))
        });
    }
}

/// A chain could list a contract several times to give it several addresses.
/// Entries that differ in more than the address are left to be refused.
fn merge_repeated_contracts(chain: &mut Mapping) {
    let Some(Value::Sequence(contracts)) = chain.get_mut("contracts") else {
        return;
    };
    let mut merged: Vec<(Value, Vec<Value>)> = Vec::new();
    for mut contract in std::mem::take(contracts) {
        let addresses = take_addresses(&mut contract);
        match merged.iter_mut().find(|(earlier, _)| *earlier == contract) {
            Some((_, earlier_addresses)) => earlier_addresses.extend(addresses),
            None => merged.push((contract, addresses)),
        }
    }
    for (mut contract, addresses) in merged {
        if let Value::Mapping(contract) = &mut contract
            && !addresses.is_empty()
        {
            contract.insert("address".into(), Value::Sequence(addresses));
            drop_repeated_addresses(contract);
        }
        contracts.push(contract);
    }
}

fn take_addresses(contract: &mut Value) -> Vec<Value> {
    match contract
        .as_mapping_mut()
        .and_then(|contract| contract.remove("address"))
    {
        Some(Value::Sequence(addresses)) => addresses,
        Some(Value::Null) | None => vec![],
        Some(address) => vec![address],
    }
}

/// HyperSync drops chains over time, and the release the project is written for
/// had an endpoint for this one.
fn name_dropped_hypersync_endpoint(chain: &mut Mapping) {
    let Some(chain_id) = chain.get("id").and_then(Value::as_u64) else {
        return;
    };
    let mut has_main_rpc = false;
    if let Some(rpc) = chain.get_mut("rpc") {
        for_each_mapping_at(rpc, &[], &mut |rpc| {
            has_main_rpc |= rpc.get("for").is_none_or(|purpose| purpose == "sync");
        });
        has_main_rpc |= rpc.is_string();
    }
    if chain.contains_key("hypersync_config")
        || has_main_rpc
        || get_default_hypersync_endpoint(chain_id).is_ok()
    {
        return;
    }
    let url = format!("https://{chain_id}.hypersync.xyz");
    chain.insert(
        "hypersync_config".into(),
        Value::Mapping(Mapping::from_iter([("url".into(), url.into())])),
    );
}

/// The schema.graphql as this release would have it written.
pub(crate) fn upgrade_schema(schema: &mut Document<'_, String>, written_for: EnvioVersion) {
    for definition in &mut schema.definitions {
        let Definition::TypeDefinition(TypeDefinition::Object(entity)) = definition else {
            continue;
        };
        if written_for < EnvioVersion::new(3, 5, 0) {
            for field in &mut entity.fields {
                if field.name == ID_FIELD_NAME
                    && let Type::NamedType(_) = field.field_type
                {
                    field.field_type = Type::NonNullType(Box::new(field.field_type.clone()));
                }
            }
        }
        // Later releases don't have the column, which envio filled in itself.
        if written_for < EnvioVersion::new(3, 9, 0) {
            entity.directives.retain(|directive| {
                let only_write_timestamp = GraphqlValue::List(vec![GraphqlValue::String(
                    "db_write_timestamp".to_string(),
                )]);
                directive.name != "index"
                    || directive.arguments != [("fields".to_string(), only_write_timestamp)]
            });
        }
    }
}

const ENTITY_DIRECTIVES: &[&str] = &["crossChain", "index", "internal", "storage"];
const FIELD_DIRECTIVES: &[&str] = &["config", "derivedFrom", "index"];

/// Refuses what the schema parser passes over in silence. Only for a project
/// newer than this release: an older one may carry a directive that envio never
/// read, such as a subgraph's `@entity`.
pub(crate) fn refuse_unknown_directives(schema: &Document<'_, String>, source: &str) -> Result<()> {
    let refuse_unknown = |directives: &[Directive<'_, String>], known: &[&str], on: String| {
        directives
            .iter()
            .find(|directive| !known.contains(&directive.name.as_str()))
            .map_or(Ok(()), |directive| {
                Err(anyhow!(
                    "{source}:{}: unknown directive `@{}` on {on}",
                    directive.position,
                    directive.name
                ))
            })
    };

    for definition in &schema.definitions {
        match definition {
            Definition::TypeDefinition(TypeDefinition::Object(entity)) => {
                refuse_unknown(
                    &entity.directives,
                    ENTITY_DIRECTIVES,
                    format!("`{}`", entity.name),
                )?;
                for field in &entity.fields {
                    let on = format!("`{}.{}`", entity.name, field.name);
                    refuse_unknown(&field.directives, FIELD_DIRECTIVES, on.clone())?;
                    // The other directives refuse an unknown argument themselves.
                    for directive in &field.directives {
                        let known: &[&str] = match directive.name.as_str() {
                            "derivedFrom" => &["field"],
                            "index" => &[],
                            _ => continue,
                        };
                        if let Some((argument, _)) = directive
                            .arguments
                            .iter()
                            .find(|(argument, _)| !known.contains(&argument.as_str()))
                        {
                            return Err(anyhow!(
                                "{source}:{}: unknown argument `{argument}` of `@{}` on {on}",
                                directive.position,
                                directive.name
                            ));
                        }
                    }
                }
            }
            Definition::TypeDefinition(TypeDefinition::Enum(definition)) => {
                refuse_unknown(
                    &definition.directives,
                    &[],
                    format!("`{}`", definition.name),
                )?;
                for value in &definition.values {
                    refuse_unknown(
                        &value.directives,
                        &[],
                        format!("`{}.{}`", definition.name, value.name),
                    )?;
                }
            }
            Definition::TypeDefinition(
                TypeDefinition::Scalar(_)
                | TypeDefinition::Interface(_)
                | TypeDefinition::Union(_)
                | TypeDefinition::InputObject(_),
            )
            | Definition::SchemaDefinition(_)
            | Definition::TypeExtension(_)
            | Definition::DirectiveDefinition(_) => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_parsing::indexer_config::IndexerConfig;
    use pretty_assertions::assert_eq;
    use std::collections::BTreeSet;

    const SCHEMA: &str = "type Transfer { id: ID! amount: BigInt! }";

    fn record(written_for: &str, yaml: &str) -> serde_json::Value {
        let version = written_for.parse().expect("version");
        let config =
            IndexerConfig::parse_yaml_written_for(version, yaml, SCHEMA).expect("read config");
        serde_json::to_value(config.config_record().expect("record")).expect("json")
    }

    fn refusal(written_for: &str, yaml: &str) -> String {
        let version = written_for.parse().expect("version");
        let error = IndexerConfig::parse_yaml_written_for(version, yaml, SCHEMA)
            .expect_err("config is refused");
        format!("{error:#}")
    }

    fn evm(chains_key: &str, settings: &str, chain: &str) -> String {
        format!(
            "name: token\n{settings}\ncontracts:\n  - name: Token\n    handler: src/token.ts\n    \
             events:\n      - event: Transfer(address indexed from, uint256 value)\n\
             {chains_key}:\n  - start_block: 5\n    {chain}\n"
        )
    }

    #[test]
    fn reads_every_older_spelling_into_the_record_of_the_current_one() {
        let (first, second) = (
            "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3",
            "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984",
        );
        let contracts = format!("contracts: [{{ name: Token, address: ['{first}', '{second}'] }}]");
        let current = record(
            "3.22.0",
            &evm(
                "chains",
                "",
                &format!("id: 1\n    max_reorg_depth: 64\n    {contracts}"),
            ),
        );
        let two_rpcs = "rpc_config: { url: [https://a.test, https://b.test], stall_timeout: 1 }";
        let older = [
            (
                "2.21.5",
                evm(
                    "networks",
                    "event_decoder: viem\nunordered_multichain_mode: true",
                    &format!(
                        "id: 1\n    confirmed_block_threshold: 64\n    {two_rpcs}\n    {contracts}"
                    ),
                ),
            ),
            (
                "2.32.12",
                evm(
                    "networks",
                    "output: generated\npreload_handlers: true\nfield_selection: { \
                     transaction_fields: [hash, kind, chainId] }",
                    &format!("id: 1\n    confirmed_block_threshold: 64\n    {contracts}"),
                ),
            ),
            (
                "3.1.0-rc.0",
                evm(
                    "chains",
                    "",
                    &format!(
                        "id: 1\n    max_reorg_depth: 64\n    contracts: [{{ name: Token, address: \
                         ['{first}', '{}', '{second}'] }}]",
                        first.to_lowercase()
                    ),
                ),
            ),
            (
                "3.21.1",
                evm(
                    "chains",
                    "",
                    &format!(
                        "id: 1\n    max_reorg_depth: 64\n    contracts: [{{ name: Token, address: \
                         '{first}' }}, {{ name: Token, address: '{second}' }}]"
                    ),
                ),
            ),
        ];

        let records = older.map(|(version, yaml)| (version, record(version, &yaml)));

        assert_eq!(
            records,
            ["2.21.5", "2.32.12", "3.1.0-rc.0", "3.21.1"].map(|version| (version, current.clone()))
        );
    }

    #[test]
    fn keeps_a_column_name_reserved_since() {
        let schema = "type Transfer { id: ID! envio_source: String! }";
        let yaml = evm("chains", "", "id: 1\n    contracts: [{ name: Token }]");
        let field_names = |version: &str| {
            let version = version.parse().expect("version");
            IndexerConfig::parse_yaml_written_for(version, &yaml, schema)
                .ok()
                .map(|config| config.config_record().expect("record"))
                .map(|record| serde_json::to_value(record).expect("json"))
                .map(|record| record["tables"][0]["fields"][1]["name"].clone())
        };

        assert_eq!(
            ["3.1.0", "3.2.0"].map(field_names),
            [Some("envio_source".into()), None]
        );
    }

    #[test]
    fn reads_a_chain_hypersync_no_longer_serves() {
        let contracts = "contracts: [{ name: Token }]";
        let with_rpc = format!("rpc: {{ url: https://a.test, for: sync }}\n    {contracts}");
        let with_fallback =
            format!("rpc: {{ url: https://a.test, for: fallback }}\n    {contracts}");

        assert_eq!(
            [contracts, with_fallback.as_str()].map(|rest| record(
                "2.32.12",
                &evm("networks", "", &format!("id: 17000\n    {rest}"))
            )),
            [&with_rpc, &with_rpc].map(|rest| record(
                "3.22.0",
                &evm("chains", "", &format!("id: 17000\n    {rest}"))
            ))
        );
    }

    #[test]
    fn reads_a_fuel_reorg_depth_that_never_had_an_effect() {
        let fuel = |setting: &str| {
            format!(
                "name: greeter\necosystem: fuel\ncontracts: []\nchains:\n  - id: 9889\n    \
                 start_block: 0\n    contracts: []\n{setting}"
            )
        };

        assert_eq!(
            record("3.20.0", &fuel("    max_reorg_depth: 64\n")),
            record("3.21.0", &fuel(""))
        );
    }

    #[test]
    fn refuses_keys_the_version_does_not_have() {
        let chain = "id: 1\n    contracts: [{ name: Token }]";
        let both = format!("{}networks: []\n", evm("chains", "", chain));
        let refusals = [
            refusal("2.32.12", &evm("chains", "", chain)),
            refusal("2.32.12", &both),
            refusal(
                "2.21.5",
                &evm("networks", "", &format!("{chain}\n    max_reorg_depth: 1")),
            ),
            refusal(
                "3.0.0",
                &evm("chains", "", &format!("{chain}\n    skip: true")),
            ),
            refusal("3.0.0", &evm("networks", "", chain)),
            refusal("3.0.0", &both),
            refusal("3.10.0", "name: a\necosystem: svm\nchains: []"),
        ];

        assert_eq!(
            refusals,
            [
                "config.yaml sets `chains`, which envio 2.32.12 doesn't have: it was added in 3.0.0. Use `networks` instead, or upgrade the project to envio 3.0.0 or later.",
                "config.yaml sets `chains`, which envio 2.32.12 doesn't have: it was added in 3.0.0. Use `networks` instead, or upgrade the project to envio 3.0.0 or later.",
                "config.yaml sets `max_reorg_depth`, which envio 2.21.5 doesn't have: it was added in 3.0.0. Use `confirmed_block_threshold` instead, or upgrade the project to envio 3.0.0 or later.",
                "config.yaml sets `skip`, which envio 3.0.0 doesn't have: it was added in 3.1.0. Remove it, or upgrade the project to envio 3.1.0 or later.",
                "config.yaml sets `networks`, which envio 3.0.0 doesn't have: it was renamed to `chains` in 3.0.0. Use `chains` instead.",
                "config.yaml sets `networks`, which envio 3.0.0 doesn't have: it was renamed to `chains` in 3.0.0. Use `chains` instead.",
                "Reading a Solana config.yaml written for envio 3.10.0 isn't supported: programs were experimental before 3.11.0. Upgrade the project's envio",
            ]
        );
    }

    #[test]
    fn takes_only_an_exact_supported_version() {
        let read = |version: &str| {
            version
                .parse::<EnvioVersion>()
                .map(|version| version.to_string())
                .map_err(|error| error.to_string())
        };
        let not_exact = Err(
            "Pass the exact envio version the project has installed, such as 3.0.0".to_string(),
        );

        assert_eq!(
            [
                "2.21.5",
                "3.3.0-alpha.11",
                "^3.0.0",
                "latest",
                "3.0",
                "3.0.0-",
                "2.21.4"
            ]
            .map(read),
            [
                Ok("2.21.5".to_string()),
                Ok("3.3.0".to_string()),
                not_exact.clone(),
                not_exact.clone(),
                not_exact.clone(),
                not_exact,
                Err(
                    "The oldest envio version supported is 2.21.5. Upgrade the project's envio"
                        .to_string()
                ),
            ]
        );
    }

    #[test]
    fn reads_a_newer_version_up_to_the_next_major() {
        let this = Some(EnvioVersion::new(3, 21, 1));
        let read = |project: EnvioVersion, this: Option<EnvioVersion>| {
            (
                project
                    .refuse_newer_major_than(this)
                    .err()
                    .map(|error| error.to_string()),
                project.is_newer_than(this),
                project.newer_project_hint_for(this),
                project.upgrade_tip_for(this),
            )
        };

        assert_eq!(
            [
                read(EnvioVersion::new(3, 21, 0), this),
                read(EnvioVersion::new(3, 21, 1), this),
                read(EnvioVersion::new(3, 22, 0), this),
                read(EnvioVersion::new(4, 0, 0), this),
                read(EnvioVersion::new(4, 0, 0), None),
            ],
            [
                (
                    None,
                    false,
                    None,
                    Some(
                        "Tip: this project is on envio 3.21.0. Later releases sync faster and fix \
                         known issues: pnpm add envio@latest"
                            .to_string()
                    )
                ),
                (None, false, None, None),
                (
                    None,
                    true,
                    Some(
                        "The project is on envio 3.22.0 and this is envio 3.21.1, which doesn't \
                         know what later versions added. Run the command with envio 3.22.0 or later"
                            .to_string()
                    ),
                    None
                ),
                (
                    Some(
                        "This is envio 3.21.1, which can't read a project of a later major version. \
                         Run the command with envio 4.0.0 or later"
                            .to_string()
                    ),
                    true,
                    Some(
                        "The project is on envio 4.0.0 and this is envio 3.21.1, which doesn't \
                         know what later versions added. Run the command with envio 4.0.0 or later"
                            .to_string()
                    ),
                    None
                ),
                (
                    None,
                    false,
                    None,
                    Some(
                        "Tip: this project is on envio 4.0.0. Later releases sync faster and fix \
                         known issues: pnpm add envio@latest"
                            .to_string()
                    )
                ),
            ]
        );
    }

    #[test]
    fn refuses_schema_directives_it_does_not_know() {
        let refusal = |schema: &str| {
            let document = graphql_parser::parse_schema::<String>(schema).expect("schema");
            refuse_unknown_directives(&document, "schema.graphql")
                .err()
                .map(|error| error.to_string())
        };
        let refused = |message: &str| Some(message.to_string());

        assert_eq!(
            [
                r#"type A @crossChain @internal @storage(postgres: true) @index(fields: ["b"]) {
                     id: ID! b: BigInt! @index @config(precision: 5) c: [C!]! @derivedFrom(field: "a")
                   } enum E { ONE }"#,
                "type A @new { id: ID! }",
                "type A { id: ID! @new }",
                "type A { id: ID! b: Int! @index(new: true) }",
                r#"type A { id: ID! c: [C!]! @derivedFrom(field: "a", new: true) }"#,
                "enum E @new { ONE }",
                "enum E { ONE @new }",
            ]
            .map(refusal),
            [
                None,
                refused("schema.graphql:1:8: unknown directive `@new` on `A`"),
                refused("schema.graphql:1:18: unknown directive `@new` on `A.id`"),
                refused("schema.graphql:1:26: unknown argument `new` of `@index` on `A.b`"),
                refused("schema.graphql:1:27: unknown argument `new` of `@derivedFrom` on `A.c`"),
                refused("schema.graphql:1:8: unknown directive `@new` on `E`"),
                refused("schema.graphql:1:14: unknown directive `@new` on `E.ONE`"),
            ]
        );
    }

    /// The paths of every key a config.yaml can set, as `CONFIG_KEY_CHANGES` spells them.
    fn key_paths(
        schema: &serde_json::Value,
        node: &serde_json::Value,
        path: &str,
        open_types: &[&str],
        paths: &mut BTreeSet<String>,
    ) {
        if let Some(name) = node["$ref"]
            .as_str()
            .and_then(|reference| reference.strip_prefix("#/$defs/"))
            // An instruction's argument types nest in themselves.
            && !open_types.contains(&name)
        {
            let open_types = [open_types, &[name]].concat();
            key_paths(schema, &schema["$defs"][name], path, &open_types, paths);
        }
        for union in ["anyOf", "oneOf", "allOf"] {
            for variant in node[union].as_array().into_iter().flatten() {
                key_paths(schema, variant, path, open_types, paths);
            }
        }
        for nested in ["items", "additionalProperties"] {
            if node[nested].is_object() {
                key_paths(schema, &node[nested], path, open_types, paths);
            }
        }
        for (key, child) in node["properties"].as_object().into_iter().flatten() {
            let child_path = format!("{path}{key}");
            key_paths(schema, child, &format!("{child_path}."), open_types, paths);
            paths.insert(child_path);
        }
    }

    #[test]
    fn every_config_key_has_the_release_it_was_added_in() {
        let mut keys = String::new();
        for (name, ecosystem, schema) in [
            (
                "evm",
                ChangedIn::Evm,
                include_str!("../../../envio/evm.schema.json"),
            ),
            (
                "fuel",
                ChangedIn::Fuel,
                include_str!("../../../envio/fuel.schema.json"),
            ),
            (
                "svm",
                ChangedIn::Svm,
                include_str!("../../../envio/svm.schema.json"),
            ),
        ] {
            let schema = serde_json::from_str(schema).expect("JSON Schema");
            let mut paths = BTreeSet::new();
            key_paths(&schema, &schema, "", &[], &mut paths);
            for path in paths {
                let is_newer = CONFIG_KEY_CHANGES.iter().any(|key_change| {
                    path.strip_prefix(key_change.path)
                        .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
                        && matches!(key_change.change, KeyChange::Added)
                        && (key_change.changed_in == ChangedIn::EveryEcosystem
                            || key_change.changed_in == ecosystem)
                });
                if !is_newer {
                    keys.push_str(&format!("{name} {path}\n"));
                }
            }
        }

        assert_eq!(
            keys,
            include_str!("oldest_config_keys.txt"),
            "A config.yaml key was added, renamed or removed. Add it to CONFIG_KEY_CHANGES with \
             the release it ships in, so `envio config view --envio-version` still reads projects \
             of earlier releases. Never edit oldest_config_keys.txt for a new key."
        );
    }
}

use crate::{
    config_parsing::{
        abi_compat::AbiType,
        chain_helpers::Network,
        entity_parsing::{Entity, Field, GraphQLEnum},
        event_parsing::abi_to_type_ident,
        indexer_config::{self, Ecosystem, IndexerConfig, SelectedField},
    },
    constants::{
        project_paths::{
            DEFAULT_CONFIG_PATH, DEFAULT_PROJECT_ROOT_PATH, ENVIO_DIR, ENVIO_ENV_DTS_FILE,
            ENVIO_TYPES_FILE,
        },
        reserved_keywords::{ENVIO_TYPE_EXPORTS, GENERATED_GLOBAL_TYPE_REFERENCES},
    },
    project_paths::{ParsedProjectPaths, path_utils::normalize_path},
    type_schema::TypeIdent,
    utils::text::{Capitalize, CapitalizedOptions, CaseOptions, shell_quote},
};
use anyhow::{Context, Result};
use convert_case::{Case, Casing};
use std::path::Path;

// ============== Template Types ==============

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct GraphQlEnumTypeTemplate {
    pub name: CapitalizedOptions,
    pub params: Vec<CapitalizedOptions>,
}

impl GraphQlEnumTypeTemplate {
    fn from_config_gql_enum(gql_enum: &GraphQLEnum) -> Result<Self> {
        let params: Vec<CapitalizedOptions> = gql_enum
            .values
            .iter()
            .map(|value| Ok(value.to_capitalized_options()))
            .collect::<Result<_>>()
            .context(format!(
                "Failed templating gql enum fields of enum: {}",
                gql_enum.name
            ))?;
        Ok(GraphQlEnumTypeTemplate {
            name: gql_enum.name.to_capitalized_options(),
            params,
        })
    }
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct EntityParamTypeTemplate {
    pub field_name: CapitalizedOptions,
    pub field_type: TypeIdent,
    pub is_entity_field: bool,
    /// Whether this field is derived from another entity (not stored in DB).
    pub is_derived_field: bool,
}

impl EntityParamTypeTemplate {
    fn from_entity_field(field: &Field, config: &IndexerConfig) -> Result<Self> {
        let field_type: TypeIdent = field
            .field_type
            .to_type_ident(&config.schema)
            .context("Failed getting rescript type")?;

        Ok(EntityParamTypeTemplate {
            field_name: field.name.to_capitalized_options(),
            field_type,
            is_entity_field: field.field_type.is_entity_field(&config.schema)?,
            is_derived_field: field.field_type.is_derived_from(),
        })
    }
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct DerivedFieldTemplate {
    pub field_name: String,
    pub derived_from_entity: String,
    pub derived_from_field: String,
    pub description: Option<String>,
}

#[derive(Debug, PartialEq, Clone)]
pub(crate) struct EntityRecordTypeTemplate {
    pub name: CapitalizedOptions,
    pub params: Vec<EntityParamTypeTemplate>,
    // False when the entity's rows belong to a single chain, so the
    // indexer-level (chain-agnostic) test APIs have to take a chain id.
    pub cross_chain: bool,
}

impl EntityRecordTypeTemplate {
    fn from_config_entity(entity: &Entity, config: &IndexerConfig) -> Result<Self> {
        let params: Vec<EntityParamTypeTemplate> = entity
            .get_fields()
            .iter()
            .map(|field| EntityParamTypeTemplate::from_entity_field(field, config))
            .collect::<Result<_>>()
            .context(format!(
                "Failed templating entity fields of entity: {}",
                entity.name
            ))?;

        Ok(EntityRecordTypeTemplate {
            name: entity.name.to_capitalized_options(),
            params,
            cross_chain: entity.is_cross_chain(config.default_chain_scope),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct FieldSelection {
    transaction_fields: Vec<SelectedFieldTemplate>,
    block_fields: Vec<SelectedFieldTemplate>,
}

struct FieldSelectionOptions {
    transaction_fields: Vec<SelectedField>,
    block_fields: Vec<SelectedField>,
}

impl FieldSelection {
    fn default_block_fields() -> Vec<SelectedField> {
        vec![
            SelectedField {
                name: "number".to_string(),
                data_type: TypeIdent::Int,
            },
            SelectedField {
                name: "timestamp".to_string(),
                data_type: TypeIdent::Int,
            },
            SelectedField {
                name: "hash".to_string(),
                data_type: TypeIdent::Hex,
            },
        ]
    }

    fn new(options: FieldSelectionOptions) -> Self {
        Self::new_with_default_block_fields(options, Self::default_block_fields())
    }

    fn new_without_defaults(options: FieldSelectionOptions) -> Self {
        Self::new_with_default_block_fields(options, vec![])
    }

    fn new_with_default_block_fields(
        options: FieldSelectionOptions,
        default_block_fields: Vec<SelectedField>,
    ) -> Self {
        Self {
            transaction_fields: options
                .transaction_fields
                .into_iter()
                .map(SelectedFieldTemplate::new)
                .collect(),
            block_fields: default_block_fields
                .into_iter()
                .chain(options.block_fields)
                .map(SelectedFieldTemplate::new)
                .collect(),
        }
    }

    fn global_selection(cfg: &indexer_config::FieldSelection) -> Self {
        Self::new(FieldSelectionOptions {
            transaction_fields: cfg.transaction_fields.clone(),
            block_fields: cfg.block_fields.clone(),
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
struct SelectedFieldTemplate {
    name: CaseOptions,
    ts_type: String,
}

impl SelectedFieldTemplate {
    fn new(field: SelectedField) -> Self {
        Self {
            ts_type: field.data_type.to_ts_type_string(),
            name: field.name.into(),
        }
    }
}

pub(crate) struct ProjectTemplate {
    envio_types_dts: String,
}

/// Write `contents` to `path` only when it differs from what's on disk.
/// Saves an mtime bump on every codegen run when nothing has changed, so
/// downstream watchers (tsc --watch) won't see spurious invalidations.
/// Whether it wrote.
fn write_if_changed(path: &Path, contents: &str) -> std::io::Result<bool> {
    if let Ok(existing) = std::fs::read_to_string(path)
        && existing == contents
    {
        return Ok(false);
    }
    std::fs::write(path, contents)?;
    Ok(true)
}

/// What to tell a user whose project has a config.yaml when its types were
/// generated from another config: every config of a project shares one
/// `.envio/types.d.ts`.
fn types_from_other_config_warning(project_paths: &ParsedProjectPaths) -> Option<String> {
    let default_config = normalize_path(project_paths.project_root.join(DEFAULT_CONFIG_PATH));
    if project_paths.config == default_config || !default_config.exists() {
        return None;
    }
    let directory_flag = if project_paths.project_root == Path::new(DEFAULT_PROJECT_ROOT_PATH) {
        String::new()
    } else {
        format!(
            " --directory {}",
            shell_quote(&project_paths.project_root.display().to_string())
        )
    };
    Some(format!(
        "The types in {ENVIO_DIR}/{ENVIO_TYPES_FILE} now come from {}, so code written for \
         {DEFAULT_CONFIG_PATH} may no longer type-check. To restore them, run `envio \
         codegen{directory_flag} --config {DEFAULT_CONFIG_PATH}`.",
        project_paths.config_relative_to_root().display(),
    ))
}

impl ProjectTemplate {
    /// The generated `.envio/types.d.ts` contents (the `declare module "envio"`
    /// augmentation binding this config's chains/contracts/entities/enums).
    pub(crate) fn indexer_types_dts(&self) -> &str {
        &self.envio_types_dts
    }

    pub(crate) fn generate_templates(&self, project_paths: &ParsedProjectPaths) -> Result<()> {
        // 1. `.envio/types.d.ts`: augments `envio` with project-derived
        //    chains/contracts/entities/enums.
        std::fs::create_dir_all(&project_paths.envio_dir)
            .context("Failed to create .envio directory")?;
        let types_changed =
            write_if_changed(&project_paths.envio_types_dts(), &self.envio_types_dts)
                .context("Failed writing .envio/types.d.ts")?;
        if types_changed && let Some(warning) = types_from_other_config_warning(project_paths) {
            eprintln!("Warning: {warning}");
        }

        // 2. `.envio/.gitignore`: keeps `types.d.ts` out of git while leaving
        //    sibling artifacts (like cache/) tracked. Written once; never
        //    overwritten so users may add their own entries.
        let gitignore_path = project_paths.envio_dir.join(".gitignore");
        if !gitignore_path.exists() {
            std::fs::write(
                &gitignore_path,
                "# Ephemeral codegen output. Add other .envio entries here as \
                 needed.\ntypes.d.ts\n",
            )
            .context("Failed writing .envio/.gitignore")?;
        }

        // 3. `envio-env.d.ts`: committed glue file at the project root. Pulls
        //    `.envio/types.d.ts` into the TS program so the augmented `envio`
        //    module surface is visible to user handlers.
        let envio_env = format!(
            "/**\n * This file is generated by HyperIndex codegen. Do not edit manually.\n * It \
             wires project-specific types from `.envio/types.d.ts` into the `envio` module.\n * \
             If your project's types look out of date, run `envio codegen`\n * (or your package \
             manager's `codegen` script, e.g. `pnpm codegen`).\n */\n/// <reference \
             path=\"./{}/{}\" />\n",
            ENVIO_DIR, ENVIO_TYPES_FILE,
        );
        write_if_changed(&project_paths.envio_env_dts(), &envio_env)
            .with_context(|| format!("Failed writing {ENVIO_ENV_DTS_FILE} to project root"))?;

        Ok(())
    }

    /// Convert a TypeScript type string for use in envio.d.ts.
    /// AccessList/AuthorizationList are internal HyperSync types; use `unknown[]` in .d.ts.
    fn to_envio_dts_type(ts_type: &str) -> String {
        if ts_type.contains("HyperSyncClient") {
            ts_type
                .replace("HyperSyncClient.ResponseTypes.accessList", "unknown")
                .replace("HyperSyncClient.ResponseTypes.authorizationList", "unknown")
        } else {
            ts_type.to_string()
        }
    }

    /// An EVM event's `block` / `transaction` types: envio's `EvmBlock` /
    /// `EvmTransaction` over the event's own `field_selection`, or the global
    /// one when it has none.
    fn evm_event_block_and_transaction_ts_types(
        event: &indexer_config::Event,
        global_field_selection: &FieldSelection,
    ) -> (String, String) {
        let event_field_selection = event.field_selection.as_ref().map(|event_fs| {
            FieldSelection::new(FieldSelectionOptions {
                block_fields: event_fs.block_fields.clone(),
                transaction_fields: event_fs.transaction_fields.clone(),
            })
        });
        let selection = event_field_selection
            .as_ref()
            .unwrap_or(global_field_selection);
        let block_fields = Self::field_names_to_ts_tuple(&selection.block_fields);
        (
            format!("EvmBlock<{{ block: {block_fields} }}>"),
            format!(
                "EvmTransaction<{{ block: {block_fields}, transaction: {} }}>",
                Self::field_names_to_ts_tuple(&selection.transaction_fields)
            ),
        )
    }

    fn field_names_to_ts_tuple(fields: &[SelectedFieldTemplate]) -> String {
        use itertools::Itertools;
        let names = fields
            .iter()
            .map(|field| format!("\"{}\"", field.name.camel))
            .unique()
            .join(", ");
        format!("[{names}]")
    }

    /// Generate a full TypeScript event type for use in EvmContracts/FuelContracts.
    /// Produces a type with contractName, eventName, params, block, transaction, etc.
    fn generate_contract_event_ts_type(
        contract_name: &str,
        event: &indexer_config::Event,
        chain_id_type_name: &str,
        block_ts_type: &str,
        transaction_ts_type: &str,
    ) -> String {
        // Build params TS type
        let params_ts = match &event.kind {
            indexer_config::EventKind::Params(params) if !params.is_empty() => {
                let fields: Vec<String> = params
                    .iter()
                    .map(|p| {
                        let ts_type = Self::to_envio_dts_type(
                            &abi_to_type_ident(&p.received_kind()).to_ts_type_string(),
                        );
                        format!("readonly {}: {}", p.name, ts_type)
                    })
                    .collect();
                format!("{{ {} }}", fields.join("; "))
            }
            indexer_config::EventKind::Fuel(indexer_config::FuelEventKind::Mint)
            | indexer_config::EventKind::Fuel(indexer_config::FuelEventKind::Burn) => {
                "{ readonly subId: string; readonly amount: bigint }".to_string()
            }
            indexer_config::EventKind::Fuel(indexer_config::FuelEventKind::Transfer)
            | indexer_config::EventKind::Fuel(indexer_config::FuelEventKind::Call) => {
                "{ readonly to: Address; readonly assetId: string; readonly amount: bigint }"
                    .to_string()
            }
            indexer_config::EventKind::Fuel(indexer_config::FuelEventKind::LogData(type_ident)) => {
                // Reference FuelTypes namespace for the contract's ABI type.
                // Use `to_ts_type_string_with_namespace` so nested type
                // parameters (e.g. `type4<type26>`) also get the namespace
                // prefix recursively.
                type_ident.to_ts_type_string_with_namespace(&format!("FuelTypes.{}", contract_name))
            }
            indexer_config::EventKind::Params(_) | indexer_config::EventKind::Svm(_) => {
                "undefined".to_string()
            }
        };

        format!(
            r#""{}": {{
/** The name of the event. */
readonly eventName: "{}";
/** The name of the contract that emitted this event. */
readonly contractName: "{}";
/** The unique identifier of the blockchain network where this event occurred. */
readonly chainId: {};
/** The parameters or arguments associated with this event. */
readonly params: {};
/** The block in which this event was recorded. Select its fields with the handler's `fields` option or `field_selection` in config.yaml. */
readonly block: {};
/** The transaction that triggered this event. Select its fields with the handler's `fields` option or `field_selection` in config.yaml. */
readonly transaction: {};
/** The index of this event's log within the block. */
readonly logIndex: number;
/** The address of the contract that emitted this event. */
readonly srcAddress: Address;
}};"#,
            event.name,
            event.name,
            contract_name,
            chain_id_type_name,
            params_ts,
            block_ts_type,
            transaction_ts_type,
        )
    }

    /// Build the `where` filter TS type for an event: a record of its params
    /// wrapped in FieldFilter, nested under a `params` key. The
    /// `transaction` and `block` filters are the same for every event, so
    /// `index.d.ts` has them. Only EVM events have param filters; Fuel events
    /// produce an empty record. A non-indexed array or struct is left out: it
    /// can't be filtered by. Indexed-struct filters render as positional
    /// tuples: at runtime they're delivered as keccak256 topic hashes anyway.
    /// An anonymous event is marked `anonymous: true`, which makes `where`
    /// required, and its first indexed param (its topic0) is required in every
    /// filter, by values alone: they are what its logs are fetched by.
    fn generate_event_where_ts(event: &indexer_config::Event) -> String {
        let anonymous = event.sighash.is_none();
        let params_ts = match &event.kind {
            indexer_config::EventKind::Params(params) => {
                let topic0_param = params
                    .iter()
                    .find(|p| p.indexed)
                    .filter(|_| anonymous)
                    .map(|p| p.name.as_str());
                let filterable_fields: Vec<String> = params
                    .iter()
                    .filter(|p| {
                        p.indexed
                            || !matches!(
                                p.kind,
                                AbiType::Array(_) | AbiType::FixedArray(..) | AbiType::Tuple(_)
                            )
                    })
                    .map(|p| {
                        let ts_type = Self::to_envio_dts_type(
                            &crate::config_parsing::event_parsing::abi_to_type_ident_positional(
                                &p.kind,
                            )
                            .to_ts_type_string(),
                        );
                        if topic0_param == Some(p.name.as_str()) {
                            format!("readonly {}: SingleOrMultiple<{}>", p.name, ts_type)
                        } else {
                            format!("readonly {}?: FieldFilter<{}>", p.name, ts_type)
                        }
                    })
                    .collect();
                if filterable_fields.is_empty() {
                    "{}".to_string()
                } else {
                    format!("{{ {} }}", filterable_fields.join("; "))
                }
            }
            indexer_config::EventKind::Fuel(_) | indexer_config::EventKind::Svm(_) => {
                "{}".to_string()
            }
        };
        if anonymous {
            format!(
                "{{ readonly anonymous: true; readonly params: {} }}",
                params_ts
            )
        } else {
            format!("{{ readonly params: {} }}", params_ts)
        }
    }

    pub(crate) fn from_config(cfg: &IndexerConfig) -> Result<Self> {
        let entities: Vec<EntityRecordTypeTemplate> = cfg
            .get_entities()
            .iter()
            .map(|entity| EntityRecordTypeTemplate::from_config_entity(entity, cfg))
            .collect::<Result<_>>()
            .context("Failed generating entity template types")?;

        let gql_enums: Vec<GraphQlEnumTypeTemplate> = cfg
            .get_gql_enums()
            .iter()
            .map(|gql_enum| GraphQlEnumTypeTemplate::from_config_gql_enum(gql_enum))
            .collect::<Result<_>>()
            .context("Failed generating enum template types")?;

        let chain_ids: Vec<u64> = cfg.chains.values().map(|chain| chain.id).collect();

        let global_field_selection = match cfg.get_ecosystem() {
            // SVM blocks expose only {slot, hash, time}; skip the EVM default
            // block fields the global selection would otherwise prepend.
            Ecosystem::Svm => FieldSelection::new_without_defaults(FieldSelectionOptions {
                transaction_fields: cfg.field_selection.transaction_fields.clone(),
                block_fields: cfg.field_selection.block_fields.clone(),
            }),
            Ecosystem::Evm | Ecosystem::Fuel => {
                FieldSelection::global_selection(&cfg.field_selection)
            }
        };

        // Helper function to convert kebab-case to camelCase
        let kebab_to_camel = |s: &str| -> String { s.to_case(Case::Camel) };

        // Helper function to convert chain ID to chain name
        let chain_id_to_name = |chain_id: u64, ecosystem: &Ecosystem| -> String {
            match ecosystem {
                Ecosystem::Evm => Network::from_repr(chain_id)
                    .map(|n| kebab_to_camel(&n.to_string()))
                    .unwrap_or_else(|| chain_id.to_string()),
                Ecosystem::Fuel => {
                    // For Fuel, use chain ID directly when no proper name exists
                    chain_id.to_string()
                }
                Ecosystem::Svm => {
                    // For SVM, use chain ID directly when no proper name exists
                    chain_id.to_string()
                }
            }
        };

        // Body strings (`evm_chains_body`, `evm_contracts_body`, …) are
        // inlined directly into `Global.config` by
        // `wrap_envio_module_augmentation`. Names that *would* collide with
        // envio's internal generics (`EvmContracts<Config>` etc.) are avoided
        // by inlining instead of naming.
        let fuel_types_namespace: Option<String>;
        let evm_chains_body: String;
        let evm_contracts_body: String;
        let evm_event_filters_body: String;
        let fuel_chains_body: String;
        let fuel_contracts_body: String;
        let svm_chains_body: String;
        let svm_programs_body: String;
        let entities_body: String;
        let enums_body: String;
        {
            // EVM chain table (inlined into Global.config.evm.chains).
            let evm_chains_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Evm {
                chain_ids
                    .iter()
                    .map(|&chain_id| {
                        let chain_name = chain_id_to_name(chain_id, &Ecosystem::Evm);
                        format!("\"{}\": {{ id: {} }};", chain_name, chain_id)
                    })
                    .collect()
            } else {
                vec![]
            };
            evm_chains_body = if evm_chains_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", evm_chains_entries.join("\n"))
            };
            // Inline chainId union for event payloads. Empty ecosystem →
            // error string so users see a useful message in tsc errors.
            let evm_chain_id_inline: String = if evm_chains_entries.is_empty() {
                "\"EvmChainId is not available. Configure EVM chains in config.yaml and run 'envio \
                 codegen'\""
                    .to_string()
            } else {
                chain_ids
                    .iter()
                    .map(|chain_id| chain_id.to_string())
                    .collect::<Vec<_>>()
                    .join(" | ")
            };

            let evm_contracts_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Evm {
                cfg.get_contracts()
                    .into_iter()
                    .map(|contract| {
                        let name = &contract.name;
                        let event_entries: Vec<String> = contract
                            .events
                            .iter()
                            .map(|event| {
                                let (block_ts_type, transaction_ts_type) =
                                    Self::evm_event_block_and_transaction_ts_types(
                                        event,
                                        &global_field_selection,
                                    );
                                Self::generate_contract_event_ts_type(
                                    name,
                                    event,
                                    &evm_chain_id_inline,
                                    &block_ts_type,
                                    &transaction_ts_type,
                                )
                            })
                            .collect();
                        format!("\"{}\": {{\n{}\n}};", name, event_entries.join("\n"))
                    })
                    .collect()
            } else {
                vec![]
            };
            evm_contracts_body = if evm_contracts_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", evm_contracts_entries.join("\n"))
            };

            // EVM event filters table (inlined).
            let evm_event_filters_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Evm {
                cfg.get_contracts()
                    .into_iter()
                    .map(|contract| {
                        let name = &contract.name;
                        let event_entries: Vec<String> = contract
                            .events
                            .iter()
                            .map(|event| {
                                format!(
                                    "    \"{}\": {};",
                                    event.name,
                                    Self::generate_event_where_ts(event)
                                )
                            })
                            .collect();
                        format!("\"{}\": {{\n{}\n}};", name, event_entries.join("\n"))
                    })
                    .collect()
            } else {
                vec![]
            };
            evm_event_filters_body = if evm_event_filters_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", evm_event_filters_entries.join("\n"))
            };

            // Fuel chain table (inlined).
            let fuel_chains_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Fuel {
                chain_ids
                    .iter()
                    .map(|&chain_id| {
                        let chain_name = chain_id_to_name(chain_id, &Ecosystem::Fuel);
                        format!("\"{}\": {{ id: {} }};", chain_name, chain_id)
                    })
                    .collect()
            } else {
                vec![]
            };
            fuel_chains_body = if fuel_chains_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", fuel_chains_entries.join("\n"))
            };
            let fuel_chain_id_inline: String = if fuel_chains_entries.is_empty() {
                "\"FuelChainId is not available. Configure Fuel chains in config.yaml and run \
                 'envio codegen'\""
                    .to_string()
            } else {
                chain_ids
                    .iter()
                    .map(|chain_id| chain_id.to_string())
                    .collect::<Vec<_>>()
                    .join(" | ")
            };

            // Fuel contracts table (inlined).
            let fuel_contracts_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Fuel {
                cfg.get_contracts()
                    .into_iter()
                    .map(|contract| {
                        let name = &contract.name;
                        let event_entries: Vec<String> = contract
                            .events
                            .iter()
                            .map(|event| {
                                Self::generate_contract_event_ts_type(
                                    name,
                                    event,
                                    &fuel_chain_id_inline,
                                    "FuelBlock<{}>",
                                    "FuelTransaction<{}>",
                                )
                            })
                            .collect();
                        format!("\"{}\": {{\n{}\n}};", name, event_entries.join("\n"))
                    })
                    .collect()
            } else {
                vec![]
            };
            fuel_contracts_body = if fuel_contracts_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", fuel_contracts_entries.join("\n"))
            };

            // FuelTypes namespace at file scope (referenced by Fuel event
            // payloads). No prefix: doesn't collide with envio.
            let fuel_types_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Fuel {
                cfg.get_contracts()
                    .into_iter()
                    .filter_map(|contract| {
                        let name = &contract.name;
                        if let indexer_config::Abi::Fuel(fuel_abi) = &contract.abi {
                            let ns = format!("FuelTypes.{}", name);
                            let type_entries: Vec<String> = fuel_abi
                                .to_type_decl_multi()
                                .type_declarations()
                                .iter()
                                .map(|decl| decl.to_ts_type_decl(&ns))
                                .collect();
                            if type_entries.is_empty() {
                                None
                            } else {
                                Some(format!(
                                    "namespace {} {{\n{}\n}}",
                                    name,
                                    type_entries.join("\n")
                                ))
                            }
                        } else {
                            None
                        }
                    })
                    .collect()
            } else {
                vec![]
            };
            fuel_types_namespace = (!fuel_types_entries.is_empty()).then(|| {
                format!(
                    "declare namespace FuelTypes {{\n{}\n}}",
                    fuel_types_entries.join("\n")
                )
            });

            // SVM chain table (inlined).
            let svm_chains_entries: Vec<String> = if cfg.get_ecosystem() == Ecosystem::Svm {
                chain_ids
                    .iter()
                    .map(|&chain_id| {
                        let chain_name = chain_id_to_name(chain_id, &Ecosystem::Svm);
                        format!("\"{}\": {{ id: {} }};", chain_name, chain_id)
                    })
                    .collect()
            } else {
                vec![]
            };
            svm_chains_body = if svm_chains_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", svm_chains_entries.join("\n"))
            };

            // SVM programs table: per-program record of per-instruction
            // `{ args, accounts }` shapes. Empty when no SVM programs
            // configured, or when no instruction in any program carries a
            // resolved schema (IDL / inline).
            //
            // Each instruction emits both `args` (typed from the Borsh
            // schema) and `accounts` (named string slots from the schema).
            // Handlers reach them via the literal-typed `onInstruction`
            // overload in index.d.ts.
            svm_programs_body = if cfg.get_ecosystem() == Ecosystem::Svm {
                let mut program_entries: Vec<String> = Vec::new();
                for contract in cfg.get_contracts() {
                    use crate::config_parsing::indexer_config::{Abi, EventKind};
                    let svm_abi = match &contract.abi {
                        Abi::Svm(abi) => abi,
                        Abi::Evm(_) | Abi::Fuel(_) => continue,
                    };
                    let mut instruction_entries: Vec<String> = Vec::new();
                    for event in &contract.events {
                        let svm_kind = match &event.kind {
                            EventKind::Svm(k) => k,
                            EventKind::Params(_) | EventKind::Fuel(_) => continue,
                        };
                        // No declared layout means nothing to decode; registration
                        // rejects selecting the field, and `never` keeps a
                        // handler from reading it as an object. A declared but
                        // empty one decodes to `{}`, which is selectable.
                        let args_ts = match &svm_kind.args {
                            None => "never".to_string(),
                            Some(args) => {
                                let fields = args
                                    .iter()
                                    .map(|f| {
                                        ts_svm_field(f, &svm_abi.idl.defined_types, &mut Vec::new())
                                    })
                                    .collect::<Vec<_>>()
                                    .join("; ");
                                format!("{{ {fields} }}")
                            }
                        };
                        let accounts_ts = if svm_kind.accounts.is_empty() {
                            "Readonly<Record<string, string>>".to_string()
                        } else {
                            let fields = svm_kind
                                .accounts
                                .iter()
                                .filter_map(|slot| {
                                    let name = slot.name()?;
                                    let optional = if slot.is_optional() { "?" } else { "" };
                                    Some(format!(
                                        "readonly {}{optional}: string",
                                        ts_safe_property_name(name)
                                    ))
                                })
                                .collect::<Vec<_>>()
                                .join("; ");
                            format!("{{ {fields} }}")
                        };
                        instruction_entries.push(format!(
                            "{instr}: {{ readonly args: {args}; readonly accounts: \
                             {accs} }};",
                            instr = ts_string_literal(&event.name),
                            args = args_ts,
                            accs = accounts_ts,
                        ));
                    }
                    if !instruction_entries.is_empty() {
                        program_entries.push(format!(
                            "{name}: {{\n{body}\n}};",
                            name = ts_string_literal(&contract.name),
                            body = instruction_entries.join("\n"),
                        ));
                    }
                }
                if program_entries.is_empty() {
                    "{}".to_string()
                } else {
                    format!("{{\n{}\n}}", program_entries.join("\n"))
                }
            } else {
                "{}".to_string()
            };

            let enum_entries: Vec<String> = gql_enums
                .iter()
                .map(|gql_enum| {
                    let enum_values: Vec<String> = gql_enum
                        .params
                        .iter()
                        .map(|value| format!("\"{}\"", value.original))
                        .collect();
                    format!(
                        "\"{}\": {};",
                        gql_enum.name.original,
                        enum_values.join(" | ")
                    )
                })
                .collect();
            enums_body = if enum_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", enum_entries.join("\n"))
            };

            let entity_entries: Vec<String> = entities
                .iter()
                .map(|entity| {
                    let field_entries: Vec<String> = entity
                        .params
                        .iter()
                        .filter(|param| !param.is_derived_field)
                        .map(|param| {
                            // Foreign keys take the referenced entity's id type
                            // (already resolved into field_type), exposed under
                            // the `_id` column name.
                            let ts_type = param.field_type.to_ts_type_string();
                            let field_name = if param.is_entity_field {
                                format!("{}_id", param.field_name.original)
                            } else {
                                param.field_name.original.clone()
                            };
                            format!("    readonly \"{}\": {};", field_name, ts_type)
                        })
                        .collect();
                    format!(
                        "\"{}\": {{\n{}\n}};",
                        entity.name.capitalized,
                        field_entries.join("\n")
                    )
                })
                .collect();
            entities_body = if entity_entries.is_empty() {
                "{}".to_string()
            } else {
                format!("{{\n{}\n}}", entity_entries.join("\n"))
            };
        }

        // Per-entity aliases for ergonomic imports
        // (`import type { User } from "envio"`). An entity named like an
        // envio export (`Hex`, `Address`, …) or a global the block refers to
        // (`Date`, `Uint8Array`, …) gets none and is reached through
        // `Entity<"Hex">` only. Enums skip aliasing altogether and go through
        // `Enum<"Name">`.
        let entity_aliases: Vec<String> = entities
            .iter()
            .map(|e| e.name.capitalized.clone())
            .filter(|name| {
                !ENVIO_TYPE_EXPORTS.contains(&name.as_str())
                    && !GENERATED_GLOBAL_TYPE_REFERENCES.contains(&name.as_str())
            })
            .collect();

        Ok(ProjectTemplate {
            envio_types_dts: Self::wrap_envio_module_augmentation(
                fuel_types_namespace.as_deref(),
                &entity_aliases,
                cfg.get_ecosystem(),
                cfg.human_config.strict_hex_type(),
                ConfigBodies {
                    evm_chains: &evm_chains_body,
                    evm_contracts: &evm_contracts_body,
                    evm_event_filters: &evm_event_filters_body,
                    fuel_chains: &fuel_chains_body,
                    fuel_contracts: &fuel_contracts_body,
                    svm_chains: &svm_chains_body,
                    svm_programs: &svm_programs_body,
                    entities: &entities_body,
                    per_chain_entities: {
                        let names: Vec<String> = entities
                            .iter()
                            .filter(|e| !e.cross_chain)
                            .map(|e| format!("\"{}\"", e.name.capitalized))
                            .collect();
                        if names.is_empty() {
                            "never".to_string()
                        } else {
                            names.join(" | ")
                        }
                    },
                    enums: &enums_body,
                },
            ),
        })
    }

    /// Wrap the project-derived types in a `declare module "envio"` block so
    /// the generic types in `packages/envio/index.d.ts` resolve through the
    /// augmented `Global` interface.
    ///
    /// Inside this block a bare type name resolves against envio's exports,
    /// entity aliases included, before the host file's own declarations. So
    /// everything is inlined into `Global.config` or referenced through an
    /// envio export (`EvmBlock`, `FuelBlock`, `Entity`, `Enum`), and a
    /// file-level type is never referenced from here. The one exception is
    /// the `FuelTypes` namespace, which recursive and generic ABI types need
    /// a name for; entity aliases are types, not namespaces, so they can't
    /// shadow it.
    ///
    /// Per-entity aliases are emitted so handlers can `import type { Foo }
    /// from "envio"`. Enums skip aliasing (schema enum names commonly
    /// collide with TS reserved words or envio exports), so users go through
    /// `Enum<"Name">` instead.
    fn wrap_envio_module_augmentation(
        fuel_types_namespace: Option<&str>,
        entity_aliases: &[String],
        ecosystem: Ecosystem,
        strict_hex_type: bool,
        bodies: ConfigBodies<'_>,
    ) -> String {
        // Only the configured ecosystem populates `Global.config.<eco>`. Generic
        // helpers in envio fall back to error-message strings for unconfigured
        // ecosystems.
        let ecosystem_field = match ecosystem {
            Ecosystem::Evm => format!(
                "evm: {{\nchains: {chains};\ncontracts: {contracts};\neventFilters: \
                 {filters};\n}};",
                chains = bodies.evm_chains,
                contracts = bodies.evm_contracts,
                filters = bodies.evm_event_filters,
            ),
            Ecosystem::Fuel => format!(
                "fuel: {{\nchains: {chains};\ncontracts: {contracts};\n}};",
                chains = bodies.fuel_chains,
                contracts = bodies.fuel_contracts,
            ),
            Ecosystem::Svm => format!(
                "svm: {{\nchains: {chains};\nprograms: {programs};\n}};",
                chains = bodies.svm_chains,
                programs = bodies.svm_programs,
            ),
        };
        let config_block = [
            Some(ecosystem_field),
            Some(format!("entities: {};", bodies.entities)),
            Some(format!("perChainEntities: {};", bodies.per_chain_entities)),
            Some(format!("enums: {};", bodies.enums)),
            strict_hex_type.then(|| "strictHexType: true;".to_string()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n");

        let entity_aliases = entity_aliases
            .iter()
            .map(|name| format!("export type {name} = Entity<\"{name}\">;"))
            .collect::<Vec<_>>()
            .join("\n");

        let fuel_types_namespace = fuel_types_namespace
            .map(|namespace| format!("{namespace}\n\n"))
            .unwrap_or_default();

        // The import also makes this file a module; without one,
        // `declare module "envio"` would replace envio's types instead of
        // augmenting them.
        indent_ts_by_brace_depth(&format!(
            "/**\n * This file is generated by HyperIndex codegen from config.yaml and \
             schema.graphql.\n * Do not edit manually.\n * If your project's types look out of \
             date, run `envio codegen`\n * (or your package manager's `codegen` script, e.g. \
             `pnpm codegen`).\n */\n\nimport type {{ Address, BigDecimal, FieldFilter, Hex, JSON, SingleOrMultiple, StrictHex }} \
             from \"envio\";\n\n{fuel_types_namespace}\
             declare module \"envio\" {{\ninterface Global {{\nconfig: \
             {{\n{config_block}\n}};\n}}\n\n{entity_aliases}\n}}\n",
        ))
    }
}

struct ConfigBodies<'a> {
    evm_chains: &'a str,
    evm_contracts: &'a str,
    evm_event_filters: &'a str,
    fuel_chains: &'a str,
    fuel_contracts: &'a str,
    svm_chains: &'a str,
    svm_programs: &'a str,
    entities: &'a str,
    // Union of the names whose rows belong to a single chain, or `never`.
    per_chain_entities: String,
    enums: &'a str,
}

/// Render an upstream `FieldType` as a TypeScript type. `defined_types` is
/// the program-level nominal-type registry, used when the field is
/// `Defined("Name")`. `seen` tracks the recursion stack to break cycles.
///
/// Locked conventions:
/// - sub-64-bit integers / floats → `number`
/// - 64-/128-bit integers → `bigint`
/// - pubkey → `string` (base58)
/// - Borsh `bytes`, `vec<u8>`, `[u8; N]` → `Uint8Array`
/// - `vec<T>` → `readonly T[]`; `[T; N]` → a readonly N-tuple
/// - enum variant without fields → its name as a string literal; with fields
///   → `{ Name: { ...fields } }`
fn field_type_to_ts_type(
    ty: &hypersync_client_solana::decode::FieldType,
    defined_types: &std::collections::BTreeMap<String, hypersync_client_solana::decode::FieldType>,
    seen: &mut Vec<String>,
) -> String {
    use hypersync_client_solana::decode::FieldType as F;
    match ty {
        F::Bool => "boolean".to_string(),
        F::U8 | F::U16 | F::U32 | F::I8 | F::I16 | F::I32 | F::F32 | F::F64 => "number".to_string(),
        F::U64 | F::U128 | F::I64 | F::I128 => "bigint".to_string(),
        F::String | F::Pubkey => "string".to_string(),
        F::Bytes => "Uint8Array".to_string(),
        F::Option(inner) => format!(
            "({}) | null",
            field_type_to_ts_type(inner, defined_types, seen)
        ),
        F::Vec(inner) | F::Array { ty: inner, .. } if matches!(**inner, F::U8) => {
            "Uint8Array".to_string()
        }
        F::Vec(inner) => format!(
            "readonly ({})[]",
            field_type_to_ts_type(inner, defined_types, seen)
        ),
        F::Array { ty: inner, len } => {
            let element = field_type_to_ts_type(inner, defined_types, seen);
            format!("readonly [{}]", vec![element; *len].join(", "))
        }
        F::Struct(fields) => {
            let body = fields
                .iter()
                .map(|f| ts_svm_field(f, defined_types, seen))
                .collect::<Vec<_>>()
                .join("; ");
            format!("{{ {body} }}")
        }
        F::Enum(variants) => {
            if variants.is_empty() {
                return "never".to_string();
            }
            variants
                .iter()
                .map(|v| match v.fields.as_deref() {
                    // Mirrors the decoder: a variant without fields is its bare name.
                    None | Some([]) => ts_string_literal(&v.name),
                    Some(fields) => {
                        let body = fields
                            .iter()
                            .map(|f| ts_svm_field(f, defined_types, seen))
                            .collect::<Vec<_>>()
                            .join("; ");
                        format!(
                            "{{ readonly {}: {{ {body} }} }}",
                            ts_safe_property_name(&v.name)
                        )
                    }
                })
                .collect::<Vec<_>>()
                .join(" | ")
        }
        F::Defined(name) => {
            if seen.iter().any(|n| n == name) {
                // Cycle: avoid infinite expansion; users can refine via cast.
                "unknown".to_string()
            } else if let Some(resolved) = defined_types.get(name) {
                seen.push(name.clone());
                let rendered = field_type_to_ts_type(resolved, defined_types, seen);
                seen.pop();
                rendered
            } else {
                // Missing nominal type: surface as `unknown` rather than
                // failing codegen, since hand-written ad-hoc schemas may
                // reference types the user resolves at runtime.
                "unknown".to_string()
            }
        }
    }
}

/// One `readonly name: type` member of a generated args object. A fixed-size
/// byte array renders as `Uint8Array`, which drops its length from the type,
/// so the length rides along as a doc comment.
fn ts_svm_field(
    field: &hypersync_client_solana::decode::NamedField,
    defined_types: &std::collections::BTreeMap<String, hypersync_client_solana::decode::FieldType>,
    seen: &mut Vec<String>,
) -> String {
    use hypersync_client_solana::decode::FieldType as F;
    fn fixed_bytes_len(ty: &F) -> Option<usize> {
        match ty {
            F::Array { ty, len } if matches!(**ty, F::U8) => Some(*len),
            F::Option(inner) => fixed_bytes_len(inner),
            F::Bool
            | F::U8
            | F::U16
            | F::U32
            | F::U64
            | F::U128
            | F::I8
            | F::I16
            | F::I32
            | F::I64
            | F::I128
            | F::F32
            | F::F64
            | F::String
            | F::Bytes
            | F::Pubkey
            | F::Vec(_)
            | F::Array { .. }
            | F::Struct(_)
            | F::Enum(_)
            | F::Defined(_) => None,
        }
    }
    let doc =
        fixed_bytes_len(&field.ty).map_or(String::new(), |len| format!("/** {len} bytes */ "));
    format!(
        "{doc}readonly {}: {}",
        ts_safe_property_name(&field.name),
        field_type_to_ts_type(&field.ty, defined_types, seen)
    )
}

/// Quote a TypeScript property name when it isn't a bare identifier.
fn ts_safe_property_name(name: &str) -> String {
    let is_bare_ident = !name.is_empty()
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if is_bare_ident {
        name.to_string()
    } else {
        ts_string_literal(name)
    }
}

/// JSON's string grammar is a subset of TypeScript's, so serde does the
/// escaping. An IDL is a file the program's authors wrote, and its names are
/// held to no identifier rule: a quote would end the literal early, and a
/// control character would break the line it sits on.
fn ts_string_literal(value: &str) -> String {
    serde_json::to_string(value).expect("a string always serializes")
}

/// Re-indents generated TypeScript two spaces per brace level, so pieces
/// built separately nest correctly. A line sits at the lowest depth it
/// reaches, which dedents `};` and leaves `{ id: 1 }` level. Braces inside
/// double-quoted strings don't count, and comment lines aren't scanned at all:
/// their apostrophes and backticks aren't string delimiters.
fn indent_ts_by_brace_depth(code: &str) -> String {
    let mut depth: usize = 0;
    code.split('\n')
        .map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return String::new();
            }
            if line.starts_with('*') {
                return format!("{} {line}", "  ".repeat(depth));
            }
            if line.starts_with("/*") || line.starts_with("//") {
                return format!("{}{line}", "  ".repeat(depth));
            }
            let (mut offset, mut lowest_offset) = (0isize, 0isize);
            let (mut in_string, mut escaped) = (false, false);
            for character in line.chars() {
                match (in_string, escaped, character) {
                    (true, true, _) => escaped = false,
                    (true, false, '\\') => escaped = true,
                    (_, false, '"') => in_string = !in_string,
                    (false, _, '{') => offset += 1,
                    (false, _, '}') => {
                        offset -= 1;
                        lowest_offset = lowest_offset.min(offset);
                    }
                    _ => {}
                }
            }
            let line_depth = depth.saturating_add_signed(lowest_offset);
            depth = depth.saturating_add_signed(offset);
            format!("{}{line}", "  ".repeat(line_depth))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::{config_parsing::indexer_config::IndexerConfig, project_paths::ParsedProjectPaths};
    use pretty_assertions::assert_eq;
    use std::collections::{BTreeSet, HashMap};

    fn get_test_path_string_helper() -> String {
        format!("{}/test", env!("CARGO_MANIFEST_DIR"))
    }

    fn get_project_template_helper(configs_file_name: &str) -> super::ProjectTemplate {
        let project_root = get_test_path_string_helper();
        let config = format!("configs/{}", configs_file_name);
        let project_paths = ParsedProjectPaths::new(&project_root, &config).expect("Parsed paths");

        let config = IndexerConfig::parse_from_project_files(&project_paths)
            .expect("Deserialized yml config should be parseable");

        super::ProjectTemplate::from_config(&config)
            .expect("should be able to get project template")
    }

    fn get_internal_config_json_helper(configs_file_name: &str) -> String {
        let project_root = get_test_path_string_helper();
        let config = format!("configs/{}", configs_file_name);
        let project_paths = ParsedProjectPaths::new(&project_root, &config).expect("Parsed paths");

        let config = IndexerConfig::parse_from_project_files(&project_paths)
            .expect("Deserialized yml config should be parseable");

        config
            .to_public_config_json()
            .expect("should be able to serialize public config JSON")
    }

    #[test]
    #[should_panic]
    fn convert_to_chain_configs_case_5() {
        //Bad chain ID without sync config should panic
        get_project_template_helper("config5.yaml");
    }

    /// Builds the Sablier-style event from issue #538 used by the named-struct
    /// snapshot tests below:
    ///
    ///   event CreateLockupTranchedStream(
    ///     uint256 indexed streamId,
    ///     Lockup.CreateEventCommon commonParams,
    ///     LockupTranched.Tranche[] tranches
    ///   );
    ///
    /// `commonParams` is a named struct containing a nested `timestamps`
    /// struct, and `tranches` is an array of `Tranche` structs. This
    /// exercises every interesting code path for struct rendering.
    ///
    /// The synthetic `mixedTuple` param covers tuples that mix named and
    /// unnamed components: unnamed fields fall back to their positional
    /// index as the JS object key.
    fn sablier_named_struct_event() -> indexer_config::Event {
        use crate::config_parsing::abi_compat::{AbiTupleField, AbiType, EventParam};

        fn named(name: &str, kind: AbiType) -> AbiTupleField {
            AbiTupleField {
                name: Some(name.to_string()),
                kind,
            }
        }
        fn unnamed(kind: AbiType) -> AbiTupleField {
            AbiTupleField { name: None, kind }
        }

        let common_params = AbiType::Tuple(vec![
            named("funder", AbiType::Address),
            named("sender", AbiType::Address),
            named("recipient", AbiType::Address),
            named(
                "amounts",
                AbiType::Tuple(vec![
                    named("deposit", AbiType::Uint(128)),
                    named("brokerFee", AbiType::Uint(128)),
                ]),
            ),
            named("token", AbiType::Address),
            named("cancelable", AbiType::Bool),
            named("transferable", AbiType::Bool),
            named(
                "timestamps",
                AbiType::Tuple(vec![
                    named("start", AbiType::Uint(40)),
                    named("end", AbiType::Uint(40)),
                ]),
            ),
            named("shape", AbiType::String),
            named("broker", AbiType::Address),
        ]);

        let tranche = AbiType::Tuple(vec![
            named("amount", AbiType::Uint(128)),
            named("timestamp", AbiType::Uint(40)),
        ]);

        let mixed_tuple = AbiType::Tuple(vec![
            named("label", AbiType::String),
            unnamed(AbiType::Uint(256)),
            named("recipient", AbiType::Address),
            unnamed(AbiType::Bool),
        ]);

        indexer_config::Event {
            name: "CreateLockupTranchedStream".to_string(),
            kind: indexer_config::EventKind::Params(vec![
                EventParam {
                    name: "streamId".to_string(),
                    kind: AbiType::Uint(256),
                    indexed: true,
                },
                EventParam {
                    name: "commonParams".to_string(),
                    kind: common_params,
                    indexed: false,
                },
                EventParam {
                    name: "tranches".to_string(),
                    kind: AbiType::Array(Box::new(tranche)),
                    indexed: false,
                },
                EventParam {
                    name: "mixedTuple".to_string(),
                    kind: mixed_tuple,
                    indexed: false,
                },
            ]),
            sighash: Some(
                "0x0000000000000000000000000000000000000000000000000000000000000000".to_string(),
            ),
            event_signature: String::new(),
            field_selection: None,
        }
    }

    #[test]
    fn event_template_named_struct_typescript_snapshot() {
        // Snapshots the TypeScript event type emitted into envio.d.ts. Unlike
        // ReScript, TypeScript inlines record types directly so each named
        // struct shows up as `{ readonly funder: Address; ... }`.
        let event = sablier_named_struct_event();
        let ts = ProjectTemplate::generate_contract_event_ts_type(
            "SablierLockup",
            &event,
            "ChainId",
            "Block",
            "Transaction",
        );
        insta::assert_snapshot!(ts);
    }

    #[test]
    fn internal_config_json_code_generated_for_evm() {
        let json = get_internal_config_json_helper("config1.yaml");
        insta::assert_snapshot!(json);
    }

    #[test]
    fn internal_config_json_code_generated_for_fuel() {
        // Note: Fuel defaults to rollback_on_reorg: false in indexer_config.rs,
        // which differs from the runtime default of true, so it's included
        let json = get_internal_config_json_helper("fuel-config.yaml");
        insta::assert_snapshot!(json);
    }

    #[test]
    fn internal_config_json_code_with_all_options() {
        let json = get_internal_config_json_helper("config-with-all-options.yaml");
        insta::assert_snapshot!(json);
    }

    // When the backends marked `default` coincide with the enabled ones,
    // the entity storage field must stay omitted (the runtime falls back to
    // the global storage): an added key would trip the persisted-config
    // diff for projects predating per-backend `default`.
    #[test]
    fn internal_config_json_omits_entity_storage_matching_enabled_backends() {
        let json = get_internal_config_json_helper("config-multi-storage-defaults.yaml");
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        let entity_storages: Vec<(&str, Option<serde_json::Value>)> = parsed["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| (e["name"].as_str().unwrap(), e.get("storage").cloned()))
            .collect();
        assert_eq!(
            entity_storages,
            vec![
                (
                    "EmptyEntity",
                    Some(serde_json::json!({"postgres": true, "clickhouse": true}))
                ),
                (
                    "RelatedEntity",
                    Some(serde_json::json!({"postgres": true, "clickhouse": true}))
                ),
                ("UnannotatedEntity", None),
            ]
        );
    }

    // The `@storage(clickhouse: {...})` table options object is mirrored
    // into the entity storage JSON, while the boolean form keeps its shape.
    #[test]
    fn internal_config_json_mirrors_clickhouse_table_options() {
        let json = get_internal_config_json_helper("config-clickhouse-options.yaml");
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        let entity_storages: Vec<(&str, Option<serde_json::Value>)> = parsed["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| (e["name"].as_str().unwrap(), e.get("storage").cloned()))
            .collect();
        assert_eq!(
            entity_storages,
            vec![
                (
                    "Account",
                    Some(serde_json::json!({"postgres": true, "clickhouse": true}))
                ),
                (
                    "Transfer",
                    Some(serde_json::json!({
                        "clickhouse": {
                            "partitionBy": "toYYYYMM(timestamp)",
                            "orderBy": ["timestamp"],
                            "ttl": "timestamp + INTERVAL 2 YEAR",
                            "skippingIndexes": [
                                {
                                    "name": "idx_from",
                                    "expr": "fromAddress",
                                    "type": "bloom_filter(0.01)",
                                    "granularity": 4
                                },
                                {"name": "idx_amount", "expr": "amount", "type": "minmax"}
                            ]
                        }
                    }))
                ),
            ]
        );
    }

    // `@internal` is stamped into the entity JSON only when set: an added
    // `"internal": false` key would trip the persisted-config diff for every
    // existing project.
    #[test]
    fn internal_config_json_marks_internal_entities() {
        let json = get_internal_config_json_helper("config-internal.yaml");
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        let entity_internal: Vec<(&str, Option<serde_json::Value>)> = parsed["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| (e["name"].as_str().unwrap(), e.get("internal").cloned()))
            .collect();
        assert_eq!(
            entity_internal,
            vec![
                ("PublicUser", None),
                ("Secret", Some(serde_json::json!(true))),
            ]
        );
    }

    #[test]
    fn envio_types_dts_generated_for_evm() {
        let project_template = get_project_template_helper("config1.yaml");
        insta::assert_snapshot!(project_template.envio_types_dts);
    }

    #[test]
    fn envio_types_dts_generated_for_fuel() {
        let project_template = get_project_template_helper("fuel-config.yaml");
        insta::assert_snapshot!(project_template.envio_types_dts);
    }

    #[test]
    fn envio_types_dts_lists_contracts_in_the_same_order_every_run() {
        // Contracts are kept in a HashMap, and every parse seeds it anew.
        let runs: Vec<String> = (0..20)
            .map(|_| get_project_template_helper("config2.yaml").envio_types_dts)
            .collect();
        assert_eq!(runs, vec![runs[0].clone(); 20]);
    }

    #[test]
    fn internal_config_json_code_with_no_contracts() {
        // config4.yaml has empty contracts array - tests that comma is properly
        // placed before addressFormat when contracts section is omitted
        let json = get_internal_config_json_helper("config4.yaml");
        insta::assert_snapshot!(json);
    }

    #[test]
    fn internal_config_json_code_with_multiple_contracts() {
        // config2.yaml has two contracts - tests comma separation between contracts
        let json = get_internal_config_json_helper("config2.yaml");
        insta::assert_snapshot!(json);
    }

    #[test]
    fn internal_config_json_code_with_lowercase_contract_name() {
        let json = get_internal_config_json_helper("lowercase-contract-name.yaml");
        insta::assert_snapshot!(json);
    }

    /// Extract `(field name, is_optional)` pairs from a `{ ... }` type body,
    /// stripping `prefix` (e.g. `readonly ` for TS) off each field line.
    fn parse_type_fields(src: &str, opener: &str, prefix: &str) -> Vec<(String, bool)> {
        let start = src.find(opener).expect("type opener not found");
        let body = &src[start + opener.len()..];
        let end = body.find('}').expect("type closer not found");
        body[..end]
            .lines()
            .filter_map(|line| {
                let rest = line.trim().strip_prefix(prefix)?;
                let name_part = rest[..rest.find(':')?].trim();
                let name = name_part.trim_end_matches('?');
                if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    return None;
                }
                Some((name.to_string(), name_part.ends_with('?')))
            })
            .collect()
    }

    #[test]
    fn svm_public_transaction_fields_match_materializer() {
        // Handler `fields.transaction` is typed from `SvmAllTransactionFields`;
        // `accountActivities` is implied by `fields.accountActivity`. Pin the
        // pair to `SvmTxField` so a store column can't ship without a public name.
        use std::collections::BTreeSet;
        use strum::VariantArray;
        let dts =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../envio/index.d.ts"))
                .expect("read index.d.ts");
        let mut names: BTreeSet<String> =
            parse_type_fields(&dts, "export type SvmAllTransactionFields = {", "readonly ")
                .into_iter()
                .map(|(name, _)| name)
                .collect();
        names.insert("accountActivities".to_string());
        let materializer: BTreeSet<String> = crate::chain_buffer::tables::svm::SvmTxField::VARIANTS
            .iter()
            .map(|f| f.name().to_string())
            .collect();
        assert_eq!(names, materializer);
    }

    #[test]
    fn svm_public_block_fields_match_runtime() {
        let dts =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../envio/index.d.ts"))
                .expect("read index.d.ts");
        let dts_fields: Vec<String> =
            parse_type_fields(&dts, "export type SvmAllBlockFields = {", "readonly ")
                .into_iter()
                .map(|(name, _)| name)
                .collect();
        let res = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../envio/src/Envio.res"
        ))
        .expect("read Envio.res");
        let res_fields: Vec<String> = parse_type_fields(&res, "type svmBlock = {", "")
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(dts_fields, res_fields);
    }

    #[test]
    fn internal_config_json_code_generated_for_svm() {
        let json = get_internal_config_json_helper("svm-metaplex-config.yaml");
        insta::assert_snapshot!(json);
    }

    #[test]
    fn envio_types_dts_generated_for_svm() {
        let project_template = get_project_template_helper("svm-metaplex-config.yaml");
        insta::assert_snapshot!(project_template.envio_types_dts);
        // Handler `fields` live in index.d.ts. A generated FieldNotSelected /
        // transaction / block record is leftover YAML field_selection.
        assert!(
            !project_template
                .envio_types_dts
                .contains("FieldNotSelected"),
            "SVM codegen must not emit FieldNotSelected"
        );
        assert!(
            !project_template
                .envio_types_dts
                .contains("readonly transaction:"),
            "SVM program table must not emit transaction"
        );
        assert!(
            !project_template.envio_types_dts.contains("readonly block:"),
            "SVM program table must not emit block"
        );
    }

    #[test]
    fn svm_arg_types_render_bytes_vecs_and_fixed_arrays() {
        use hypersync_client_solana::decode::{FieldType as F, NamedField};
        let defined = std::collections::BTreeMap::new();
        let array = |ty: F, len: usize| F::Array {
            ty: Box::new(ty),
            len,
        };
        let rendered = [
            F::Bytes,
            F::Option(Box::new(F::Bytes)),
            F::Vec(Box::new(F::Bytes)),
            F::Vec(Box::new(F::U8)),
            F::Vec(Box::new(F::U64)),
            array(F::U8, 4),
            array(F::U8, 32),
            array(F::U16, 2),
            array(F::Pubkey, 3),
        ]
        .map(|ty| field_type_to_ts_type(&ty, &defined, &mut Vec::new()));
        assert_eq!(
            rendered,
            [
                "Uint8Array",
                "(Uint8Array) | null",
                "readonly (Uint8Array)[]",
                "Uint8Array",
                "readonly (bigint)[]",
                "Uint8Array",
                "Uint8Array",
                "readonly [number, number]",
                "readonly [string, string, string]",
            ]
        );
        // The Uint8Array type drops the array's length, so a fixed-size byte
        // field carries it as a doc comment; nothing else gets one.
        let fields = [
            ("hash", array(F::U8, 32)),
            ("seed", F::Option(Box::new(array(F::U8, 8)))),
            ("payload", F::Bytes),
            ("amount", F::U64),
        ]
        .map(|(name, ty)| {
            let field = NamedField {
                name: name.to_string(),
                ty,
            };
            ts_svm_field(&field, &defined, &mut Vec::new())
        });
        assert_eq!(
            fields,
            [
                "/** 32 bytes */ readonly hash: Uint8Array",
                "/** 8 bytes */ readonly seed: (Uint8Array) | null",
                "readonly payload: Uint8Array",
                "readonly amount: bigint",
            ]
        );
    }

    #[test]
    fn svm_enum_variants_render_as_literals_or_tagged_objects() {
        use hypersync_client_solana::decode::{EnumVariant, FieldType, NamedField};
        let ty = FieldType::Enum(vec![
            EnumVariant {
                name: "Bid".into(),
                fields: None,
            },
            EnumVariant {
                name: "say \"hi\"".into(),
                fields: Some(vec![]),
            },
            EnumVariant {
                name: "Limit".into(),
                fields: Some(vec![NamedField {
                    name: "price".into(),
                    ty: FieldType::U64,
                }]),
            },
        ]);
        assert_eq!(
            field_type_to_ts_type(&ty, &Default::default(), &mut vec![]),
            r#""Bid" | "say \"hi\"" | { readonly Limit: { readonly price: bigint } }"#
        );
    }

    /// End-to-end: `generate_templates` writes the three expected artifacts
    /// (`.envio/types.d.ts`, `.envio/.gitignore`, `envio-env.d.ts`) into the
    /// project root, and nothing under `src/`. Also verifies that `.envio/.gitignore` is
    /// write-once: a user-modified version is preserved across subsequent codegen runs.
    #[test]
    fn generate_templates_writes_expected_files() {
        use tempfile::TempDir;

        let project_template = get_project_template_helper("config1.yaml");

        // Drive `generate_templates` against a fresh tempdir so we can poke
        // at the on-disk output without polluting the test fixtures.
        let tmp = TempDir::with_prefix("envio-codegen-test").expect("create tempdir");
        let project_root = tmp.path().to_path_buf();
        let project_paths = ParsedProjectPaths {
            project_root: project_root.clone(),
            config: project_root.join("config.yaml"),
            envio_dir: project_root.join(".envio"),
        };

        project_template
            .generate_templates(&project_paths)
            .expect("first codegen run");

        let types_dts = project_root.join(".envio/types.d.ts");
        let gitignore = project_root.join(".envio/.gitignore");
        let envio_env = project_root.join("envio-env.d.ts");

        assert!(types_dts.exists(), ".envio/types.d.ts must exist");
        assert!(gitignore.exists(), ".envio/.gitignore must exist");
        assert!(envio_env.exists(), "envio-env.d.ts must exist");
        assert!(
            !project_root.join("src").exists(),
            "codegen must not write into the user's src directory",
        );

        let types_dts_contents = std::fs::read_to_string(&types_dts).expect("read types.d.ts");
        assert!(
            types_dts_contents.contains("declare module \"envio\""),
            "types.d.ts should augment the envio module",
        );

        let envio_env_contents = std::fs::read_to_string(&envio_env).expect("read envio-env.d.ts");
        assert!(
            envio_env_contents.contains("/// <reference path=\"./.envio/types.d.ts\" />"),
            "envio-env.d.ts should reference .envio/types.d.ts via triple-slash directive",
        );

        let gitignore_contents = std::fs::read_to_string(&gitignore).expect("read .gitignore");
        assert!(
            gitignore_contents.contains("types.d.ts"),
            ".envio/.gitignore should ignore types.d.ts",
        );

        // Write-once: a user edits the .gitignore, so codegen must not stomp it.
        let user_edited = "types.d.ts\nmy-extra-rule\n";
        std::fs::write(&gitignore, user_edited).expect("user edits .gitignore");

        project_template
            .generate_templates(&project_paths)
            .expect("second codegen run");

        assert_eq!(
            std::fs::read_to_string(&gitignore).expect("read .gitignore after second run"),
            user_edited,
            "user edits to .envio/.gitignore must be preserved across codegen runs",
        );
    }

    /// Reads the top-level exports of `packages/envio/index.d.ts` in the two
    /// forms the file uses: `export [declare] [abstract] <kind> Name` and
    /// `export { default as Name } from "…"`. Indented `export`s belong to
    /// namespaces.
    #[test]
    fn envio_type_exports_match_index_d_ts() {
        const DECLARATION_KEYWORDS: &[&str] = &[
            "declare",
            "abstract",
            "type",
            "interface",
            "const",
            "function",
            "class",
            "namespace",
            "enum",
        ];
        let is_ident_char = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';

        let exports: BTreeSet<&str> = include_str!("../../../envio/index.d.ts")
            .lines()
            .filter_map(|line| line.strip_prefix("export "))
            .flat_map(|rest| -> Vec<&str> {
                match rest.strip_prefix('{') {
                    Some(braced) => braced
                        .split('}')
                        .next()
                        .unwrap_or_default()
                        .split(',')
                        .filter_map(|item| item.split_whitespace().last())
                        .collect(),
                    None => rest
                        .split_whitespace()
                        .find(|token| !DECLARATION_KEYWORDS.contains(token))
                        .and_then(|token| token.split(|c| !is_ident_char(c)).next())
                        .into_iter()
                        .collect(),
                }
            })
            .filter(|name| name.starts_with(|c: char| c.is_ascii_uppercase()))
            .collect();

        assert_eq!(
            exports,
            ENVIO_TYPE_EXPORTS.iter().copied().collect::<BTreeSet<_>>()
        );
    }

    #[test]
    fn indent_ts_by_brace_depth_nests_every_line() {
        let code = "declare module \"envio\" {\n      config: {\n  /** The event's \
                    block. */\n  \"Contract{1}\": { id: 1 };\n          programs: {\n\n    \
                    \"a\": never;\n  };\n};\n }\n";

        assert_eq!(
            super::indent_ts_by_brace_depth(code),
            "declare module \"envio\" {\n  config: {\n    /** The event's block. */\n    \
             \"Contract{1}\": { id: 1 };\n    programs: {\n\n      \"a\": never;\n    };\n  \
             };\n}\n",
        );
    }

    /// Regression: only entities get per-name aliases; enum schema names
    /// often clash with TS reserved words or envio exports, so they're
    /// only available via `Enum<"Name">`.
    #[test]
    fn entities_get_aliases_enums_do_not() {
        let entity_aliases = vec!["User".to_string()];

        let out = super::ProjectTemplate::wrap_envio_module_augmentation(
            None,
            &entity_aliases,
            super::Ecosystem::Evm,
            false,
            super::ConfigBodies {
                evm_chains: "{}",
                evm_contracts: "{}",
                evm_event_filters: "{}",
                fuel_chains: "{}",
                fuel_contracts: "{}",
                svm_chains: "{}",
                svm_programs: "{}",
                entities: "{ \"User\": { readonly id: string } }",
                per_chain_entities: "never".to_string(),
                enums: "{ \"accountType\": \"ADMIN\" | \"USER\" }",
            },
        );

        assert_eq!(
            (
                out.contains("export type User = Entity<\"User\">;"),
                out.contains("export type AccountType"),
            ),
            (true, false),
            "Got:\n{out}",
        );
    }

    #[test]
    fn global_config_declares_strict_hex_type_only_when_opted_in() {
        let strict_hex_type_lines = |yaml: &str| -> Vec<String> {
            let config =
                IndexerConfig::parse_yaml(yaml, None, &HashMap::new(), &HashMap::new()).unwrap();
            super::ProjectTemplate::from_config(&config)
                .unwrap()
                .envio_types_dts
                .lines()
                .filter(|line| line.contains("strictHexType"))
                .map(|line| line.trim().to_string())
                .collect()
        };
        let evm = |extra: &str| format!("name: t\n{extra}chains:\n  - id: 1\n    start_block: 0\n");
        let fuel = |extra: &str| {
            format!("name: t\necosystem: fuel\n{extra}chains:\n  - id: 0\n    start_block: 0\n")
        };
        assert_eq!(
            [
                strict_hex_type_lines(&evm("")),
                strict_hex_type_lines(&evm("strict_hex_type: false\n")),
                strict_hex_type_lines(&evm("strict_hex_type: true\n")),
                strict_hex_type_lines(&fuel("")),
                strict_hex_type_lines(&fuel("strict_hex_type: true\n")),
            ],
            [
                vec![],
                vec![],
                vec!["strictHexType: true;".to_string()],
                vec![],
                vec!["strictHexType: true;".to_string()],
            ],
        );
    }

    /// Renders the `EvmAllBlockFields` / `EvmAllTransactionFields` records that
    /// `packages/envio/index.d.ts` declares by hand, from the config-parsing
    /// enums. Hand-written there so the inline `fields` option types work in a
    /// project that never ran codegen; rendered here so they can't drift.
    fn evm_all_fields_dts() -> String {
        let all = indexer_config::FieldSelection::all_evm();
        let selection = super::FieldSelection::new(FieldSelectionOptions {
            block_fields: all.block_fields,
            transaction_fields: all.transaction_fields,
        });
        let render = |name: &str, fields: &[SelectedFieldTemplate]| {
            let lines: Vec<String> = fields
                .iter()
                .map(|f| {
                    format!(
                        "  readonly {}: {};",
                        f.name.camel,
                        ProjectTemplate::to_envio_dts_type(&f.ts_type)
                    )
                })
                .collect();
            format!("export type {name} = {{\n{}\n}};", lines.join("\n"))
        };
        format!(
            "{}\n\n{}",
            render("EvmAllBlockFields", &selection.block_fields),
            render("EvmAllTransactionFields", &selection.transaction_fields),
        )
    }

    fn read_index_dts() -> String {
        let index_dts_path = format!("{}/../envio/index.d.ts", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&index_dts_path)
            .unwrap_or_else(|e| panic!("Failed to read {index_dts_path}: {e}"))
    }

    #[test]
    fn evm_all_fields_dts_matches_hand_written_index_dts() {
        let rendered = evm_all_fields_dts();

        assert!(
            read_index_dts().contains(&rendered),
            "packages/envio/index.d.ts is out of sync with the EVM field enums. Replace its \
             EvmAllBlockFields/EvmAllTransactionFields declarations with:\n\n{rendered}",
        );
    }

    #[test]
    fn fuel_fields_dts_matches_hand_written_index_dts() {
        let fuel = indexer_config::FieldSelection::fuel();
        let render = |fields: Vec<SelectedField>| {
            let fields = fields
                .into_iter()
                .map(|field| format!("{}: {}", field.name, field.data_type.to_ts_type_string()))
                .collect::<Vec<_>>()
                .join("; ");
            format!("{{ {fields} }}")
        };
        let rendered = format!(
            "export type FuelBlock<Fields extends FuelFieldsSelection> = {};\n\n/** The \
             transaction that triggered a Fuel event. */\nexport type FuelTransaction<Fields \
             extends FuelFieldsSelection> = {};",
            render(fuel.block_fields),
            render(fuel.transaction_fields),
        );

        assert!(
            read_index_dts().contains(&rendered),
            "packages/envio/index.d.ts is out of sync with the Fuel field selection. Replace its \
             FuelBlock/FuelTransaction declarations with:\n\n{rendered}",
        );
    }
}

///Helpers for enumerating event params with their original positional index.
///Tuple params (including `tuple[]` / `tuple[N]`) are kept intact as single
///entity fields typed as JSON: the handler converts the whole value (see
///`json_value`) and the entity column stores the nested object as JSON. This
///keeps the contract-import path uniform for every ABI type
///without having to invent column names for nested struct fields.
mod nested_params {
    use super::*;
    #[cfg(test)]
    use crate::config_parsing::abi_compat::AbiType;
    use crate::config_parsing::abi_compat::EventParam;

    ///Positional wrapper around an `EventParam`. Retained as a module boundary
    ///so the rest of the template code can depend on a stable shape even if
    ///the enumeration logic grows in the future.
    #[derive(Debug, Clone, PartialEq)]
    pub(super) struct FlattenedEventParam {
        pub event_param_pos: usize,
        pub event_param: EventParam,
    }

    impl FlattenedEventParam {
        ///Gets a named parameter or constructs a name using the parameter's index
        ///if the param is nameless
        fn get_param_name(&self) -> String {
            match &self.event_param.name {
                name if name.is_empty() => format!("_{}", self.event_param_pos),
                name => name.clone(),
            }
        }

        ///Key to use for the generated entity column. Same as the event param
        ///name in almost all cases; `id` is renamed to `event_id` because `id`
        ///is reserved for the entity primary key.
        pub(super) fn get_entity_key(&self) -> CapitalizedOptions {
            let mut entity_key = self.get_param_name();
            if entity_key == "id" {
                entity_key = "event_id".to_string();
            }
            entity_key.to_capitalized_options()
        }

        ///Key used to access the param on the runtime event object. Always the
        ///param name; only differs from `get_entity_key` when the entity key
        ///was renamed.
        pub(super) fn get_event_param_key(&self) -> CapitalizedOptions {
            self.get_param_name().to_capitalized_options()
        }

        ///Used for constructing in tests
        #[cfg(test)]
        pub(super) fn new(
            name: &str,
            kind: AbiType,
            indexed: bool,
            event_param_pos: usize,
        ) -> Self {
            FlattenedEventParam {
                event_param_pos,
                event_param: EventParam {
                    name: name.to_string(),
                    kind,
                    indexed,
                },
            }
        }
    }

    pub(super) fn flatten_event_inputs(event_inputs: Vec<EventParam>) -> Vec<FlattenedEventParam> {
        event_inputs
            .into_iter()
            .enumerate()
            .map(|(i, event_input)| FlattenedEventParam {
                event_param_pos: i,
                event_param: event_input,
            })
            .collect()
    }
}

///Renders a decoded tuple param as the value of its Json entity field. JSON
///has no bigint, so each one is written as its decimal string; the rest of
///the value passes through.
mod json_value {
    use crate::type_schema::{RecordField, TypeIdent};
    use itertools::Itertools;

    fn holds_bigint(type_ident: &TypeIdent) -> bool {
        match type_ident {
            TypeIdent::BigInt => true,
            TypeIdent::Array(inner) => holds_bigint(inner),
            TypeIdent::Record(fields) => fields.iter().any(|f| holds_bigint(&f.type_ident)),
            TypeIdent::Unit
            | TypeIdent::ID
            | TypeIdent::Int
            | TypeIdent::Float
            | TypeIdent::BigDecimal
            | TypeIdent::Address
            | TypeIdent::String
            | TypeIdent::StrictHex
            | TypeIdent::Hex
            | TypeIdent::Bytes
            | TypeIdent::Json
            | TypeIdent::Bool
            | TypeIdent::Unknown
            | TypeIdent::Timestamp
            | TypeIdent::SchemaEnum(_)
            | TypeIdent::Option(_)
            | TypeIdent::Tuple(_)
            | TypeIdent::GenericParam(_)
            | TypeIdent::TypeApplication { .. } => false,
        }
    }

    ///An unnamed component is keyed by its position.
    fn is_position(key: &str) -> bool {
        key.chars().all(|c| c.is_ascii_digit())
    }

    fn item_name(depth: usize) -> String {
        match depth {
            0 => "item".to_string(),
            depth => format!("item{depth}"),
        }
    }

    fn typescript_record<'a>(
        fields: &'a [RecordField],
        indent: &str,
        field_value: impl Fn(&'a RecordField, &str, &str) -> String,
    ) -> String {
        let inner_indent = format!("{indent}  ");
        let entries = fields
            .iter()
            .map(|field| {
                format!(
                    "{inner_indent}{}: {},\n",
                    field.name,
                    field_value(field, &field.name, &inner_indent)
                )
            })
            .join("");
        format!("{{\n{entries}{indent}}}")
    }

    ///`value` is an expression of `type_ident`; `indent` is that of the line it
    ///starts on.
    pub(super) fn typescript(type_ident: &TypeIdent, value: &str, indent: &str) -> String {
        typescript_at(type_ident, value, indent, 0)
    }

    fn typescript_at(type_ident: &TypeIdent, value: &str, indent: &str, depth: usize) -> String {
        if !holds_bigint(type_ident) {
            return value.to_string();
        }
        match type_ident {
            TypeIdent::BigInt => format!("{value}.toString()"),
            TypeIdent::Array(inner) => {
                let item = item_name(depth);
                let converted = typescript_at(inner, &item, indent, depth + 1);
                // An arrow function returning an object literal needs parens
                if converted.starts_with('{') {
                    format!("{value}.map(({item}) => ({converted}))")
                } else {
                    format!("{value}.map(({item}) => {converted})")
                }
            }
            TypeIdent::Record(fields) => {
                typescript_record(fields, indent, |field, key, inner_indent| {
                    let access = if is_position(key) {
                        format!("{value}[{key}]")
                    } else {
                        format!("{value}.{key}")
                    };
                    typescript_at(&field.type_ident, &access, inner_indent, depth)
                })
            }
            other @ (TypeIdent::Unit
            | TypeIdent::ID
            | TypeIdent::Int
            | TypeIdent::Float
            | TypeIdent::BigDecimal
            | TypeIdent::Address
            | TypeIdent::String
            | TypeIdent::StrictHex
            | TypeIdent::Hex
            | TypeIdent::Bytes
            | TypeIdent::Json
            | TypeIdent::Bool
            | TypeIdent::Unknown
            | TypeIdent::Timestamp
            | TypeIdent::SchemaEnum(_)
            | TypeIdent::Option(_)
            | TypeIdent::Tuple(_)
            | TypeIdent::GenericParam(_)
            | TypeIdent::TypeApplication { .. }) => {
                unreachable!("a contract import param can't hold a bigint in {other:?}")
            }
        }
    }
}

use super::env_template;
use crate::config_parsing::abi_compat::AbiType;
use crate::{
    config_parsing::{
        entity_parsing::{Field, FieldType},
        event_parsing::abi_to_type_ident,
        indexer_config::{self, Ecosystem, EventKind, IndexerConfig},
    },
    template_dirs::TemplateDirs,
    type_schema::TypeIdent,
    utils::text::{Capitalize, CapitalizedOptions},
};
use anyhow::{Context, Result};
use itertools::Itertools;
use nested_params::{FlattenedEventParam, flatten_event_inputs};
use std::{path::Path, vec};

///The struct that houses all the details of each contract necessary for
///populating the contract import templates
pub(crate) struct AutoSchemaHandlerTemplate {
    imported_contracts: Vec<Contract>,
    envio_api_token: Option<String>,
    first_chain_id: u64,
}

pub(crate) struct Contract {
    name: CapitalizedOptions,
    imported_events: Vec<Event>,
}

impl Contract {
    fn from_config_contract(contract: &indexer_config::Contract, is_fuel: bool) -> Result<Self> {
        let mut imported_events = Vec::new();

        for event in &contract.events {
            // None is an event skipped for its unsupported types, already warned about.
            if let Some(event) = Event::from_config_event(event, contract, is_fuel) {
                imported_events.push(event);
            }
        }

        if imported_events.is_empty() {
            return Err(anyhow::anyhow!(
                "No events could be imported for contract '{}'. All events have unsupported \
                 parameter types.",
                contract.name
            ));
        }

        Ok(Contract {
            name: contract.name.to_capitalized_options(),
            imported_events,
        })
    }

    /// Generates TypeScript handler file content for this contract
    pub(crate) fn generate_typescript_handler_content(&self, _is_fuel: bool) -> String {
        let mut content = String::new();

        // Header comment
        content.push_str("/*\n");
        content.push_str(
            " * Please refer to https://docs.envio.dev for a thorough guide on all Envio indexer \
             features\n",
        );
        content.push_str(" */\n");

        // Import the indexer instance
        content.push_str("import { indexer } from \"envio\";\n");

        // Import type statement for entity types
        if !self.imported_events.is_empty() {
            content.push_str("import type {\n");
            for event in &self.imported_events {
                content.push_str(&format!("  {}_{},\n", self.name.capitalized, event.name));
            }
            content.push_str("} from \"envio\";\n");
        }

        // Handler registrations using indexer.onEvent
        for event in &self.imported_events {
            content.push('\n');
            content.push_str(&format!(
                "indexer.onEvent({{ contract: \"{}\", event: \"{}\" }}, async ({{ event, context \
                 }}) => {{\n",
                self.name.capitalized, event.name
            ));
            content.push_str(&format!(
                "  const entity: {}_{} = {{\n",
                self.name.capitalized, event.name
            ));
            content.push_str(&format!("    id: {},\n", event.entity_id_from_event_code));

            for param in &event.params {
                let value = format!("event.params.{}", param.event_key.original);
                let value = match &param.json_type {
                    Some(json_type) => json_value::typescript(json_type, &value, "    "),
                    None => value,
                };
                content.push_str(&format!(
                    "    {}: {},\n",
                    param.entity_key.uncapitalized, value
                ));
            }

            content.push_str("  };\n\n");
            content.push_str(&format!(
                "  context.{}_{}.set(entity);\n",
                self.name.capitalized, event.name
            ));
            content.push_str("});\n");
        }

        content
    }

    /// Generates TypeScript test file content for this contract
    pub(crate) fn generate_typescript_test_content(&self, is_fuel: bool, chain_id: u64) -> String {
        let first_event = match self.imported_events.first() {
            Some(event) => event,
            None => return String::new(),
        };

        let contract_name = &self.name.capitalized;
        let event_name = &first_event.name;
        let entity_name = format!("{}_{}", contract_name, event_name);
        let entity_id = format!("{}_0_0", chain_id);

        let has_address_param = first_event.params.iter().any(|p| p.holds_address);

        let mut content = String::new();

        // Imports
        content.push_str("import { describe, it } from \"vitest\";\n");
        if is_fuel {
            content.push_str("import { createTestIndexer } from \"envio\";\n");
        } else {
            content.push_str(&format!(
                "import {{ createTestIndexer, type {} }} from \"envio\";\n",
                entity_name
            ));
            if has_address_param {
                content.push_str("import { TestHelpers } from \"envio\";\n");
            }
        }

        // Mock event test: skip for Fuel because Fuel event params can't be
        // extracted from the ABI yet, so the generated mock may be incomplete.
        if !is_fuel {
            content.push_str(&format!(
                "\ndescribe(\"{} contract {} event tests\", () => {{\n",
                contract_name, event_name
            ));
            content.push_str(&format!(
                "  it(\"{}_{} is created correctly\", async (t) => {{\n",
                contract_name, event_name
            ));
            content.push_str("    const indexer = createTestIndexer();\n");

            // Mock event
            content.push_str(&format!(
                "\n    // Creating mock for {} contract {} event\n",
                contract_name, event_name
            ));
            content.push_str("    const event = {\n");
            content.push_str(&format!(
                "      contract: \"{}\" as const,\n",
                contract_name
            ));
            content.push_str(&format!("      event: \"{}\" as const,\n", event_name));
            if !first_event.params.is_empty() {
                content.push_str("      params: {\n");
                for param in &first_event.params {
                    content.push_str(&format!(
                        "        {}: {},\n",
                        param.js_name, param.simulated_value
                    ));
                }
                content.push_str("      },\n");
            }
            content.push_str("    };\n");

            // Process
            content.push_str("\n    await indexer.process({\n");
            content.push_str("      chains: {\n");
            content.push_str(&format!("        {}: {{\n", chain_id));
            content.push_str("          simulate: [event],\n");
            content.push_str("        },\n");
            content.push_str("      },\n");
            content.push_str("    });\n");

            // Get actual entity
            content.push_str("\n    // Getting the actual entity from the test indexer\n");
            content.push_str(&format!(
                "    let actual{}{} = await indexer.{}_{}.getOrThrow(\"{}\");\n",
                contract_name, event_name, contract_name, event_name, entity_id
            ));

            // Expected entity
            content.push_str("\n    // Creating the expected entity\n");
            // No entity type annotation: entities are per-chain, so a row read
            // outside a handler carries the chain it belongs to on top of the
            // entity's own fields.
            content.push_str(&format!(
                "    const expected{}{} = {{\n",
                contract_name, event_name
            ));
            content.push_str(&format!("      id: \"{}\",\n", entity_id));
            for param in &first_event.params {
                let value = format!("event.params.{}", param.event_key.original);
                let value = match &param.json_type {
                    Some(json_type) => json_value::typescript(json_type, &value, "      "),
                    None => value,
                };
                content.push_str(&format!(
                    "      {}: {},\n",
                    param.entity_key.uncapitalized, value
                ));
            }
            content.push_str(&format!("      chainId: {},\n", chain_id));
            content.push_str("    };\n");

            // Assert
            content.push_str(
                "    // Asserting that the entity in the mock database is the same as the \
                 expected entity\n",
            );
            content.push_str(&format!(
                "    t.expect(actual{}{}, \"Actual {}{} should be the same as the expected \
                 {}{}\").toEqual(expected{}{});\n",
                contract_name,
                event_name,
                contract_name,
                event_name,
                contract_name,
                event_name,
                contract_name,
                event_name,
            ));

            content.push_str("  });\n");
            content.push_str("});\n");
        }

        // Auto-exit smoke test: fetches first block with events from HyperSync and exits
        content.push_str("\ndescribe(\"Indexer smoke test\", () => {\n");
        content.push_str(&format!(
            "  it(\"processes the first block with events on chain {}\", async (t) => {{\n",
            chain_id
        ));
        content.push_str("    const indexer = createTestIndexer();\n\n");
        content.push_str(&format!(
            "    const result = await indexer.process({{ chains: {{ {}: {{}} }} }});\n\n",
            chain_id
        ));
        content.push_str(
            "    t.expect(result.changes.length, \"Should have at least one \
             change\").toBeGreaterThan(0);\n",
        );
        content.push_str("    const firstChange = result.changes[0]!;\n");
        content.push_str(&format!(
            "    t.expect(firstChange.chainId).toBe({});\n",
            chain_id
        ));
        content.push_str("    t.expect(firstChange.eventsProcessed).toBeGreaterThan(0);\n");
        content.push_str("  }, 60_000);\n");
        content.push_str("});\n");

        content
    }
}

pub(crate) struct Event {
    name: String,
    entity_id_from_event_code: String,
    params: Vec<Param>,
}

impl Event {
    /// Returns the code to get the entity id from an event
    pub(crate) fn get_entity_id_code(is_fuel: bool) -> String {
        let block_number_field = match is_fuel {
            true => "block.height",
            false => "block.number",
        };
        format!("`${{event.chainId}}_${{event.{block_number_field}}}_${{event.logIndex}}`")
    }

    fn from_config_event(
        event: &indexer_config::Event,
        contract: &indexer_config::Contract,
        is_fuel: bool,
    ) -> Option<Self> {
        let empty_params = vec![];
        let params = match &event.kind {
            EventKind::Params(params) => params,
            EventKind::Fuel(_) => &empty_params,
            // `contract_import` only drives the EVM/Fuel ABI-driven import flow.
            // Solana programs declare instructions explicitly in the YAML; no
            // params shape exists here.
            EventKind::Svm(_) => &empty_params,
        };

        // Try to convert each parameter, collecting results and errors
        let mut converted_params = Vec::new();
        let mut has_unsupported_types = false;

        for flattened_param in flatten_event_inputs(params.clone()) {
            match Param::from_event_param(flattened_param.clone()) {
                Ok(param) => converted_params.push(param),
                Err(e) => {
                    // Log warning about the unsupported parameter type
                    eprintln!(
                        "Warning: Skipping event '{}' in contract '{}': parameter '{}' has \
                         unsupported type - {}",
                        event.name, contract.name, flattened_param.event_param.name, e
                    );
                    has_unsupported_types = true;
                    break; // Skip this entire event
                }
            }
        }

        // If any parameter has unsupported types, skip the entire event
        if has_unsupported_types {
            return None;
        }

        Some(Event {
            name: event.name.clone(),
            entity_id_from_event_code: Event::get_entity_id_code(is_fuel),
            params: converted_params,
        })
    }
}

///Param is used both in the context of an entity and an event for the generating
///schema and handlers.
#[derive(Clone)]
pub(crate) struct Param {
    js_name: String,
    ///Entity column name. Matches the param name, except for `id` which is
    ///renamed to `event_id` to avoid clashing with the entity primary key.
    entity_key: CapitalizedOptions,
    ///Runtime event-object key. Same as the param name.
    event_key: CapitalizedOptions,
    graphql_type: FieldType,
    ///Whether an address appears anywhere in the param, which the generated
    ///test then writes as `TestHelpers.Addresses.defaultAddress`.
    holds_address: bool,
    ///The value the generated test simulates for the param.
    simulated_value: String,
    ///Set when the param is a tuple (struct), `tuple[]`, or `tuple[N]`, which
    ///is stored in a Json entity field and has to be converted to JSON first.
    json_type: Option<TypeIdent>,
}

///A value of `kind` that simulate accepts: zero, empty or the default
///address, at the full length simulate checks for `bytesN` and `T[N]`.
fn simulated_value(kind: &AbiType) -> String {
    match kind {
        AbiType::Bool => "false".to_string(),
        AbiType::Uint(_) | AbiType::Int(_) => "0n".to_string(),
        AbiType::Address => "TestHelpers.Addresses.defaultAddress".to_string(),
        AbiType::String => "\"default string value\"".to_string(),
        AbiType::Bytes => "\"0x\" as const".to_string(),
        AbiType::FixedBytes(len) => format!("\"0x{}\" as const", "00".repeat(*len)),
        AbiType::Function => {
            unreachable!("Function type should be filtered out before reaching here")
        }
        AbiType::Array(_) => "[]".to_string(),
        AbiType::FixedArray(inner, len) => {
            format!("[{}]", vec![simulated_value(inner); *len].join(", "))
        }
        AbiType::Tuple(fields) => {
            let entries = fields
                .iter()
                .enumerate()
                .map(|(position, field)| {
                    let key = field.name.clone().unwrap_or_else(|| position.to_string());
                    format!("{key}: {}", simulated_value(&field.kind))
                })
                .join(", ");
            format!("{{{entries}}}")
        }
    }
}

fn holds_address(kind: &AbiType) -> bool {
    match kind {
        AbiType::Address => true,
        AbiType::Array(inner) | AbiType::FixedArray(inner, _) => holds_address(inner),
        AbiType::Tuple(fields) => fields.iter().any(|field| holds_address(&field.kind)),
        AbiType::Bool
        | AbiType::Uint(_)
        | AbiType::Int(_)
        | AbiType::String
        | AbiType::Bytes
        | AbiType::FixedBytes(_)
        | AbiType::Function => false,
    }
}

impl Param {
    fn from_event_param(flattened_event_param: FlattenedEventParam) -> Result<Self> {
        let event_param = &flattened_event_param.event_param;
        // Every shape below follows what the handler receives.
        let kind = event_param.received_kind();
        let type_ident = abi_to_type_ident(&kind);

        // Detect tuple / array-of-tuple params. These get flattened to a
        // single JSON entity column instead of per-field expansion, so the
        // contract-import path handles every ABI shape uniformly.
        let is_tuple = |kind: &AbiType| matches!(kind, AbiType::Tuple(_));
        let holds_tuples = is_tuple(&kind)
            || matches!(&kind, AbiType::Array(inner) | AbiType::FixedArray(inner, _) if is_tuple(inner));
        let json_type = holds_tuples.then_some(type_ident);

        Ok(Param {
            js_name: event_param.name.clone(),
            entity_key: flattened_event_param.get_entity_key(),
            event_key: flattened_event_param.get_event_param_key(),
            graphql_type: FieldType::from_dyn_sol_type(&kind.to_dyn_sol_type()).context(
                format!(
                    "Converting eth event param '{}' to gql scalar",
                    event_param.name
                ),
            )?,
            holds_address: holds_address(&kind),
            simulated_value: simulated_value(&kind),
            json_type,
        })
    }
}

impl From<Param> for Field {
    fn from(val: Param) -> Self {
        Field {
            name: val.entity_key.original,
            field_type: val.graphql_type,
            description: None,
        }
    }
}

impl AutoSchemaHandlerTemplate {
    pub(crate) fn try_from(config: IndexerConfig, envio_api_token: Option<String>) -> Result<Self> {
        let imported_contracts = config
            .get_contracts()
            .iter()
            .map(|contract| {
                Contract::from_config_contract(contract, config.get_ecosystem() == Ecosystem::Fuel)
            })
            .collect::<Result<_>>()?;
        let first_chain_id = config.chains.values().next().map(|c| c.id).unwrap_or(1);
        Ok(AutoSchemaHandlerTemplate {
            imported_contracts,
            envio_api_token,
            first_chain_id,
        })
    }

    /// Generates individual handler files for each contract in src/handlers/
    pub(crate) fn generate_handler_files(&self, project_root: &Path, is_fuel: bool) -> Result<()> {
        use std::fs;

        // Create src/handlers directory
        let handlers_dir = project_root.join("src").join("handlers");
        fs::create_dir_all(&handlers_dir).context(format!(
            "Failed to create handlers directory at {:?}",
            handlers_dir
        ))?;

        // Generate a handler file for each contract
        for contract in &self.imported_contracts {
            let file_path = handlers_dir.join(format!("{}.ts", contract.name.capitalized));

            fs::write(
                &file_path,
                contract.generate_typescript_handler_content(is_fuel),
            )
            .context(format!("Failed to write handler file at {:?}", file_path))?;
        }

        Ok(())
    }

    /// Generates test files for the first contract in src/
    fn generate_test_files(&self, project_root: &Path, is_fuel: bool) -> Result<()> {
        use std::fs;

        let first_contract = match self.imported_contracts.first() {
            Some(c) => c,
            None => return Ok(()),
        };

        let src_dir = project_root.join("src");
        fs::create_dir_all(&src_dir)
            .context(format!("Failed to create src directory at {:?}", src_dir))?;

        let file_path = src_dir.join("indexer.test.ts");
        fs::write(
            &file_path,
            first_contract.generate_typescript_test_content(is_fuel, self.first_chain_id),
        )
        .context(format!("Failed to write test file at {:?}", file_path))?;

        Ok(())
    }

    pub(crate) fn generate_contract_import_templates(
        &self,
        project_root: &Path,
        is_fuel: bool,
    ) -> Result<()> {
        use std::fs;

        let template_dirs = TemplateDirs::new();

        // Copy shared static content into the project root (not the generated folder)
        template_dirs
            .get_shared_static_dir()?
            .extract(project_root)
            .context("Failed extracting shared static files")?;

        // Generate per-contract handler files in src/handlers/
        self.generate_handler_files(project_root, is_fuel)
            .context("Failed generating handler files")?;

        // Generate test file for the first contract
        self.generate_test_files(project_root, is_fuel)
            .context("Failed generating test files")?;

        fs::write(
            project_root.join("schema.graphql"),
            self.render_schema_graphql(),
        )
        .context("Failed writing schema.graphql")?;
        fs::write(project_root.join(".env"), self.render_env()).context("Failed writing .env")?;

        Ok(())
    }

    fn render_env(&self) -> String {
        env_template::render(self.envio_api_token.as_deref())
    }

    fn render_schema_graphql(&self) -> String {
        let mut out = String::new();
        for contract in &self.imported_contracts {
            for event in &contract.imported_events {
                out.push_str(&format!(
                    "type {}_{} {{\n",
                    contract.name.capitalized, event.name
                ));
                out.push_str("  id: ID!\n");
                for param in &event.params {
                    out.push_str(&format!(
                        "  {}: {}\n",
                        param.entity_key.uncapitalized, param.graphql_type
                    ));
                }
                out.push_str("}\n\n");
            }
        }
        out
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use crate::config_parsing::abi_compat::{AbiTupleField, AbiType, EventParam};
    use pretty_assertions::assert_eq;

    fn unnamed(kind: AbiType) -> AbiTupleField {
        AbiTupleField { name: None, kind }
    }

    fn named(name: &str, kind: AbiType) -> AbiTupleField {
        AbiTupleField {
            name: Some(name.to_string()),
            kind,
        }
    }

    #[test]
    fn flatten_event_preserves_params_one_to_one() {
        // Tuples no longer get broken apart into separate columns; they ride
        // along as a single param (the contract-import entity column is JSON).
        // The only responsibility of `flatten_event_inputs` now is to pair
        // each input with its positional index.
        let event_inputs = vec![
            EventParam {
                // Nameless param should compute to "_0".
                name: "".to_string(),
                kind: AbiType::Address,
                indexed: false,
            },
            EventParam {
                name: "myTupleParam".to_string(),
                kind: AbiType::Tuple(vec![unnamed(AbiType::Uint(256)), unnamed(AbiType::Bool)]),
                indexed: false,
            },
            EventParam {
                name: "tranches".to_string(),
                kind: AbiType::Array(Box::new(AbiType::Tuple(vec![
                    named("amount", AbiType::Uint(128)),
                    named("timestamp", AbiType::Uint(40)),
                ]))),
                indexed: false,
            },
            EventParam {
                // `id` should be renamed to `event_id` for the entity column.
                name: "id".to_string(),
                kind: AbiType::String,
                indexed: false,
            },
        ];

        let expected_flat_inputs = vec![
            FlattenedEventParam::new("", AbiType::Address, false, 0),
            FlattenedEventParam::new(
                "myTupleParam",
                AbiType::Tuple(vec![unnamed(AbiType::Uint(256)), unnamed(AbiType::Bool)]),
                false,
                1,
            ),
            FlattenedEventParam::new(
                "tranches",
                AbiType::Array(Box::new(AbiType::Tuple(vec![
                    named("amount", AbiType::Uint(128)),
                    named("timestamp", AbiType::Uint(40)),
                ]))),
                false,
                2,
            ),
            FlattenedEventParam::new("id", AbiType::String, false, 3),
        ];
        let actual_flat_inputs = flatten_event_inputs(event_inputs);
        assert_eq!(expected_flat_inputs, actual_flat_inputs);

        let expected_entity_keys: Vec<_> = vec!["_0", "myTupleParam", "tranches", "event_id"]
            .into_iter()
            .map(|s| s.to_string().to_capitalized_options())
            .collect();
        let actual_entity_keys: Vec<_> = actual_flat_inputs
            .iter()
            .map(|f| f.get_entity_key())
            .collect();
        assert_eq!(expected_entity_keys, actual_entity_keys);

        let expected_event_keys: Vec<_> = vec!["_0", "myTupleParam", "tranches", "id"]
            .into_iter()
            .map(|s| s.to_string().to_capitalized_options())
            .collect();
        let actual_event_keys: Vec<_> = actual_flat_inputs
            .iter()
            .map(|f| f.get_event_param_key())
            .collect();
        assert_eq!(expected_event_keys, actual_event_keys);
    }

    fn get_test_template_helper(configs_file_name: &str) -> AutoSchemaHandlerTemplate {
        use crate::{
            config_parsing::indexer_config::IndexerConfig, project_paths::ParsedProjectPaths,
        };

        let project_root = format!("{}/test", env!("CARGO_MANIFEST_DIR"));
        let config = format!("configs/{}", configs_file_name);
        let project_paths = ParsedProjectPaths::new(&project_root, &config).expect("Parsed paths");

        let config = IndexerConfig::parse_from_project_files(&project_paths)
            .expect("Deserialized yml config should be parseable");

        AutoSchemaHandlerTemplate::try_from(config, None)
            .expect("should be able to create template")
    }

    #[test]
    fn schema_graphql_for_evm() {
        let template = get_test_template_helper("config1.yaml");
        insta::assert_snapshot!(template.render_schema_graphql());
    }

    #[test]
    fn typescript_test_file_for_evm() {
        let template = get_test_template_helper("config1.yaml");
        let content = template.imported_contracts[0]
            .generate_typescript_test_content(false, template.first_chain_id);
        insta::assert_snapshot!(content);
    }

    #[test]
    fn typescript_test_file_for_fuel() {
        let template = get_test_template_helper("fuel-config.yaml");
        let content = template.imported_contracts[0]
            .generate_typescript_test_content(true, template.first_chain_id);
        insta::assert_snapshot!(content);
    }

    #[test]
    fn test_get_entity_id_code() {
        assert_eq!(
            (
                Event::get_entity_id_code(false),
                Event::get_entity_id_code(true)
            ),
            (
                "`${event.chainId}_${event.block.number}_${event.logIndex}`".to_string(),
                "`${event.chainId}_${event.block.height}_${event.logIndex}`".to_string()
            )
        );
    }

    // End-to-end contract-import snapshots driven by the real Sablier V2
    // LockupTranched ABI. `CreateLockupTranchedStream` has a mix of tuple
    // shapes (named struct, nested struct, `tuple[]`) that previously bailed
    // out of contract-import entirely. Each tuple param now lands as a JSON
    // entity column.

    #[test]
    fn typescript_handler_for_tuple_events() {
        let template = get_test_template_helper("tuple-events-config.yaml");
        let content = template.imported_contracts[0].generate_typescript_handler_content(false);
        insta::assert_snapshot!(content);
    }

    #[test]
    fn typescript_test_file_for_tuple_events() {
        let template = get_test_template_helper("tuple-events-config.yaml");
        let content = template.imported_contracts[0]
            .generate_typescript_test_content(false, template.first_chain_id);
        insta::assert_snapshot!(content);
    }

    // https://github.com/enviodev/hyperindex/issues/1872
    #[test]
    fn typescript_test_file_for_bytes_events() {
        let template = get_test_template_helper("bytes-events-config.yaml");
        let content = template.imported_contracts[0]
            .generate_typescript_test_content(false, template.first_chain_id);
        insta::assert_snapshot!(content);
    }

    // https://github.com/enviodev/hyperindex/issues/1678
    #[test]
    fn typescript_handler_for_json_bigint_events() {
        let template = get_test_template_helper("json-bigint-events-config.yaml");
        let content = template.imported_contracts[0].generate_typescript_handler_content(false);
        insta::assert_snapshot!(content);
    }

    #[test]
    fn params_are_stored_and_simulated_as_the_handler_receives_them() {
        let template = get_test_template_helper("indexed-hashed-events-config.yaml");
        let contract = &template.imported_contracts[0];
        insta::assert_snapshot!(format!(
            "{}\n// ---- handler ----\n{}\n// ---- test ----\n{}",
            template.render_schema_graphql(),
            contract.generate_typescript_handler_content(false),
            contract.generate_typescript_test_content(false, template.first_chain_id),
        ));
    }

    // `packages/envio-tests/test/testIndexer/ContractImportSimulateDefaults_test.res`
    // runs this snapshot's handler and test through the test indexer.
    #[test]
    fn generated_test_values_are_ones_simulate_accepts() {
        let template = get_test_template_helper("simulate-defaults-config.yaml");
        let contract = &template.imported_contracts[0];
        insta::assert_snapshot!(format!(
            "{}\n// ---- handler ----\n{}\n// ---- test ----\n{}",
            template.render_schema_graphql(),
            contract.generate_typescript_handler_content(false),
            contract.generate_typescript_test_content(false, template.first_chain_id),
        ));
    }

    #[test]
    fn typescript_test_file_for_json_bigint_events() {
        let template = get_test_template_helper("json-bigint-events-config.yaml");
        let content = template.imported_contracts[0]
            .generate_typescript_test_content(false, template.first_chain_id);
        insta::assert_snapshot!(content);
    }
}

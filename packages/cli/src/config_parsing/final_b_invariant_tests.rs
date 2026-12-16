//! Implicit invariants of the config-parsing leaves the earlier passes left
//! out: the schema model (`entity_parsing`), the `.env` reader, the
//! environment readers, the public config JSON, SVM IDL readers and catalog,
//! contract import naming, and the EVM RPC and SVM Borsh converters. Each is
//! checked exhaustively over a small domain where that's feasible, otherwise
//! by proptest against a reference model.
//!
//! A counterexample stays as an ignored test naming what it breaks.
//!
//! Already covered elsewhere, not repeated: `validation` block bounds and
//! contract-name rules, event signatures and codegen determinism
//! (`config_parsing/invariant_tests.rs`), the Anchor alias option
//! (`chain_buffer/fuel_svm_invariant_tests.rs`), `ENVIO_PG_SCHEMA` quoting
//! (`storage/postgres/argued_invariant_tests.rs`) and the Borsh encode/decode
//! round trip (`ecosystems/svm/borsh_encoder.rs` tests).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use proptest::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use strum::IntoEnumIterator;

use super::chain_helpers::{HypersyncChain, Network};
use super::contract_import::converters::{fit_contract_name_to_events, normalize_contract_name};
use super::entity_parsing::{
    DefaultChainScope, FieldType, GraphQLEnum, IndexFieldDirection, IndexLiteral, IndexOperator,
    MAX_PG_IDENTIFIER_LENGTH, Schema,
};
use super::event_parsing::{abi_to_type_ident, abi_to_type_ident_positional};
use super::field_types::to_snake_case;
use super::human_config::BytesType;
use super::human_config::svm::{ArgComposite, ArgDef, ArgEnumVariant, ArgType};
use super::hypersync_endpoints::{all_hypersync_endpoints, get_default_hypersync_endpoint};
use super::indexer_env::{IndexerEnv, Terminal, parse_bool, shows_progress_display};
use super::process_env::forked_environment;
use super::project_env::ProjectEnv;
use super::svm_catalog::instruction_catalog;
use super::svm_idl::parse_idl;
use super::system_config::{EventKind, SystemConfig};
use super::validation::{
    is_valid_postgres_db_name, is_valid_solana_pubkey, validate_svm_args,
    validate_svm_discriminator,
};
use crate::ecosystems::evm::fields::{BlockField, TransactionField};
use crate::ecosystems::evm::rpc_responses::{ResponseError, build_block, build_transaction};
use crate::ecosystems::svm::borsh_decoder::ArgsSchema;
use crate::type_schema::TypeIdent;
use crate::utils::text::Capitalize;

fn parse_config(yaml: &str, schema: &str) -> anyhow::Result<SystemConfig> {
    SystemConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &HashMap::new())
}

fn schema(text: &str) -> anyhow::Result<Schema> {
    Schema::from_string(text, DefaultChainScope::CrossChain, BytesType::Hex)
}

// ── entity_parsing: field types ────────────────────────────────────────────

/// A GraphQL field type over a small alphabet: scalars, an enum `E` and an
/// entity `B`, each optionally non-null, nested in up to two lists.
#[derive(Clone, Debug)]
enum TypeModel {
    Named(&'static str),
    List(Box<TypeModel>),
    NonNull(Box<TypeModel>),
}

impl TypeModel {
    fn render(&self) -> String {
        match self {
            Self::Named(name) => (*name).to_string(),
            Self::List(item) => format!("[{}]", item.render()),
            Self::NonNull(inner) => format!("{}!", inner.render()),
        }
    }

    fn strip(&self) -> &Self {
        match self {
            Self::NonNull(inner) => inner,
            Self::Named(_) | Self::List(_) => self,
        }
    }

    fn is_optional(&self) -> bool {
        !matches!(self, Self::NonNull(_))
    }

    fn is_list(&self) -> bool {
        matches!(self.strip(), Self::List(_))
    }

    fn leaf(&self) -> &'static str {
        match self {
            Self::Named(name) => name,
            Self::List(inner) | Self::NonNull(inner) => inner.leaf(),
        }
    }

    /// What `validate_type` accepts: every list item non-null, no list of
    /// lists, no list of the entity without `@derivedFrom`.
    fn is_accepted(&self) -> bool {
        match self.strip() {
            Self::Named(_) => true,
            Self::List(item) => {
                !item.is_optional() && !item.is_list() && item.leaf() != "B" && item.is_accepted()
            }
            Self::NonNull(_) => unreachable!("GraphQL has no `!!`"),
        }
    }

    /// `?` for an optional level, `[..]` for a list, `s` for a scalar.
    fn shape(&self) -> String {
        let inner = match self.strip() {
            Self::Named(_) => "s".to_string(),
            Self::List(item) => format!("[{}]", item.shape()),
            Self::NonNull(_) => unreachable!("GraphQL has no `!!`"),
        };
        if self.is_optional() {
            format!("?{inner}")
        } else {
            inner
        }
    }
}

#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "only option and array nesting is compared; every other ident is a leaf"
)]
fn type_ident_shape(ident: &TypeIdent) -> String {
    match ident {
        TypeIdent::Option(inner) => format!("?{}", type_ident_shape(inner)),
        TypeIdent::Array(item) => format!("[{}]", type_ident_shape(item)),
        _ => "s".to_string(),
    }
}

fn all_type_models() -> Vec<TypeModel> {
    let with_non_null = |models: Vec<TypeModel>| {
        models
            .into_iter()
            .flat_map(|model| [model.clone(), TypeModel::NonNull(Box::new(model))])
            .collect::<Vec<_>>()
    };
    let leaves = with_non_null(
        ["Int", "String", "BigInt", "Bytes", "E", "B"]
            .into_iter()
            .map(TypeModel::Named)
            .collect(),
    );
    let lists = with_non_null(
        leaves
            .iter()
            .map(|item| TypeModel::List(Box::new(item.clone())))
            .collect(),
    );
    let lists_of_lists = with_non_null(
        lists
            .iter()
            .map(|item| TypeModel::List(Box::new(item.clone())))
            .collect(),
    );
    [leaves, lists, lists_of_lists].concat()
}

fn one_field_schema(field_type: &str) -> String {
    format!("enum E {{ X Y }}\ntype B {{ id: ID! }}\ntype A {{ id: ID!\n f: {field_type} }}")
}

fn field_of(schema: &Schema, entity: &str, field: &str) -> FieldType {
    schema.entities[entity]
        .get_field(field)
        .expect("declared field")
        .field_type
        .clone()
}

/// EP1-EP3: over every field type up to two lists deep, the schema accepts
/// exactly what the model accepts; an accepted type prints back as written and
/// re-parses to the same `FieldType`; `is_optional`, `is_array` and the
/// generated `TypeIdent`'s option/array nesting all follow the written `!`
/// and `[]`.
#[test]
fn field_types_round_trip_and_follow_their_spelling() {
    let mut mismatches = Vec::new();
    for model in all_type_models() {
        let written = model.render();
        let parsed = schema(&one_field_schema(&written));
        let Ok(parsed) = parsed else {
            if model.is_accepted() {
                mismatches.push(format!("{written}: refused"));
            }
            continue;
        };
        if !model.is_accepted() {
            mismatches.push(format!("{written}: accepted"));
            continue;
        }
        let field_type = field_of(&parsed, "A", "f");
        let printed = field_type.to_string();
        let reparsed = field_of(
            &schema(&one_field_schema(&printed)).expect("printed type parses"),
            "A",
            "f",
        );
        let observed = (
            printed,
            reparsed == field_type,
            field_type.is_optional(),
            field_type.is_array(),
            type_ident_shape(&field_type.to_type_ident(&parsed).unwrap()),
        );
        let expected = (
            written.clone(),
            true,
            model.is_optional(),
            model.is_list(),
            model.shape(),
        );
        if observed != expected {
            mismatches.push(format!("{written}: {observed:?} != {expected:?}"));
        }
    }
    assert_eq!(mismatches, Vec::<String>::new());
}

/// EP4: a `@derivedFrom` field's nullability carries no meaning, so all four
/// spellings parse to one `FieldType`, whose printed form re-parses to it.
#[test]
fn derived_from_spellings_are_one_field_type() {
    let parse = |field_type: &str| {
        let text = format!(
            "type B {{ id: ID!\n a: A! }}\ntype A {{ id: ID!\n f: {field_type} \
             @derivedFrom(field: \"a\") }}"
        );
        field_of(&schema(&text).unwrap(), "A", "f")
    };
    let spellings = ["[B!]!", "[B!]", "[B]!", "[B]"].map(parse);
    let printed = spellings[0].to_string();
    let reparsed = parse(printed.trim_end_matches(" @derivedFrom(field: \"a\")"));
    assert_eq!(
        (
            spellings.iter().all(|spelling| *spelling == spellings[0]),
            printed.as_str(),
            reparsed == spellings[0],
        ),
        (true, "[B!]! @derivedFrom(field: \"a\")", true)
    );
}

/// EP5: a `@derivedFrom` names a stored field on the other entity: the column
/// Hasura joins on (`check_related_type_defs_exist`). A derived field there
/// has no column, but its scalar is the relation back to this entity, which
/// the check takes as proof the columns match.
#[test]
#[ignore = "counterexample: `@derivedFrom(field: \"bs\")` naming another derived field is accepted"]
fn derived_from_names_a_stored_field() {
    let text = "type A { id: ID!\n bs: [B!]! @derivedFrom(field: \"a\") }\ntype B { id: ID!\n \
                a: A!\n others: [A!]! @derivedFrom(field: \"bs\") }";
    let yaml = "name: x\nchains:\n  - id: 1\n    rpc: https://rpc.example.test\n    \
                start_block: 0\n";
    assert_eq!(
        (schema(text).is_err(), parse_config(yaml, text).is_err()),
        (true, true)
    );
}

/// EP6: entities are exposed under their capitalized name, so two names are
/// refused together exactly when they capitalize alike.
#[test]
fn entity_names_are_refused_exactly_when_they_capitalize_alike() {
    let names = ["a", "A", "ab", "Ab", "aB", "AB"];
    let mut mismatches = Vec::new();
    for first in names {
        for second in names.iter().filter(|second| **second != first) {
            let text = format!("type {first} {{ id: ID! }}\ntype {second} {{ id: ID! }}");
            let refused = schema(&text).is_err();
            let collide = first.to_string().capitalize() == second.to_string().capitalize();
            if refused != collide {
                mismatches.push((first, (*second).to_string()));
            }
        }
    }
    assert_eq!(mismatches, Vec::<(&str, String)>::new());
}

/// EP7: an entity name is a Postgres table name, so it may take exactly
/// `MAX_PG_IDENTIFIER_LENGTH` characters.
#[test]
fn entity_names_fit_a_postgres_identifier() {
    let accepted = |len: usize| {
        let name = format!("E{}", "x".repeat(len - 1));
        schema(&format!("type {name} {{ id: ID! }}")).is_ok()
    };
    assert_eq!(
        (
            accepted(MAX_PG_IDENTIFIER_LENGTH),
            accepted(MAX_PG_IDENTIFIER_LENGTH + 1)
        ),
        (true, false)
    );
}

/// EP8: an enum is valid exactly when its name and values are Postgres names
/// and its values are distinct.
#[test]
fn enums_are_valid_exactly_when_postgres_names_and_distinct() {
    let pool = ["A", "b_1", "_x", "1a", "a-b", "é"];
    let mut mismatches = Vec::new();
    for name in pool {
        for first in pool {
            for second in pool {
                let values = vec![first.to_string(), second.to_string()];
                let accepted = GraphQLEnum::new(name.to_string(), values.clone(), None).is_ok();
                let expected = first != second
                    && [name, first, second]
                        .iter()
                        .all(|word| is_valid_postgres_db_name(word));
                if accepted != expected {
                    mismatches.push((name, values));
                }
            }
        }
    }
    assert_eq!(mismatches, Vec::<(&str, Vec<String>)>::new());
}

/// EP9: the stored config's operator and direction spellings agree with the
/// names the directive is written with, for every variant.
#[test]
fn index_operator_and_direction_spellings_agree() {
    let operators = [
        IndexOperator::Eq,
        IndexOperator::Gt,
        IndexOperator::Gte,
        IndexOperator::Lt,
        IndexOperator::Lte,
        IndexOperator::In,
        IndexOperator::IsNull,
    ];
    let operator_mismatches: Vec<_> = operators
        .into_iter()
        .filter(|operator| {
            let json = serde_json::to_string(operator).unwrap();
            json != format!("\"{}\"", operator.name())
                || serde_json::from_str::<IndexOperator>(&json).ok() != Some(*operator)
        })
        .collect();
    let directions: Vec<_> = [IndexFieldDirection::Asc, IndexFieldDirection::Desc]
        .into_iter()
        .map(|direction| {
            (
                direction.as_pascal_str(),
                direction.to_string(),
                serde_json::to_string(&direction).unwrap(),
            )
        })
        .collect();
    assert_eq!(
        (operator_mismatches, directions),
        (
            vec![],
            vec![
                ("Asc", "asc".to_string(), "\"asc\"".to_string()),
                ("Desc", "desc".to_string(), "\"desc\"".to_string()),
            ]
        )
    );
}

// ── entity_parsing: partial index literals ─────────────────────────────────

fn partial_index_literals(column_type: &str, condition: &str) -> anyhow::Result<Vec<IndexLiteral>> {
    let text = format!(
        "type A @index(fields: [\"x\"], where: {{ x: {{ {condition} }} }}) {{ id: ID!\n x: \
         {column_type} }}"
    );
    let parsed = schema(&text)?;
    let entity = &parsed.entities["A"];
    Ok(entity.get_partial_indexes()[0].get_conditions()[0]
        .values
        .clone())
}

fn decimal_strategy() -> impl Strategy<Value = String> {
    let digits = |max| proptest::collection::vec(prop::sample::select(vec!['0', '1', '5']), 1..max);
    (any::<bool>(), digits(4), prop::option::of(digits(4))).prop_map(
        |(negative, whole, fraction)| {
            let mut text = String::new();
            if negative {
                text.push('-');
            }
            text.extend(whole);
            if let Some(fraction) = fraction {
                text.push('.');
                text.extend(fraction);
            }
            text
        },
    )
}

/// The number a decimal string stands for, as (is negative, digits with the
/// point removed, digits after the point), widened so two numbers compare by
/// their digit strings.
fn decimal_value(text: &str, scale: usize) -> (bool, String) {
    let (negative, unsigned) = match text.strip_prefix('-') {
        Some(unsigned) => (true, unsigned),
        None => (false, text),
    };
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    let mut digits = format!("{whole}{fraction:0<scale$}");
    digits = digits.trim_start_matches('0').to_string();
    (negative && !digits.is_empty(), digits)
}

fn decimal_equal(a: &str, b: &str) -> bool {
    decimal_value(a, 8) == decimal_value(b, 8)
}

fn literal_digits(literals: &[IndexLiteral]) -> String {
    match literals {
        [IndexLiteral::Number(digits)] => digits.clone(),
        other => panic!("expected one number, got {other:?}"),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// EP10: a precise number in a `where` is known by its canonical spelling
    /// (`canonical_number`): two spellings share a literal exactly when they
    /// are one number, and the literal spells itself.
    #[test]
    fn precise_literals_are_one_per_number(a in decimal_strategy(), b in decimal_strategy()) {
        let literal = |text: &str| {
            literal_digits(&partial_index_literals("BigDecimal!", &format!("_eq: \"{text}\"")).unwrap())
        };
        let (literal_a, literal_b) = (literal(&a), literal(&b));
        prop_assert_eq!(
            (literal_a == literal_b, literal(&literal_a) == literal_a),
            (decimal_equal(&a, &b), true)
        );
    }

    /// EP11: the values of an `_in` are a set: any order and repetition of the
    /// same values is one index, and a single value is the `_eq` it means.
    #[test]
    fn in_lists_are_sets(values in proptest::collection::vec(0u8..4, 1..5), shuffle in any::<u64>()) {
        let render = |values: &[u8]| {
            values.iter().map(u8::to_string).collect::<Vec<_>>().join(", ")
        };
        let mut permuted = values.clone();
        let len = permuted.len();
        permuted.rotate_left(usize::try_from(shuffle).unwrap_or(0) % len);
        permuted.push(values[0]);
        let distinct: BTreeSet<u8> = values.iter().copied().collect();
        let second = if distinct.len() == 1 {
            format!("_eq: {}", values[0])
        } else {
            format!("_in: [{}]", render(&permuted))
        };
        let text = format!(
            "type A @index(fields: [\"x\"], where: {{ x: {{ _in: [{}] }} }}) \
             @index(fields: [\"x\"], where: {{ x: {{ {second} }} }}) {{ id: ID!\n x: Int! }}",
            render(&values)
        );
        let error = schema(&text).map(|_| ()).unwrap_err();
        prop_assert!(format!("{error:#}").contains("declared twice"), "{error:#}");
    }
}

/// EP12: `-0.0` and `0` are one number, so they have to be one literal, the
/// way `canonical_number` makes `-0` and `0` one for a precise column. A
/// GraphQL float is spelled with `f64::to_string` instead, which keeps the
/// sign of zero.
#[test]
#[ignore = "counterexample: a Float `where` keeps `-0` and `0` as two values of one `_in`"]
fn float_literals_are_one_per_number() {
    assert_eq!(
        partial_index_literals("Float!", "_in: [0, -0.0]").unwrap(),
        vec![IndexLiteral::Number("0".to_string())]
    );
}

/// EP13: every `@index` argument is honoured or refused: `where` given twice
/// is refused (`parse_index_directive_where`), but `fields` and `include` are
/// read with `find`, which keeps the first and drops the rest unseen.
#[test]
#[ignore = "counterexample: a repeated `fields` or `include` on `@index` is silently dropped"]
fn repeated_index_arguments_are_refused() {
    let refused = |arguments: &str| {
        schema(&format!(
            "type A @index({arguments}) {{ id: ID!\n x: Int!\n y: Int!\n z: Int! }}"
        ))
        .is_err()
    };
    assert_eq!(
        (
            refused("fields: [\"x\", \"y\"], fields: [\"z\", \"y\"]"),
            refused("fields: [\"x\", \"y\"], include: [\"z\"], include: [\"id\"]"),
        ),
        (true, true)
    );
}

/// EP14: the primary key is the `id` field alone. Storage decides it by
/// `property.name == "id"` (`storage/schema.rs:631`, `Config.res:312`), while
/// `entity_parsing` lower-cases the name first, so a field named `Id` is a
/// second primary key there.
#[test]
#[ignore = "counterexample: a field named `Id` is marked primary key by `get_postgres_field`"]
fn only_id_is_the_primary_key() {
    let parsed = schema("type A { id: ID!\n Id: String! }").unwrap();
    let entity = &parsed.entities["A"];
    let primary: Vec<String> = entity
        .get_fields()
        .into_iter()
        .filter_map(|field| field.get_postgres_field(&parsed, entity).unwrap())
        .filter(|field| field.is_primary_key)
        .map(|field| field.field_name)
        .collect();
    assert_eq!(primary, vec!["id".to_string()]);
}

// ── event_parsing and public_config: tuple records ─────────────────────────

#[derive(Clone, Debug)]
enum TupleModel {
    Uint,
    Tuple(Vec<(bool, TupleModel)>),
    Array(Box<TupleModel>),
}

impl TupleModel {
    /// The signature spelling; component `i` is named `c{i}` when `named`.
    fn render(&self) -> String {
        match self {
            Self::Uint => "uint256".to_string(),
            Self::Array(item) => format!("{}[]", item.render()),
            Self::Tuple(fields) => format!(
                "({})",
                fields
                    .iter()
                    .enumerate()
                    .map(|(i, (named, field))| if *named {
                        format!("{} c{i}", field.render())
                    } else {
                        field.render()
                    })
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        }
    }
}

fn tuple_model_strategy() -> impl Strategy<Value = TupleModel> {
    Just(TupleModel::Uint).prop_recursive(3, 12, 3, |inner| {
        prop_oneof![
            proptest::collection::vec((any::<bool>(), inner.clone()), 1..4)
                .prop_map(TupleModel::Tuple),
            inner.prop_map(|item| TupleModel::Array(Box::new(item))),
        ]
    })
}

/// The record keys a `TypeIdent` gives every level, in order.
#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "only records and the containers around them carry keys"
)]
fn record_keys(ident: &TypeIdent, out: &mut Vec<String>) {
    match ident {
        TypeIdent::Record(fields) => {
            out.push(
                fields
                    .iter()
                    .map(|field| field.name.clone())
                    .collect::<Vec<_>>()
                    .join(","),
            );
            for field in fields {
                record_keys(&field.type_ident, out);
            }
        }
        TypeIdent::Array(item) | TypeIdent::Option(item) => record_keys(item, out),
        _ => {}
    }
}

fn component_keys(
    components: Option<&Vec<super::public_config::EventParamComponent>>,
    out: &mut Vec<String>,
) {
    let Some(components) = components else { return };
    out.push(
        components
            .iter()
            .map(|component| component.name.clone())
            .collect::<Vec<_>>()
            .join(","),
    );
    for component in components {
        component_keys(component.components.as_ref(), out);
    }
}

fn evm_yaml_with_event(signature: &str) -> String {
    format!(
        "name: x\nchains:\n  - id: 1\n    rpc: https://rpc.example.test\n    start_block: 0\n    \
         contracts:\n      - name: Token\n        address: \
         \"0x0000000000000000000000000000000000000001\"\n        events:\n          - event: \
         \"{signature}\"\n"
    )
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    /// EV1: the runtime remaps positional decoder output by the `components`
    /// names the public config carries, and handlers read it by the record
    /// keys `abi_to_type_ident` generates: at every tuple level the two lists
    /// are equal. The positional variant has the same shape with `"0"`,
    /// `"1"`, ... keys.
    #[test]
    fn component_names_are_the_generated_record_keys(param in tuple_model_strategy()) {
        let signature = format!("Foo({} p)", param.render());
        let config = parse_config(&evm_yaml_with_event(&signature), "type A { id: ID! }").unwrap();
        let contract = config.contracts.values().next().unwrap();
        let EventKind::Params(params) = &contract.events[0].kind else {
            panic!("an EVM event has params")
        };
        let mut generated = Vec::new();
        record_keys(&abi_to_type_ident(&params[0].kind), &mut generated);
        let mut positional = Vec::new();
        record_keys(&abi_to_type_ident_positional(&params[0].kind), &mut positional);

        let public = config.public_config().unwrap();
        let evm = public.evm.unwrap();
        let event = &evm.contracts["Token"].events[0];
        let mut components = Vec::new();
        component_keys(event.params[0].components.as_ref(), &mut components);

        let positional_model: Vec<String> = generated
            .iter()
            .map(|keys| {
                (0..keys.split(',').count())
                    .map(|i| i.to_string())
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .collect();
        prop_assert_eq!((components, positional), (generated, positional_model));
    }
}

// ── public_config ──────────────────────────────────────────────────────────

/// PC1: a chain's contract entry is keyed like the contract it names in the
/// top-level `contracts` map. Chains key it by `name.capitalize()`
/// (`public_config.rs:603`), the top level by the name as written, so a
/// lowercase contract name gives two keys for one contract in the stored
/// config. The one reader capitalizes the top-level key too
/// (`indexer/config.rs:612`) before `Config.res:484` matches them.
#[test]
#[ignore = "counterexample: contract `token` is `Token` under chains, `token` at the top"]
fn chain_contract_keys_name_a_contract() {
    let outcome = |name: &str| {
        let yaml = evm_yaml_with_event("Transfer(address indexed from, uint256 value)")
            .replace("name: Token", &format!("name: {name}"));
        let config = match parse_config(&yaml, "type A { id: ID! }") {
            Ok(config) => config,
            Err(_) => return None,
        };
        let public = config.public_config().unwrap();
        let evm = public.evm.unwrap();
        let top: BTreeSet<String> = evm.contracts.keys().map(|key| (*key).to_string()).collect();
        let on_chains: BTreeSet<String> = evm
            .chains
            .iter()
            .flat_map(|chain| chain.contracts.keys().cloned())
            .collect();
        Some(on_chains.is_subset(&top))
    };
    let names = ["Token", "token", "_token"];
    let refused_or_consistent: Vec<_> = names
        .iter()
        .map(|name| (*name, outcome(name).unwrap_or(true)))
        .collect();
    assert_eq!(
        refused_or_consistent,
        names.iter().map(|name| (*name, true)).collect::<Vec<_>>()
    );
}

/// PC2: EVM chain names in the public config are each chain's own: no two
/// networks camel-case to one name, and none to a bare id.
#[test]
fn evm_chain_names_are_distinct() {
    use convert_case::{Case, Casing};
    let mut by_name: BTreeMap<String, Vec<u64>> = BTreeMap::new();
    for network in Network::iter() {
        by_name
            .entry(network.to_string().to_case(Case::Camel))
            .or_default()
            .push(network as u64);
    }
    let shared: Vec<_> = by_name
        .into_iter()
        .filter(|(name, ids)| ids.len() > 1 || name.parse::<u64>().is_ok())
        .collect();
    assert_eq!(shared, vec![]);
}

// ── hypersync_endpoints ────────────────────────────────────────────────────

/// HE1: every network resolves to a default HyperSync URL exactly when it is
/// a HyperSync chain, that URL is the one `all_hypersync_endpoints` lists for
/// it, and the list has no repeats.
#[test]
fn default_endpoints_are_the_listed_ones() {
    let listed: Vec<String> = all_hypersync_endpoints();
    let distinct: BTreeSet<&String> = listed.iter().collect();
    let hypersync_ids: BTreeSet<u64> = HypersyncChain::iter().map(|chain| chain as u64).collect();
    let mismatches: Vec<u64> = Network::iter()
        .map(|network| network as u64)
        .filter(|id| match get_default_hypersync_endpoint(*id) {
            Ok(url) => !hypersync_ids.contains(id) || !listed.contains(&url),
            Err(_) => hypersync_ids.contains(id),
        })
        .collect();
    assert_eq!((mismatches, distinct.len()), (vec![], listed.len()));
}

// ── indexer_env ────────────────────────────────────────────────────────────

fn read_env(vars: &[(&str, &str)]) -> Result<IndexerEnv, String> {
    let vars: BTreeMap<String, String> = vars
        .iter()
        .map(|(name, value)| ((*name).to_string(), (*value).to_string()))
        .collect();
    IndexerEnv::read(
        &|name| vars.get(name).cloned(),
        Terminal {
            stdout_is_tty: false,
        },
    )
}

/// IE1: a port is accepted exactly when it is an integer from 1 to 65535,
/// whatever spelling JavaScript's `+value` gives it.
#[test]
fn ports_are_exactly_one_to_65535() {
    let cases = [
        ("0", None),
        ("1", Some(1)),
        ("65535", Some(65535)),
        ("65536", None),
        ("-1", None),
        ("8080.0", Some(8080)),
        ("8.08e3", Some(8080)),
        (" 8080 ", Some(8080)),
        ("8080.5", None),
        ("NaN", None),
        ("inf", None),
        ("port", None),
    ];
    let observed: Vec<_> = cases
        .iter()
        .map(|(value, _)| {
            (
                *value,
                read_env(&[("ENVIO_PG_PORT", value)])
                    .ok()
                    .map(|env| env.db.port),
            )
        })
        .collect();
    assert_eq!(
        observed,
        cases
            .iter()
            .map(|(value, port)| (*value, port.or(Some(5433)).filter(|_| port.is_some())))
            .collect::<Vec<_>>()
    );
}

/// IE2: `javascript_integer` reads a value "as JavaScript's `+value` reads
/// one", but parses with Rust's `f64` grammar, which has no hex, octal or
/// binary literal: `+"0x1F90"` is 8080 to JavaScript.
#[test]
#[ignore = "counterexample: `ENVIO_PG_PORT=0x1F90` is refused though `+value` reads 8080"]
fn integers_read_as_javascript_reads_them() {
    assert_eq!(
        read_env(&[("ENVIO_PG_PORT", "0x1F90")]).map(|env| env.db.port),
        Ok(8080)
    );
}

/// Every variable the reader validates, with a value none of them accepts.
const VALIDATED_VARIABLES: [&str; 29] = [
    "MAX_PARTITION_SIZE",
    "METRICS_PORT",
    "ENVIO_INDEXER_PORT",
    "ENVIO_TUI",
    "ENVIO_HYPERSYNC_CLIENT_TIMEOUT_MILLIS",
    "ENVIO_HYPERSYNC_CLIENT_SERIALIZATION_FORMAT",
    "ENVIO_HYPERSYNC_CLIENT_ENABLE_QUERY_CACHING",
    "ENVIO_HYPERSYNC_LOG_LEVEL",
    "ENVIO_RPC_INITIAL_BLOCK_INTERVAL",
    "ENVIO_RPC_BACKOFF_MULTIPLICATIVE",
    "ENVIO_RPC_ACCELERATION_ADDITIVE",
    "ENVIO_RPC_INTERVAL_CEILING",
    "LOG_LEVEL",
    "FILE_LOG_LEVEL",
    "ENVIO_PG_PORT",
    "ENVIO_PG_SSL_MODE",
    "ENVIO_PG_MAX_CONNECTIONS",
    "ENVIO_CLICKHOUSE_REPLICATED",
    "ENVIO_HASURA",
    "ENVIO_HASURA_RESPONSE_LIMIT",
    "HASURA_RESPONSE_LIMIT",
    "ENVIO_HASURA_PUBLIC_AGGREGATE",
    "ENVIO_THROTTLE_CHAIN_METADATA_INTERVAL_MILLIS",
    "ENVIO_THROTTLE_PRUNE_STALE_DATA_INTERVAL_MILLIS",
    "ENVIO_INDEXING_MAX_BUFFER_SIZE",
    "ENVIO_CLIENT_FILTER_ADDRESS_THRESHOLD",
    "ENVIO_IN_MEMORY_OBJECTS_TARGET",
    "ENVIO_PG_HOST",
    "NODE_ENV",
];

/// The names an error lists, in order, by their `    NAME:` lines.
fn listed_names(error: &str) -> Vec<String> {
    error
        .lines()
        .filter_map(|line| line.strip_prefix("    "))
        .filter_map(|line| line.split_once(':'))
        .map(|(name, _)| name.to_string())
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// IE3: one start names every invalid variable, each once, and nothing
    /// else (`Reader` collects before failing).
    #[test]
    fn every_invalid_variable_is_named_once(mask in any::<u32>()) {
        let invalid: Vec<&str> = VALIDATED_VARIABLES[..27]
            .iter()
            .enumerate()
            .filter(|(i, _)| mask & (1 << i) != 0)
            .map(|(_, name)| *name)
            .collect();
        let vars: Vec<(&str, &str)> = invalid.iter().map(|name| (*name, "bogus")).collect();
        let named = match read_env(&vars) {
            Ok(_) => vec![],
            Err(error) => listed_names(&error),
        };
        let mut sorted = named.clone();
        sorted.sort();
        sorted.dedup();
        let mut expected: Vec<String> = invalid.iter().map(|name| (*name).to_string()).collect();
        expected.sort();
        prop_assert_eq!((named.len(), sorted), (expected.len(), expected));
    }
}

/// IE4: production demands exactly the values that only have a development
/// default, an empty one counting as missing.
#[test]
fn production_demands_exactly_the_development_defaults() {
    let error = read_env(&[("NODE_ENV", "production"), ("ENVIO_PG_HOST", "")]).unwrap_err();
    let mut named = listed_names(&error);
    named.sort();
    assert_eq!(
        (
            named,
            error.contains("ENVIO_PG_HOST: Disallowed empty string"),
            error.contains("ENVIO_PG_USER: Missing value"),
        ),
        (
            [
                "ENVIO_PG_DATABASE",
                "ENVIO_PG_HOST",
                "ENVIO_PG_PORT",
                "ENVIO_PG_SSL_MODE",
                "ENVIO_PG_USER",
                "ENVIO_THROTTLE_CHAIN_METADATA_INTERVAL_MILLIS",
                "ENVIO_THROTTLE_PRUNE_STALE_DATA_INTERVAL_MILLIS",
                "HASURA_GRAPHQL_ADMIN_SECRET",
                "HASURA_GRAPHQL_ENDPOINT",
                "HASURA_GRAPHQL_ROLE",
            ]
            .map(str::to_string)
            .to_vec(),
            true,
            true
        )
    );
}

/// IE5: "an indexer run without Hasura credentials ... turns it off"
/// (`indexer_env.rs:410`): with `ENVIO_HASURA=false`, production still
/// demands the three Hasura values as if it were on.
#[test]
#[ignore = "counterexample: production with ENVIO_HASURA=false still demands HASURA_GRAPHQL_*"]
fn production_without_hasura_needs_no_hasura_credentials() {
    let error = read_env(&[("NODE_ENV", "production"), ("ENVIO_HASURA", "false")]).unwrap_err();
    assert_eq!(
        listed_names(&error)
            .into_iter()
            .filter(|name| name.starts_with("HASURA_"))
            .collect::<Vec<_>>(),
        Vec::<String>::new()
    );
}

proptest! {
    /// IE6: derived values follow their sources: the Hasura base URL is the
    /// endpoint without `/v1/metadata`, the client-filter threshold defaults
    /// to a fifth of the chain's query budget (saturating), and an `&`-joined
    /// aggregate list reads back as the names joined.
    #[test]
    fn derived_values_follow_their_sources(
        partition in any::<u32>(),
        base in "[a-z]{1,8}",
        suffix in any::<bool>(),
        entities in proptest::collection::vec("[A-Z][a-z]{0,4}", 2..5),
    ) {
        let endpoint = format!("http://{base}{}", if suffix { "/v1/metadata" } else { "" });
        let joined = entities.join("&");
        let partition_text = partition.to_string();
        let env = read_env(&[
            ("MAX_PARTITION_SIZE", &partition_text),
            ("HASURA_GRAPHQL_ENDPOINT", &endpoint),
            ("ENVIO_HASURA_PUBLIC_AGGREGATE", &joined),
        ])
        .unwrap();
        let threshold = i64::from(partition)
            * crate::fetching::fetch_state::MAX_CHAIN_CONCURRENCY
            / 5;
        prop_assert_eq!(
            (env.hasura.url, env.client_filter_address_threshold, env.hasura.aggregate_entities),
            (
                format!("http://{base}"),
                u32::try_from(threshold).unwrap_or(u32::MAX),
                entities
            )
        );
    }
}

/// IE7: `parse_bool` and `shows_progress_display` over their whole domain:
/// an explicit `ENVIO_TUI` always wins, otherwise only a watched terminal
/// draws.
#[test]
fn booleans_and_progress_display_over_their_domain() {
    let bools: Vec<_> = ["true", "t", "1", "false", "f", "0", "TRUE", "yes", ""]
        .iter()
        .map(|value| parse_bool(value))
        .collect();
    let mut mismatches = Vec::new();
    for explicit in [None, Some(true), Some(false)] {
        for tty in [false, true] {
            for set in 0..8u8 {
                let vars: BTreeMap<&str, &str> = [
                    (set & 1 != 0).then_some(("CLAUDECODE", "1")),
                    (set & 2 != 0).then_some(("CI", "true")),
                    (set & 4 != 0).then_some(("TERM", "dumb")),
                ]
                .into_iter()
                .flatten()
                .collect();
                let shown = shows_progress_display(
                    explicit,
                    &|name| vars.get(name).map(|value| (*value).to_string()),
                    &Terminal { stdout_is_tty: tty },
                );
                if shown != explicit.unwrap_or(tty && set == 0) {
                    mismatches.push((explicit, tty, set));
                }
            }
        }
    }
    assert_eq!(
        (bools, mismatches),
        (
            vec![
                Some(true),
                Some(true),
                Some(true),
                Some(false),
                Some(false),
                Some(false),
                None,
                None,
                None
            ],
            vec![]
        )
    );
}

// ── env, process_env, project_env ──────────────────────────────────────────

/// ENV1: `vars` lists what `var` reads, for every variable whose name and
/// value are Unicode, and `forked_environment` is that list with the
/// overrides set over it.
#[test]
fn environment_listing_agrees_with_lookup() {
    let listed: BTreeMap<String, String> = super::env::vars().into_iter().collect();
    let disagreeing: Vec<&String> = listed
        .iter()
        .filter(|(name, value)| super::env::var(name).is_some_and(|read| read != **value))
        .map(|(name, _)| name)
        .collect();
    let overrides = HashMap::from([
        ("PATH".to_string(), "overridden".to_string()),
        ("ENVIO_FINAL_B_NEW_VARIABLE".to_string(), "new".to_string()),
    ]);
    let forked: BTreeMap<String, String> = forked_environment(overrides).into_iter().collect();
    let mut expected = listed.clone();
    expected.insert("PATH".to_string(), "overridden".to_string());
    expected.insert("ENVIO_FINAL_B_NEW_VARIABLE".to_string(), "new".to_string());
    assert_eq!((disagreeing, forked), (vec![], expected));
}

/// PE1: the process environment wins over `.env`, and `.env` is read once:
/// an edit after the first miss is not seen.
#[test]
fn project_env_prefers_the_process_and_reads_dotenv_once() {
    let dir = tempfile::tempdir().unwrap();
    let dotenv = dir.path().join(".env");
    std::fs::write(
        &dotenv,
        "PATH=from-dotenv\nENVIO_FINAL_B_DOTENV_ONLY=first\n",
    )
    .unwrap();
    let env = ProjectEnv::new(dir.path());
    let first = env.var("ENVIO_FINAL_B_DOTENV_ONLY");
    std::fs::write(&dotenv, "ENVIO_FINAL_B_DOTENV_ONLY=second\n").unwrap();
    let missing_dir = tempfile::tempdir().unwrap();
    assert_eq!(
        (
            env.var("PATH") == super::env::var("PATH"),
            first,
            env.var("ENVIO_FINAL_B_DOTENV_ONLY"),
            ProjectEnv::new(missing_dir.path()).var("ENVIO_FINAL_B_DOTENV_ONLY"),
        ),
        (
            true,
            Some("first".to_string()),
            Some("first".to_string()),
            None
        )
    );
}

// ── dotenv ─────────────────────────────────────────────────────────────────

#[expect(
    clippy::unwrap_in_result,
    reason = "the `Result` is the reader's answer; a fixture that can't be written is a broken test"
)]
fn dotenv(text: &str) -> Result<BTreeMap<String, String>, String> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(".env");
    std::fs::write(&path, text).unwrap();
    super::dotenv::from_path(&path)
        .map(|map| map.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .map_err(|error| error.to_string())
}

fn one(key: &str, value: &str) -> BTreeMap<String, String> {
    BTreeMap::from([(key.to_string(), value.to_string())])
}

/// Value text without the characters a quote style gives meaning to.
fn plain_value_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop::sample::select(vec![
            'a', 'Z', '0', ' ', '#', '=', '$', '{', '}', '"', 'é', '\t',
        ]),
        0..12,
    )
    .prop_map(|chars| chars.into_iter().collect())
}

/// `value` written inside double quotes: the characters the reader gives
/// meaning to there escaped.
fn double_quoted(value: &str) -> String {
    let mut out = String::from("\"");
    for c in value.chars() {
        match c {
            '"' | '\\' | '$' => {
                out.push('\\');
                out.push(c);
            }
            '\n' => out.push_str("\\n"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// DE1: a single-quoted value is literal: `$`, `#`, `"` and spaces
    /// included.
    #[test]
    fn single_quoted_values_are_literal(value in plain_value_strategy()) {
        prop_assert_eq!(dotenv(&format!("KEY='{value}'\n")), Ok(one("KEY", &value)));
    }

    /// DE2: a double-quoted value round-trips once `"`, `\`, `$` and newline
    /// are escaped, and a trailing comment after it is dropped.
    #[test]
    fn double_quoted_values_round_trip(
        value in plain_value_strategy().prop_map(|v| v.replace('\t', "\\\n'"))
    ) {
        prop_assert_eq!(
            dotenv(&format!("export KEY={} # note\r\n", double_quoted(&value))),
            Ok(one("KEY", &value))
        );
    }

    /// DE3: the last assignment of a key wins, whole-line comments and blank
    /// lines are skipped, and a leading byte-order mark is not part of the
    /// first key.
    #[test]
    fn later_assignments_win(values in proptest::collection::vec(0u8..3, 1..6), bom in any::<bool>()) {
        let mut text = if bom { "\u{feff}".to_string() } else { String::new() };
        for (i, value) in values.iter().enumerate() {
            text.push_str(&format!("# comment {i}\n\nK{value}={i}\n"));
        }
        let mut expected = BTreeMap::new();
        for (i, value) in values.iter().enumerate() {
            expected.insert(format!("K{value}"), i.to_string());
        }
        prop_assert_eq!(dotenv(&text), Ok(expected));
    }
}

/// DE4: a single-quoted value is literal (`parse_value` pushes a `\` inside
/// `'...'` as is), but the line reader treats `\'` as an escaped quote, so a
/// value ending in a backslash never closes and the file fails to parse.
#[test]
#[ignore = "counterexample: `DIR='C:\\'` fails to parse instead of reading `C:\\`"]
fn a_single_quoted_trailing_backslash_is_literal() {
    assert_eq!(dotenv("DIR='C:\\'\nNEXT=1\n"), {
        let mut map = one("DIR", "C:\\");
        map.insert("NEXT".to_string(), "1".to_string());
        Ok(map)
    });
}

/// DE5: `$NAME` substitutes the earlier key `NAME`, but a substitution name
/// stops at the first non-alphanumeric character, so a key with `_` (the
/// usual spelling) is never substituted whole.
#[test]
#[ignore = "counterexample: `B=$MY_VAR` reads `_VAR`, not the value of MY_VAR"]
fn substitution_reads_the_whole_key_name() {
    let parsed = dotenv("ENVIO_FINAL_B_MY_VAR=x\nB=$ENVIO_FINAL_B_MY_VAR\n").unwrap();
    assert_eq!(parsed.get("B").map(String::as_str), Some("x"));
}

/// DE6: a substitution can close a double-quoted value. The `"` that ends the
/// name is pushed as text rather than closing the quote.
#[test]
#[ignore = "counterexample: `B=\"$A\"` fails to parse"]
fn substitution_closes_a_double_quote() {
    let parsed = dotenv("ENVIOFINALBA=x\nB=\"$ENVIOFINALBA\"\n");
    assert_eq!(
        parsed.map(|map| map.get("B").cloned()),
        Ok(Some("x".to_string()))
    );
}

// ── validation ─────────────────────────────────────────────────────────────

/// VA1: a Postgres name is a letter or `_`, then up to 62 ASCII letters,
/// digits or `_`: exhaustively over every string of up to three characters
/// from an alphabet with each class, and at the length bound.
#[test]
fn postgres_names_over_a_small_domain() {
    let alphabet = ['a', 'Z', '_', '0', '-', 'é', ' '];
    let mut words = vec![String::new()];
    for _ in 0..3 {
        let longer: Vec<String> = words
            .iter()
            .filter(|word| word.chars().count() == words.last().map_or(0, |w| w.chars().count()))
            .flat_map(|word| alphabet.iter().map(move |c| format!("{word}{c}")))
            .collect();
        words.extend(longer);
    }
    let model = |word: &str| {
        let mut chars = word.chars();
        chars
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
            && word.len() <= 63
    };
    let mismatches: Vec<&String> = words
        .iter()
        .filter(|word| is_valid_postgres_db_name(word) != model(word))
        .collect();
    assert_eq!(
        (
            mismatches,
            is_valid_postgres_db_name(&"a".repeat(63)),
            is_valid_postgres_db_name(&"a".repeat(64)),
        ),
        (vec![], true, false)
    );
}

proptest! {
    /// VA2: a Solana pubkey is base58 of exactly 32 bytes, leading zero
    /// bytes (spelled `1`) included.
    #[test]
    fn pubkeys_are_exactly_32_bytes(bytes in proptest::collection::vec(any::<u8>(), 0..40), zeros in 0usize..3) {
        let mut bytes = bytes;
        for byte in bytes.iter_mut().take(zeros) {
            *byte = 0;
        }
        let encoded = bs58::encode(&bytes).into_string();
        prop_assert_eq!(is_valid_solana_pubkey(&encoded), bytes.len() == 32);
    }

    /// VA3: config.yaml's discriminator check accepts exactly what the
    /// catalog then decodes (`svm_catalog::resolve_yaml_instruction`), so a
    /// validated row never fails later.
    #[test]
    fn discriminator_validation_agrees_with_decoding(text in "(0[xX])?[0-9a-fA-Fg ]{0,6}") {
        prop_assert_eq!(
            validate_svm_discriminator(&text).is_ok(),
            crate::hex::decode_prefixed(&text, "discriminator").is_ok()
        );
    }
}

/// VA4: an enum arg may declare up to the 256 variants a one-byte tag
/// addresses, and no more.
#[test]
fn enum_args_take_at_most_256_variants() {
    let accepted = |count: usize| {
        let variants = (0..count)
            .map(|i| ArgEnumVariant {
                name: format!("V{i}"),
                fields: None,
            })
            .collect();
        validate_svm_args(&[ArgDef {
            name: "mode".to_string(),
            ty: ArgType::Composite(ArgComposite::Enum(variants)),
        }])
        .is_ok()
    };
    assert_eq!(
        (accepted(0), accepted(1), accepted(256), accepted(257)),
        (false, true, true, false)
    );
}

// ── svm_catalog ────────────────────────────────────────────────────────────

const PROGRAM_ID: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

fn anchor_idl(instructions: &Value) -> Value {
    json!({ "address": PROGRAM_ID, "metadata": { "name": "p" }, "instructions": instructions })
}

/// SC1: the catalog holds each name once: the IDL's in its (sorted) order,
/// a row on an IDL name replacing it in place, a new row appended in config
/// order; and `0x` dispatches on everything, as an IDL without a
/// discriminator does.
#[test]
fn catalog_names_are_unique_and_overwrites_stay_in_place() {
    let idl = anchor_idl(&json!([
        { "name": "b", "discriminator": [2], "accounts": [], "args": [] },
        { "name": "a", "discriminator": [1], "accounts": [], "args": [] },
    ]));
    let idl = parse_idl("idl.json", &idl.to_string()).unwrap();
    let program: super::human_config::svm::Program = serde_yaml::from_str(&format!(
        "name: P\nprogram_id: {PROGRAM_ID}\ninstructions:\n  - name: z\n    discriminator: \
         \"0x\"\n  - name: b\n    discriminator: \"0x09\"\n    accounts: [x]\n    args: []\n  \
         - name: c\n    discriminator: \"0x03\"\n"
    ))
    .unwrap();
    let catalog = instruction_catalog(&program, &idl).unwrap();
    let summary: Vec<(String, Option<Vec<u8>>, usize)> = catalog
        .into_iter()
        .map(|(name, resolved)| (name, resolved.discriminator, resolved.accounts.len()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("a".to_string(), Some(vec![1]), 0),
            ("b".to_string(), Some(vec![9]), 1),
            ("z".to_string(), None, 0),
            ("c".to_string(), Some(vec![3]), 0),
        ]
    );
}

// ── svm_idl: anchor and codama ─────────────────────────────────────────────

/// What Anchor (heck) makes of a Rust fn name for a legacy IDL.
fn lower_camel(snake: &str) -> String {
    snake
        .split('_')
        .enumerate()
        .map(|(i, word)| {
            if i == 0 {
                word.to_string()
            } else {
                word.to_string().capitalize()
            }
        })
        .collect()
}

fn anchor_sighash(rust_name: &str) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(format!("global:{rust_name}").as_bytes());
    hasher.finalize()[..8].to_vec()
}

fn legacy_discriminator(rust_name: &str) -> Option<Vec<u8>> {
    let name = lower_camel(rust_name);
    let idl = json!({
        "version": "0.1.0",
        "name": "p",
        "instructions": [{ "name": name, "accounts": [], "args": [] }],
    });
    parse_idl("idl.json", &idl.to_string())
        .ok()?
        .instructions
        .get(&name)
        .map(|ix| ix.discriminator.clone())
}

proptest! {
    /// AN1: a legacy Anchor IDL names each instruction in lowerCamelCase, and
    /// the program dispatches on `sha256("global:<rust fn name>")[..8]`, so
    /// the derived discriminator is the one the program hashed, for Rust fn
    /// names whose words have at least two letters before any digit.
    #[test]
    fn legacy_discriminators_hash_the_rust_name(
        words in proptest::collection::vec("[a-z]{2,4}[0-9]?", 1..4)
    ) {
        let rust_name = words.join("_");
        prop_assert_eq!(legacy_discriminator(&rust_name), Some(anchor_sighash(&rust_name)));
    }
}

/// AN2: the same for a word that is a digit (`deposit_2`) or two one-letter
/// words in a row (`set_x_y`): camel case gives `deposit2` and `setXY`, and
/// `to_snake_case` reads them back as `deposit2` and `set_xy`, so the IDL's
/// instruction gets a discriminator the program never dispatches on.
#[test]
#[ignore = "counterexample: legacy `deposit_2` and `set_x_y` hash `deposit2` and `set_xy`"]
fn legacy_discriminators_hash_names_with_short_words() {
    let names = ["deposit_2", "set_x_y"];
    assert_eq!(
        (
            names.map(|name| to_snake_case(&lower_camel(name))),
            names.map(legacy_discriminator),
        ),
        (
            names.map(str::to_string),
            names.map(|name| Some(anchor_sighash(name)))
        )
    );
}

/// AN3: an instruction's account names are distinct after composite groups
/// are flattened (`qualify`): two spellings that flatten alike cost the
/// instruction, not the program.
#[test]
fn flattened_account_names_are_distinct() {
    let idl = anchor_idl(&json!([
        {
            "name": "clash",
            "discriminator": [1],
            "accounts": [
                { "name": "a", "accounts": [{ "name": "bC" }] },
                { "name": "aB", "accounts": [{ "name": "c" }] },
            ],
            "args": [],
        },
        {
            "name": "fine",
            "discriminator": [2],
            "accounts": [{ "name": "a", "accounts": [{ "name": "b" }] }, { "name": "c" }],
            "args": [],
        },
    ]));
    let idl = parse_idl("idl.json", &idl.to_string()).unwrap();
    let names: Vec<String> = idl.instructions["fine"]
        .accounts
        .iter()
        .map(|account| account.name.clone())
        .collect();
    assert_eq!(
        (
            idl.unusable.contains_key("clash"),
            idl.instructions.contains_key("clash"),
            names
        ),
        (true, false, vec!["aB".to_string(), "c".to_string()])
    );
}

fn codama_idl(instruction: &Value) -> Value {
    json!({
        "kind": "rootNode",
        "program": {
            "kind": "programNode",
            "name": "p",
            "publicKey": PROGRAM_ID,
            "definedTypes": [],
            "instructions": [instruction],
        },
    })
}

fn u8_argument(name: &str) -> Value {
    json!({ "kind": "instructionArgumentNode", "name": name, "type": { "kind": "numberTypeNode", "format": "u8", "endian": "le" } })
}

/// AN4: both IDL dialects refuse an instruction that declares an argument
/// name twice: the decoded args are keyed by name, so one would hide the
/// other. Codama checks (`reject_duplicate_argument_names`); Anchor reads
/// the list as is.
#[test]
#[ignore = "counterexample: an Anchor IDL with args `a: u8, a: u16` stays indexable"]
fn duplicate_argument_names_cost_the_instruction() {
    let anchor = anchor_idl(&json!([{
        "name": "ix",
        "discriminator": [1],
        "accounts": [],
        "args": [{ "name": "a", "type": "u8" }, { "name": "a", "type": "u16" }],
    }]));
    let codama = codama_idl(&json!({
        "kind": "instructionNode",
        "name": "ix",
        "accounts": [],
        "arguments": [u8_argument("a"), u8_argument("a")],
        "discriminators": [],
    }));
    let usable = |idl: &Value| {
        parse_idl("idl.json", &idl.to_string())
            .unwrap()
            .instructions
            .contains_key("ix")
    };
    assert_eq!((usable(&codama), usable(&anchor)), (false, false));
}

fn constant_part(offset: usize, bytes: &[u8]) -> Value {
    json!({
        "kind": "constantDiscriminatorNode",
        "offset": offset,
        "constant": {
            "kind": "constantValueNode",
            "type": { "kind": "bytesTypeNode" },
            "value": { "kind": "bytesValueNode", "data": crate::hex::encode(bytes), "encoding": "base16" },
        },
    })
}

proptest! {
    /// CO1: a Codama discriminator is its parts laid end to end from offset
    /// 0, whatever order the file lists them in; a part that leaves a gap or
    /// overlaps costs the instruction.
    #[test]
    fn codama_discriminator_parts_tile_the_prefix(
        parts in proptest::collection::vec(proptest::collection::vec(any::<u8>(), 1..3), 1..4),
        rotate in 0usize..4,
        shift in prop::option::of((0usize..4, prop::sample::select(vec![-1i64, 1]))),
    ) {
        let mut offset = 0;
        let mut nodes = Vec::new();
        for part in &parts {
            nodes.push((offset, part.clone()));
            offset += part.len();
        }
        let broken = shift.map(|(index, delta)| {
            let index = index % nodes.len();
            (index, delta)
        });
        if let Some((index, delta)) = broken {
            let moved = i64::try_from(nodes[index].0).unwrap() + delta;
            nodes[index].0 = usize::try_from(moved.max(0)).unwrap();
        }
        let changed = broken.is_some_and(|(index, delta)| {
            !(index == 0 && delta < 0)
        });
        let len = nodes.len();
        nodes.rotate_left(rotate % len);
        let instruction = json!({
            "kind": "instructionNode",
            "name": "ix",
            "accounts": [],
            "arguments": [],
            "discriminators": nodes.iter().map(|(offset, bytes)| constant_part(*offset, bytes)).collect::<Vec<_>>(),
        });
        let idl = parse_idl("idl.json", &codama_idl(&instruction).to_string()).unwrap();
        let expected = (!changed).then(|| parts.concat());
        prop_assert_eq!(
            idl.instructions.get("ix").map(|ix| ix.discriminator.clone()),
            expected
        );
    }
}

// ── contract_import::converters ────────────────────────────────────────────

proptest! {
    /// CI1: a contract name is normalized to have no space, `-` or `.`, and
    /// fitting it to its events either keeps it whole or cuts it to a prefix
    /// short enough that `{contract}_{event}` fits a Postgres identifier for
    /// every event.
    #[test]
    fn contract_names_fit_their_entity_names(
        name in "[A-Za-z][A-Za-z0-9 .\\-_]{0,80}",
        events in proptest::collection::vec("[A-Z][a-zA-Z]{0,40}", 0..4),
    ) {
        let normalized = normalize_contract_name(name.clone());
        let fitted = fit_contract_name_to_events(normalized.clone(), &events);
        let longest = events.iter().map(String::len).max().unwrap_or(0);
        let fits = fitted.len() + 1 + longest <= MAX_PG_IDENTIFIER_LENGTH;
        prop_assert_eq!(
            (
                normalized.contains([' ', '-', '.']),
                normalized.chars().count() == name.chars().count(),
                normalize_contract_name(normalized.clone()) == normalized,
                normalized.starts_with(&fitted),
                fitted == normalized || fits,
            ),
            (false, true, true, true, true)
        );
    }
}

// ── rpc_responses ──────────────────────────────────────────────────────────

const CHECKED_BLOCK_FIELDS: [(BlockField, &str); 6] = [
    (BlockField::Hash, "hash"),
    (BlockField::ParentHash, "parentHash"),
    (BlockField::Timestamp, "timestamp"),
    (BlockField::GasUsed, "gasUsed"),
    (BlockField::GasLimit, "gasLimit"),
    (BlockField::Size, "size"),
];

proptest! {
    /// RR1: a block row is the block asked for, and a missing field is
    /// unservable exactly when the user selected it, a bad answer when only
    /// the reorg check needed it, and absent otherwise. `null` reads as
    /// absent.
    #[test]
    fn block_rows_are_the_block_asked_for(
        number in 0u64..4,
        requested in 0u64..4,
        present in any::<u8>(),
        nulled in any::<u8>(),
        selection in any::<u8>(),
        selected in any::<u8>(),
    ) {
        let mut response = json!({ "number": format!("0x{number:x}") });
        for (i, (_, key)) in CHECKED_BLOCK_FIELDS.iter().enumerate() {
            let value = if key.ends_with("ash") {
                json!(format!("0x{}", "11".repeat(32)))
            } else {
                json!("0x1")
            };
            if present & (1 << i) != 0 {
                response[*key] = if nulled & (1 << i) != 0 { Value::Null } else { value };
            }
        }
        let pick = |mask: u8| -> Vec<BlockField> {
            CHECKED_BLOCK_FIELDS
                .iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, (field, _))| *field)
                .collect()
        };
        let selection_fields = pick(selection);
        let selected_fields = pick(selection & selected);
        let missing = |mask: u8| {
            (0..CHECKED_BLOCK_FIELDS.len())
                .any(|i| mask & (1 << i) != 0 && (present & !nulled) & (1 << i) == 0)
        };
        let expected = if number != requested || missing(selection) {
            if number == requested && missing(selection & selected) {
                "unservable"
            } else {
                "malformed"
            }
        } else {
            "ok"
        };
        let observed = match build_block(&response, requested, &selection_fields, &selected_fields) {
            Ok(block) => {
                prop_assert_eq!(block.number, Some(requested));
                "ok"
            }
            Err(ResponseError::Unservable(_)) => "unservable",
            Err(ResponseError::Malformed(_)) => "malformed",
        };
        prop_assert_eq!(observed, expected);
    }

    /// RR2: a transaction row keeps the block number, index and hash of the
    /// log that referenced it, whatever the responses say.
    #[test]
    fn transaction_rows_keep_the_logs_key(
        block in any::<u32>(),
        index in any::<u32>(),
        other_index in any::<u32>(),
        with_receipt in any::<bool>(),
    ) {
        let hash = hypersync_client::format::Hash::from([7u8; 32]);
        let response = json!({
            "hash": format!("0x{}", "22".repeat(32)),
            "transactionIndex": format!("0x{other_index:x}"),
            "gas": "0x5",
        });
        let tx = build_transaction(
            u64::from(block),
            index,
            &hash,
            Some(&response),
            with_receipt.then_some(&response),
            &[TransactionField::Hash, TransactionField::TransactionIndex, TransactionField::Gas],
        )
        .map_err(|error| error.to_string())
        .unwrap();
        prop_assert_eq!(
            (
                tx.block_number.map(u64::from),
                tx.transaction_index.map(u64::from),
                tx.hash,
                tx.gas.is_some(),
            ),
            (Some(u64::from(block)), Some(u64::from(index)), Some(hash), true)
        );
    }
}

// ── borsh_encoder ──────────────────────────────────────────────────────────

/// BE1: an omitted arg takes its type's zero value, and that value decodes
/// (`ArgsSchema::encode`'s doc). An enum with no variants has no zero value,
/// yet `write_default` writes tag 0 for it. An Anchor IDL may declare such an
/// enum (`anchor.rs` reads an absent `variants` as empty), though no Rust
/// program can take one as an argument.
#[test]
#[ignore = "counterexample: an omitted arg of a variantless enum encodes to undecodable bytes"]
fn omitted_args_encode_to_decodable_bytes() {
    let defined = BTreeMap::from([(
        "Never".to_string(),
        hypersync_client_solana::decode::FieldType::Enum(vec![]),
    )]);
    let schema = ArgsSchema::new(
        0,
        &[ArgDef {
            name: "never".to_string(),
            ty: ArgType::Composite(ArgComposite::Defined("Never".to_string())),
        }],
        Arc::new(defined),
    )
    .unwrap();
    let bytes = schema.encode(&Value::Null).unwrap();
    assert!(schema.decode(&bytes).is_some(), "{bytes:?}");
}

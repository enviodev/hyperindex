//! Implicit invariants of config parsing and codegen, each checked from the
//! crate-level API: exhaustively over a small domain where that's feasible,
//! otherwise by proptest against a reference model. Whole configs go through
//! `SystemConfig::parse_yaml`, the entry `envio codegen` and `envio start`
//! share.
//!
//! A counterexample stays as an ignored test naming what it breaks.

use std::collections::HashMap;

use alloy_primitives::keccak256;
use proptest::prelude::*;

use super::abi_compat::{AbiTupleField, AbiType, EventParam, parse_event_signature_to_alloy};
use super::env_interpolation::interpolate_config_variables;
use super::field_types::to_snake_case;
use super::numeric::{Precision, Scale};
use super::system_config::SystemConfig;
use crate::codegen::codegen_templates::ProjectTemplate;
use crate::storage::types::MAX_STORED_BLOCK;
use crate::text_position::{line_and_column, locate};

fn parse(yaml: &str, schema: &str) -> anyhow::Result<SystemConfig> {
    SystemConfig::parse_yaml(yaml, Some(schema), &HashMap::new(), &HashMap::new())
}

// ── text_position ──────────────────────────────────────────────────────────

/// Line and column the way an editor counts them: one line per `\n`, one
/// column per char.
fn line_and_column_model(text: &str, offset: usize) -> (usize, usize) {
    let (mut line, mut column) = (1, 1);
    for (index, ch) in text.char_indices() {
        if index == offset {
            break;
        }
        if ch == '\n' {
            line += 1;
            column = 1;
        } else {
            column += 1;
        }
    }
    (line, column)
}

fn text_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop::sample::select(vec!['a', 'b', ' ', '\n', '\r', 'é', '€', '😀', '"', ':']),
        0..40,
    )
    .prop_map(|chars| chars.into_iter().collect())
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2_000))]

    /// TP1: at every char boundary, including the end, `line_and_column`
    /// agrees with the editor model, multibyte chars and `\r\n` included.
    #[test]
    fn line_and_column_counts_like_an_editor(text in text_strategy()) {
        let boundaries = text.char_indices().map(|(index, _)| index).chain([text.len()]);
        for offset in boundaries {
            prop_assert_eq!(line_and_column(&text, offset), line_and_column_model(&text, offset));
        }
    }

    /// TP2: entries written in order, as the `RawValue`s of one JSON array
    /// are, each resolve to their own position however often one spelling
    /// repeats. Entries share no char with the gaps between them, so a match
    /// can't straddle a gap and the first match after the cursor is the
    /// entry's own start.
    #[test]
    fn locate_resolves_each_entry_to_its_own_position(
        pieces in proptest::collection::vec((entry_strategy(), gap_strategy()), 0..8),
    ) {
        let mut text = String::new();
        let mut expected = Vec::new();
        for (entry, gap) in &pieces {
            text.push_str(gap);
            expected.push(line_and_column_model(&text, text.len()));
            text.push_str(entry);
        }
        let located = locate(&text, pieces.iter().map(|(entry, _)| entry.as_str()));
        prop_assert_eq!(located, expected);
    }
}

fn entry_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop::sample::select(vec!['a', 'b', 'é', '😀', '"', ':']),
        1..4,
    )
    .prop_map(|chars| chars.into_iter().collect())
}

fn gap_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(prop::sample::select(vec![',', ' ', '\n', '\r', '[']), 0..4)
        .prop_map(|chars| chars.into_iter().collect())
}

/// TP3: `locate` searches from the start of the whole file, so an entry is
/// placed at an identical text written before the array it belongs to
/// (`svm_idl/mod.rs:96` passes the whole IDL with only `instructions`).
/// Unreachable in practice: an instruction and a type are never
/// byte-identical, and an ABI file's entries are its first array.
#[test]
#[ignore = "counterexample: an identical text before the array takes the entry's position"]
fn locate_places_an_entry_inside_its_own_array() {
    let json = r#"{"types":[{"name":"a"}],"instructions":[{"name":"a"}]}"#;
    assert_eq!(locate(json, [r#"{"name":"a"}"#]), vec![(1, 41)]);
}

// ── env interpolation ──────────────────────────────────────────────────────

fn env_text_strategy() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop::sample::select(vec![
            "$", "{", "}", "${", ":", "-", ":-", "A", "B", "_", "1", " ", "é", "x",
        ]),
        0..24,
    )
    .prop_map(|parts| parts.concat())
}

/// `A` is set, `E` is set to the empty string, everything else is unset.
fn test_env(name: &str) -> Option<String> {
    match name {
        "A" => Some("${B}".to_string()),
        "E" => Some(String::new()),
        _ => None,
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    /// EI1: any input either interpolates or errors, never panics. In
    /// particular `split`'s `depth -= 1` never underflows (tests build with
    /// overflow checks): every `}` inside an expression closes a `${` that
    /// `find_close` counted, so `split` sees them balanced.
    #[test]
    fn interpolation_never_panics(text in env_text_strategy()) {
        let _ = interpolate_config_variables(text, test_env);
    }

    /// EI2: text without `${` comes back unchanged.
    #[test]
    fn interpolation_is_identity_without_an_expression(
        text in proptest::collection::vec(
            // `{` only ever follows `x`, so no `${` can form.
            prop::sample::select(vec!["$", "x{", "}", ":", "-", ":-", "A", "_", " ", "é"]),
            0..24,
        )
        .prop_map(|parts| parts.concat()),
    ) {
        prop_assert_eq!(interpolate_config_variables(text.clone(), test_env).ok(), Some(text));
    }
}

/// EI3: one pass: a value is pasted verbatim, never interpolated again, and a
/// default is evaluated only when used, so a variable only an unused default
/// names is never reported missing.
#[test]
fn interpolation_is_one_pass_and_defaults_are_lazy() {
    let cases = [
        "${A}",
        "${A:-${MISSING}}",
        "${A-${MISSING}}",
        "${E:-fallback}",
        "${E-fallback}",
        "${MISSING-${E:-deep}}",
        "${MISSING}",
    ];
    let observed: Vec<Option<String>> = cases
        .iter()
        .map(|case| interpolate_config_variables((*case).to_string(), test_env).ok())
        .collect();
    assert_eq!(
        observed,
        vec![
            Some("${B}".to_string()),
            Some("${B}".to_string()),
            Some("${B}".to_string()),
            Some("fallback".to_string()),
            Some(String::new()),
            Some("deep".to_string()),
            None,
        ]
    );
}

// ── numeric ────────────────────────────────────────────────────────────────

/// N1: `@config` precision is accepted exactly on 1..=1000 and scale on
/// 0..=1000, and what is accepted reads back and prints as written, so the
/// `NUMERIC(p, s)` storage writes is the one the schema asked for.
#[test]
fn numeric_bounds_are_exactly_the_documented_range() {
    let values = (-5..=1005).chain([
        i64::MIN,
        i64::from(u16::MAX),
        i64::from(u16::MAX) + 1,
        i64::MAX,
    ]);
    let mismatches: Vec<i64> = values
        .filter(|&value| {
            let precision = Precision::from_directive(value)
                .ok()
                .map(|p| (i64::from(p.get()), p.to_string()));
            let scale = Scale::from_directive(value)
                .ok()
                .map(|s| (i64::from(s.get()), s.to_string()));
            let written = (value, value.to_string());
            precision != (1..=1000).contains(&value).then(|| written.clone())
                || scale != (0..=1000).contains(&value).then_some(written)
        })
        .collect();
    assert_eq!(mismatches, Vec::<i64>::new());
}

// ── column names ───────────────────────────────────────────────────────────

proptest! {
    #![proptest_config(ProptestConfig::with_cases(20_000))]

    /// SC1: snake_case is idempotent, never empty for a non-empty name, and
    /// keeps every alphanumeric char in order (lowercased): converting twice,
    /// as a name that already is snake_case is, changes nothing.
    #[test]
    fn snake_case_is_idempotent_and_keeps_the_letters(
        name in "[a-zA-Z_][a-zA-Z0-9_]{0,12}",
    ) {
        let once = to_snake_case(&name);
        let letters = |s: &str| {
            s.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase()
        };
        prop_assert_eq!(
            (to_snake_case(&once), once.is_empty(), letters(&once)),
            (once, false, letters(&name))
        );
    }
}

const PER_CHAIN_SNAKE_CASE_YAML: &str = "name: x\ndisable_default_cross_chain: true\nstorage:\n  \
     postgres:\n    column_name_format: snake_case\nchains:\n  - id: 1\n    rpc: \
     https://rpc.example.test\n    start_block: 0\n";

/// CN1 (holds): two fields that snake_case onto one column are refused.
#[test]
fn two_fields_on_one_snake_case_column_are_refused() {
    let schema = "type Token { id: ID!\n tokenId: BigInt!\n token_id: BigInt! }";
    assert!(parse(PER_CHAIN_SNAKE_CASE_YAML, schema).is_err());
}

/// CN2: a per-chain entity's appended chain column is a column like any
/// other, so no field may land on its storage name either. The reserved-name
/// check compares the GraphQL name only (`system_config.rs:888`) and the
/// collision check walks the declared fields only (`system_config.rs:565`),
/// so a field whose *column* is `chain_id` gets through.
#[test]
#[ignore = "counterexample: a field that snake_cases to `chain_id` collides with the appended chain column"]
fn no_field_takes_the_appended_chain_column() {
    let scalar = "type Pool { id: ID!\n chainID: Int! }";
    let relation = "type Chain { id: ID! }\ntype Pool { id: ID!\n chain: Chain! }";
    assert_eq!(
        (
            parse(PER_CHAIN_SNAKE_CASE_YAML, scalar).is_err(),
            parse(PER_CHAIN_SNAKE_CASE_YAML, relation).is_err(),
        ),
        (true, true)
    );
}

// ── block bounds ───────────────────────────────────────────────────────────

fn evm_yaml(chain_blocks: &str, contract_start_block: Option<u64>) -> String {
    let contract_start_block = contract_start_block.map_or(String::new(), |block| {
        format!("        start_block: {block}\n")
    });
    format!(
        "name: x\nchains:\n  - id: 1\n    rpc: https://rpc.example.test\n{chain_blocks}    \
         contracts:\n      - name: Token\n        address: \
         \"0x0000000000000000000000000000000000000001\"\n{contract_start_block}        events:\n          \
         - event: Transfer(address indexed from, address indexed to, uint256 value)\n"
    )
}

fn fuel_yaml(chain_blocks: &str) -> String {
    format!("name: x\necosystem: fuel\nchains:\n  - id: 0\n{chain_blocks}")
}

fn svm_yaml(chain_blocks: &str) -> String {
    format!(
        "name: x\necosystem: svm\nchains:\n  - id: solana\n    rpc: \
         https://api.mainnet-beta.solana.com\n{chain_blocks}"
    )
}

const SCHEMA: &str = "type A { id: ID! }";

/// The highest block storage keeps, and the first past it.
fn storage_bound() -> [u64; 2] {
    let max = u64::try_from(MAX_STORED_BLOCK).expect("positive");
    [max, max + 1]
}

/// B1: every ecosystem refuses a chain start or end block past
/// `MAX_STORED_BLOCK` (= i32::MAX), which storage's 32-bit block columns and
/// `startup.rs:298` rely on, and accepts the bound itself.
#[test]
fn chain_blocks_past_storage_are_refused_on_every_ecosystem() {
    let accepted = |yaml: String| parse(&yaml, SCHEMA).is_ok();
    let [max, past] = storage_bound();
    let observed: Vec<[bool; 2]> = [max, past]
        .into_iter()
        .map(|block| {
            let start = format!("    start_block: {block}\n");
            let end = format!("    start_block: 0\n    end_block: {block}\n");
            let start_slot = format!("    start_slot: {block}\n");
            let end_slot = format!("    start_slot: 0\n    end_slot: {block}\n");
            [
                accepted(evm_yaml(&start, None)) && accepted(fuel_yaml(&start)),
                accepted(evm_yaml(&end, None))
                    && accepted(fuel_yaml(&end))
                    && accepted(svm_yaml(&start_slot))
                    && accepted(svm_yaml(&end_slot)),
            ]
        })
        .collect();
    assert_eq!(observed, vec![[true, true], [false, false]]);
}

/// B2: a contract's own start_block is a configured block too, but
/// `validate_blocks_fit_storage` is given the chain's two only
/// (`validation.rs:228`); the contract's reaches the runtime through
/// `indexer/config.rs:543` unchecked against `MAX_STORED_BLOCK`.
#[test]
#[ignore = "counterexample: a contract start_block past i32::MAX is accepted"]
fn contract_start_block_past_storage_is_refused() {
    let [max, past] = storage_bound();
    let accepted = |block| parse(&evm_yaml("    start_block: 0\n", Some(block)), SCHEMA).is_ok();
    assert_eq!((accepted(max), accepted(past)), (true, false));
}

/// B3 (holds on EVM): an end block below the start block is refused.
#[test]
fn evm_end_block_below_start_block_is_refused() {
    let accepted = |start: u64, end: u64| {
        parse(
            &evm_yaml(
                &format!("    start_block: {start}\n    end_block: {end}\n"),
                None,
            ),
            SCHEMA,
        )
        .is_ok()
    };
    assert_eq!((accepted(10, 9), accepted(10, 10)), (false, true));
}

/// B4: the same rule on Fuel and SVM. Only `human_config::evm::Chain` has
/// `validate_endblock_lte_startblock` (`validation.rs:250`); the Fuel and SVM
/// validators (`validation.rs:221`, `:457`) never compare the two.
#[test]
#[ignore = "counterexample: Fuel and SVM accept an end block below the start block"]
fn fuel_and_svm_end_block_below_start_block_is_refused() {
    let fuel = parse(
        &fuel_yaml("    start_block: 10\n    end_block: 9\n"),
        SCHEMA,
    )
    .is_ok();
    let svm = parse(&svm_yaml("    start_slot: 10\n    end_slot: 9\n"), SCHEMA).is_ok();
    assert_eq!((fuel, svm), (false, false));
}

// ── event signatures ───────────────────────────────────────────────────────

fn leaf_strategy() -> impl Strategy<Value = AbiType> {
    prop_oneof![
        Just(AbiType::Bool),
        Just(AbiType::Address),
        Just(AbiType::String),
        Just(AbiType::Bytes),
        (1usize..=32).prop_map(|n| AbiType::Uint(n * 8)),
        (1usize..=32).prop_map(|n| AbiType::Int(n * 8)),
        (1usize..=32).prop_map(AbiType::FixedBytes),
    ]
}

fn name_strategy() -> impl Strategy<Value = Option<String>> {
    prop::option::of(prop::sample::select(vec![
        "a", "b_1", "$c", "Value", "indexedX",
    ]))
    .prop_map(|name| name.map(str::to_string))
}

fn abi_type_strategy() -> impl Strategy<Value = AbiType> {
    leaf_strategy().prop_recursive(3, 12, 3, |inner| {
        prop_oneof![
            inner.clone().prop_map(|t| AbiType::Array(Box::new(t))),
            (inner.clone(), 1usize..4).prop_map(|(t, n)| AbiType::FixedArray(Box::new(t), n)),
            proptest::collection::vec((name_strategy(), inner), 1..4).prop_map(|fields| {
                AbiType::Tuple(
                    fields
                        .into_iter()
                        .map(|(name, kind)| AbiTupleField { name, kind })
                        .collect(),
                )
            }),
        ]
    })
}

/// The type as a user writes it in config.yaml, component names included.
fn human_type(ty: &AbiType) -> String {
    match ty {
        AbiType::Bool => "bool".to_string(),
        AbiType::Address => "address".to_string(),
        AbiType::String => "string".to_string(),
        AbiType::Bytes => "bytes".to_string(),
        AbiType::Function => "function".to_string(),
        AbiType::Uint(n) => format!("uint{n}"),
        AbiType::Int(n) => format!("int{n}"),
        AbiType::FixedBytes(n) => format!("bytes{n}"),
        AbiType::Array(inner) => format!("{}[]", human_type(inner)),
        AbiType::FixedArray(inner, n) => format!("{}[{n}]", human_type(inner)),
        AbiType::Tuple(fields) => {
            let fields: Vec<String> = fields
                .iter()
                .map(|field| match &field.name {
                    Some(name) => format!("{} {name}", human_type(&field.kind)),
                    None => human_type(&field.kind),
                })
                .collect();
            format!("({})", fields.join(", "))
        }
    }
}

fn params_strategy() -> impl Strategy<Value = Vec<EventParam>> {
    proptest::collection::vec((abi_type_strategy(), any::<bool>(), name_strategy()), 0..4).prop_map(
        |params| {
            params
                .into_iter()
                .map(|(kind, indexed, name)| EventParam {
                    name: name.unwrap_or_default(),
                    kind,
                    indexed,
                })
                .collect()
        },
    )
}

fn human_signature(name: &str, params: &[EventParam]) -> String {
    let params: Vec<String> = params
        .iter()
        .map(|param| {
            let mut written = human_type(&param.kind);
            if param.indexed {
                written.push_str(" indexed");
            }
            if !param.name.is_empty() {
                written.push(' ');
                written.push_str(&param.name);
            }
            written
        })
        .collect();
    format!("event {name}({})", params.join(", "))
}

/// The canonical type Solidity hashes: full widths, tuples as `(a,b)` with
/// no trailing comma, no names.
fn canonical_type(ty: &AbiType) -> String {
    match ty {
        AbiType::Array(inner) => format!("{}[]", canonical_type(inner)),
        AbiType::FixedArray(inner, n) => format!("{}[{n}]", canonical_type(inner)),
        AbiType::Tuple(fields) => {
            let fields: Vec<String> = fields.iter().map(|f| canonical_type(&f.kind)).collect();
            format!("({})", fields.join(","))
        }
        leaf @ (AbiType::Bool
        | AbiType::Uint(_)
        | AbiType::Int(_)
        | AbiType::Address
        | AbiType::String
        | AbiType::Bytes
        | AbiType::FixedBytes(_)
        | AbiType::Function) => human_type(leaf),
    }
}

/// The preimage the EVM hashes into topic0.
fn canonical_signature(name: &str, params: &[EventParam]) -> String {
    let types: Vec<String> = params.iter().map(|p| canonical_type(&p.kind)).collect();
    format!("{name}({})", types.join(","))
}

/// Parses a written signature the way `get_abi_event` does, returning the
/// params as codegen reads them and the topic0 the indexer filters on.
fn parse_signature(signature: &str) -> anyhow::Result<(Vec<EventParam>, String)> {
    let event = parse_event_signature_to_alloy(signature)?;
    let params = event
        .inputs
        .iter()
        .map(EventParam::try_from_alloy)
        .collect::<anyhow::Result<_>>()?;
    Ok((params, event.selector().to_string()))
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5_000))]

    /// ES1: printing a param list the way config.yaml writes it and parsing it
    /// back gives the same types, component names, `indexed` flags and names,
    /// and the selector is keccak256 of the canonical signature the decoder
    /// reads the same params with.
    #[test]
    fn event_signature_round_trips_and_selects_the_canonical_topic(
        params in params_strategy(),
    ) {
        let (parsed, selector) = parse_signature(&human_signature("Ev", &params))
            .map_err(|err| TestCaseError::fail(err.to_string()))?;
        let expected_selector = keccak256(canonical_signature("Ev", &params)).to_string();
        prop_assert_eq!((parsed, selector), (params, expected_selector));
    }
}

/// ES2: the selector is keccak256 of the *canonical* signature for every way
/// config.yaml can spell a type. alloy's `Event::selector` hashes each
/// param's `ty` as written (`alloy-json-abi` `selector_type_raw`), and
/// `sig_parser` keeps the leaf as written (`abi_compat.rs:331`), so the alias
/// `uint` hashes as `uint`, not `uint256`, while the decoder reads the
/// canonical type. An empty tuple hashes as `tuple`, not `()`.
#[test]
#[ignore = "counterexample: an aliased type (uint, int) or an empty tuple gives the wrong topic0"]
fn selector_hashes_the_canonical_signature_for_every_spelling() {
    let selectors = |signature: &str| -> (String, String) {
        let (params, selector) = parse_signature(signature).unwrap();
        (
            selector,
            keccak256(canonical_signature("Transfer", &params)).to_string(),
        )
    };
    let observed: Vec<bool> = [
        "event Transfer(address indexed from, address indexed to, uint value)",
        "event Transfer(int value)",
        "event Transfer((uint a, bool b) value)",
        "event Transfer(uint[] values)",
        "event Transfer(() value)",
    ]
    .into_iter()
    .map(|signature| {
        let (selector, canonical) = selectors(signature);
        selector == canonical
    })
    .collect();
    assert_eq!(observed, vec![true; 5]);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(5_000))]

    /// ES3: the `abi_type` string the public config hands the runtime parses
    /// back, with alloy's `DynSolType::parse` that `chain_buffer/decode/evm.rs:76`
    /// uses, to the type it was printed from.
    #[test]
    fn abi_type_string_parses_back_to_its_type(ty in abi_type_strategy()) {
        let printed = ty.to_signature_string();
        prop_assert_eq!(
            alloy_dyn_abi::DynSolType::parse(&printed).ok(),
            Some(ty.to_dyn_sol_type())
        );
    }
}

/// ES4: `to_signature_string` documents itself as the canonical Solidity
/// signature (`abi_compat.rs:158`), but alloy's `Display` writes a
/// one-element tuple as `(bool,)`. Every consumer of the string accepts that
/// spelling (ES3 for the Rust decoder; `splitTupleComponents` in
/// `EventConfigBuilder.res` drops the empty tail), and no selector is hashed
/// from it, so it is unreachable as a bug.
#[test]
#[ignore = "counterexample: a one-element tuple prints as `(bool,)`, not the canonical `(bool)`"]
fn signature_string_is_canonical() {
    let one_tuple = AbiType::Tuple(vec![AbiTupleField {
        name: None,
        kind: AbiType::Bool,
    }]);
    assert_eq!(one_tuple.to_signature_string(), "(bool)");
}

// ── codegen ────────────────────────────────────────────────────────────────

const RICH_SCHEMA: &str = "enum Kind { A B C }\ntype User { id: ID!\n kind: Kind!\n tokens: \
     [Token!]! @derivedFrom(field: \"owner\") }\ntype Token { id: ID!\n owner: User!\n amount: \
     BigInt! @index\n price: BigDecimal\n data: Bytes }\ntype Swap { id: ID!\n at: Timestamp! }";

fn rich_yaml() -> String {
    let chain = |id: u8| {
        let contract = |name: &str, address: u8| {
            format!(
                "      - name: {name}\n        address: \"0x{:040x}\"\n",
                u16::from(id) * 16 + u16::from(address)
            )
        };
        format!(
            "  - id: {id}\n    rpc: https://rpc.example.test\n    start_block: 0\n    \
             contracts:\n{}{}{}",
            contract("Zeta", 1),
            contract("Alpha", 2),
            contract("Mid", 3),
        )
    };
    let global = |name: &str| {
        format!(
            "  - name: {name}\n    events:\n      - event: Transfer(address indexed from, address \
             indexed to, uint256 value)\n      - event: Approval(address indexed owner, address \
             indexed spender, uint256 value)\n      - event: Swap((address a, uint256 b)[] legs, \
             bytes32 indexed id)\n"
        )
    };
    format!(
        "name: x\ncontracts:\n{}{}{}chains:\n{}{}",
        global("Zeta"),
        global("Alpha"),
        global("Mid"),
        chain(1),
        chain(10),
    )
}

/// CG1: codegen is deterministic: parsing the same config again (every
/// `HashMap` then gets a fresh random seed) gives byte-identical `types.d.ts`
/// and public config JSON.
#[test]
fn codegen_is_byte_identical_across_runs() {
    let generate = || {
        let config = parse(&rich_yaml(), RICH_SCHEMA).unwrap();
        (
            ProjectTemplate::from_config(&config)
                .unwrap()
                .indexer_types_dts()
                .to_string(),
            config.to_public_config_json().unwrap(),
        )
    };
    let first = generate();
    let differing = (0..16).filter(|_| generate() != first).count();
    assert_eq!(differing, 0);
}

/// CG2: `abi_to_type_ident` treats a `function` param and a zero-component
/// tuple as unreachable (`event_parsing.rs:18`, `type_schema.rs:217`), but
/// config parsing lets both through, so codegen panics instead of reporting
/// the config.
#[test]
#[ignore = "counterexample: a `function` param or an empty tuple panics codegen"]
fn codegen_reports_rather_than_panics_on_any_parsed_event() {
    let outcome = |event: &str| {
        let yaml = evm_yaml("    start_block: 0\n", None).replace(
            "Transfer(address indexed from, address indexed to, uint256 value)",
            event,
        );
        std::panic::catch_unwind(|| {
            parse(&yaml, SCHEMA)
                .and_then(|config| ProjectTemplate::from_config(&config).map(|_| ()))
        })
        .is_ok()
    };
    assert_eq!(
        (outcome("Foo(function f)"), outcome("Foo(() empty)")),
        (true, true)
    );
}

/// CG3: event params become keys of one generated record, so they must be
/// unique; an unnamed param is called `_<index>` (`system_config.rs:2310`),
/// which a named one can already be.
#[test]
#[ignore = "counterexample: `Foo(uint256 _1, uint256)` gives two params named `_1`"]
fn event_param_keys_are_unique() {
    let yaml = evm_yaml("    start_block: 0\n", None).replace(
        "Transfer(address indexed from, address indexed to, uint256 value)",
        "Foo(uint256 _1, uint256)",
    );
    assert!(parse(&yaml, SCHEMA).is_err());
}

//! Final-wave invariants of the contract-import templates: the entity fields
//! one event gets are distinctly named, and the handler's JSON conversion of
//! a tuple param turns every bigint into its decimal string and nothing else.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use super::AutoSchemaHandlerTemplate;
use super::json_value;
use crate::config_parsing::system_config::SystemConfig;
use crate::project_paths::ParsedProjectPaths;
use crate::type_schema::{RecordField, TypeIdent};

/// The schema contract import writes for one contract with `events`, given
/// as signatures, parsed the way `envio init` parses its own config.
fn imported_schema(events: &[&str]) -> String {
    let project = tempfile::tempdir().unwrap();
    let mut config = String::from(
        "name: final-a\nschema: schema.graphql\nchains:\n  - id: 1\n    start_block: 0\n    \
         contracts:\n      - name: Token\n        address: \
         \"0x2E645469f354BB4F5c8a05B3b30A929361cf77eC\"\n        events:\n",
    );
    for event in events {
        writeln!(config, "          - event: {event}").unwrap();
    }
    std::fs::write(project.path().join("config.yaml"), config).unwrap();
    std::fs::write(
        project.path().join("schema.graphql"),
        "type Unused {\n  id: ID!\n}\n",
    )
    .unwrap();
    let paths = ParsedProjectPaths::new(project.path().to_str().unwrap(), "config.yaml").unwrap();
    let config = SystemConfig::parse_from_project_files(&paths).expect("the config parses");
    AutoSchemaHandlerTemplate::try_from(config, None)
        .expect("the events import")
        .render_schema_graphql()
}

/// Each type's field names that appear more than once.
fn repeated_fields(schema: &str) -> Vec<String> {
    let mut repeated = Vec::new();
    for block in schema.split("type ").skip(1) {
        let mut seen = BTreeSet::new();
        for line in block.lines().skip(1) {
            if let Some((name, _)) = line.trim().split_once(':')
                && !seen.insert(name.to_string())
            {
                repeated.push(name.to_string());
            }
        }
    }
    repeated
}

/// C1: an event's entity gets one field per param besides `id`, each named
/// distinctly, for unnamed params, a param named `id`, tuples and arrays.
#[test]
fn imported_entity_fields_are_distinct() {
    let schema = imported_schema(&[
        "Transfer(address indexed from, address indexed to, uint256 value)",
        "Unnamed(address, uint256, bool)",
        "WithId(uint256 id, string name)",
        "Nested((uint256 a, bool b) pair, (uint128 x)[] list)",
    ]);
    let fields_per_type: Vec<usize> = schema
        .split("type ")
        .skip(1)
        .map(|block| block.lines().filter(|line| line.contains(':')).count())
        .collect();
    assert_eq!(
        (repeated_fields(&schema), fields_per_type),
        (Vec::<String>::new(), vec![4, 4, 3, 3])
    );
}

/// C1 (counterexample): a param named `Id` is uncapitalized into a second
/// `id` field; the rename to `event_id` only looks for `id`.
#[test]
#[ignore = "counterexample: event `E(uint256 Id)` gets two `id` fields"]
fn capitalized_id_param_gets_its_own_field() {
    assert_eq!(
        repeated_fields(&imported_schema(&["E(uint256 Id)"])),
        Vec::<String>::new()
    );
}

/// C1 (counterexample): `id` is renamed to `event_id` even when the event
/// already has a param of that name.
#[test]
#[ignore = "counterexample: event `E(uint256 id, uint256 event_id)` gets two `event_id` fields"]
fn renamed_id_param_does_not_collide() {
    assert_eq!(
        repeated_fields(&imported_schema(&["E(uint256 id, uint256 event_id)"])),
        Vec::<String>::new()
    );
}

// ── C2: json_value ───────────────────────────────────────────────────────

/// Every type of up to two levels of arrays and records over a bigint, a
/// bool and an int, records keyed by name or by position.
fn param_types() -> Vec<TypeIdent> {
    let leaves = vec![TypeIdent::BigInt, TypeIdent::Bool, TypeIdent::Int];
    let mut types = leaves.clone();
    let mut level = leaves.clone();
    for _ in 0..2 {
        let mut next = Vec::new();
        for inner in &level {
            next.push(TypeIdent::Array(Box::new(inner.clone())));
            for other in &leaves {
                next.push(TypeIdent::Record(vec![
                    RecordField::new("amount".to_string(), inner.clone()),
                    RecordField::new("flag".to_string(), other.clone()),
                ]));
                next.push(TypeIdent::Record(vec![
                    RecordField::new("0".to_string(), other.clone()),
                    RecordField::new("1".to_string(), inner.clone()),
                ]));
            }
        }
        types.extend(next.iter().cloned());
        level = next;
    }
    types
}

/// A decoded value of `type_ident` as JavaScript, and as the JSON the entity
/// field should hold.
#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "`param_types` generates only the types matched here"
)]
fn sample(type_ident: &TypeIdent) -> (String, String) {
    match type_ident {
        TypeIdent::BigInt => (
            "123456789012345678901n".into(),
            "\"123456789012345678901\"".into(),
        ),
        TypeIdent::Bool => ("true".into(), "true".into()),
        TypeIdent::Int => ("7".into(), "7".into()),
        TypeIdent::Array(inner) => {
            let (js, json) = sample(inner);
            (format!("[{js}, {js}]"), format!("[{json},{json}]"))
        }
        TypeIdent::Record(fields) => {
            let (js, json): (Vec<String>, Vec<String>) = fields
                .iter()
                .map(|field| {
                    let (js, json) = sample(&field.type_ident);
                    (
                        format!("{}: {js}", field.name),
                        format!("\"{}\":{json}", field.name),
                    )
                })
                .unzip();
            (
                format!("{{{}}}", js.join(", ")),
                format!("{{{}}}", json.join(",")),
            )
        }
        other => unreachable!("not generated: {other:?}"),
    }
}

/// C2: for every generated type, the handler's conversion of a decoded value
/// serializes to the value with each bigint as its decimal string (so
/// `JSON.stringify` never meets a bigint), and the test's expected default
/// is the conversion of the param's default value.
#[test]
fn json_conversion_stringifies_exactly_the_bigints() {
    let types = param_types();
    let mut script = String::from(
        "const bad = []; const check = (i, f) => { try { if (!f()) bad.push(i); } catch (e) \
         { bad.push(i + ': ' + e.message); } };\n",
    );
    for (i, type_ident) in types.iter().enumerate() {
        let (value, expected) = sample(type_ident);
        let converted = json_value::typescript(type_ident, "v", "");
        let default = type_ident.get_default_value_typescript();
        let expected_default = json_value::typescript_default(type_ident, "");
        writeln!(
            script,
            "check({i}, () => JSON.stringify((v => ({converted}))({value})) === {expected:?});\n\
             check('{i} default', () => JSON.stringify((v => ({converted}))({default})) === \
             JSON.stringify({expected_default}));"
        )
        .unwrap();
    }
    script.push_str("console.log(JSON.stringify(bad));\n");
    let output = std::process::Command::new("node")
        .arg("-e")
        .arg(&script)
        .output()
        .expect("node runs the generated code, as the project's tests do");
    assert_eq!(
        (
            String::from_utf8_lossy(&output.stdout).trim().to_string(),
            String::from_utf8_lossy(&output.stderr).to_string(),
            types.len() > 100,
        ),
        ("[]".to_string(), String::new(), true)
    );
}

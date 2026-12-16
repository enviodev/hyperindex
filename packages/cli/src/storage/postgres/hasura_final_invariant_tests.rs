//! Final pass (D) over the Hasura metadata: every request `operations` builds
//! for a schema names tables and columns that exist, each table once. See
//! `storage/final_d_invariant_tests.rs` for the rest of the audit.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_json::Value;

use super::operations;
use crate::config_parsing::indexer_env::HasuraEnv;
use crate::config_parsing::system_config::SystemConfig;
use crate::storage::schema::Schema;

fn settings() -> HasuraEnv {
    HasuraEnv {
        enabled: true,
        response_limit: Some(5),
        graphql_endpoint: "http://hasura/v1/metadata".to_string(),
        url: "http://hasura".to_string(),
        role: "admin".to_string(),
        secret: "secret".to_string(),
        aggregate_entities: vec!["Token".to_string()],
    }
}

fn schema_of(yaml_extra: &str, graphql: &str) -> Schema {
    let config = SystemConfig::parse_yaml(
        &format!("name: hasura\n{yaml_extra}chains:\n  - id: 1\n    start_block: 0\n"),
        Some(graphql),
        &HashMap::new(),
        &HashMap::new(),
    )
    .unwrap();
    Schema::from_system_config(&config).unwrap()
}

/// Every way a metadata request can name something that isn't there, or
/// name it twice, for `schema`; empty when there is none.
fn violations(schema: &Schema) -> Vec<String> {
    let operations = operations(schema, "public", &settings());
    let mut problems = Vec::new();
    let mut tracked = BTreeMap::<String, usize>::new();
    for name in &operations.table_names {
        *tracked.entry(name.clone()).or_default() += 1;
    }
    for (name, count) in &tracked {
        if *count > 1 {
            problems.push(format!("`{name}` is tracked {count} times"));
        }
    }
    let track_tables = operations.track["args"]["tables"]
        .as_array()
        .unwrap()
        .iter()
        .map(|table| table["table"]["name"].as_str().unwrap().to_string())
        .collect::<Vec<_>>();
    if track_tables != operations.table_names {
        problems.push("the track request and its log name different tables".to_string());
    }
    let permitted = operations
        .permissions
        .iter()
        .map(|permission| {
            permission["args"]["table"]["name"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect::<Vec<_>>();
    if permitted != operations.table_names {
        problems.push("permissions are not one per tracked table".to_string());
    }
    let columns_of = |table: &str| -> Option<BTreeSet<String>> {
        schema
            .entities
            .iter()
            .find(|entity| entity.name == table)
            .map(|entity| {
                entity
                    .fields
                    .iter()
                    .map(|field| field.pg_column.clone())
                    .chain(entity.chain_id.iter().map(|chain| chain.pg_column.clone()))
                    .collect()
            })
    };
    // What the API calls each table's fields: a column's custom name or its
    // own, then each relationship's.
    let mut api_names = BTreeMap::<String, Vec<String>>::new();
    for table in operations.track["args"]["tables"].as_array().unwrap() {
        let name = table["table"]["name"].as_str().unwrap();
        let Some(columns) = columns_of(name) else {
            continue;
        };
        let config = table["configuration"]["column_config"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        for key in config.keys() {
            if !columns.contains(key) {
                problems.push(format!(
                    "`{name}` configures `{key}`, which it has no column for"
                ));
            }
        }
        api_names.insert(
            name.to_string(),
            columns
                .iter()
                .map(|column| {
                    config
                        .get(column)
                        .and_then(|column| column["custom_name"].as_str())
                        .unwrap_or(column)
                        .to_string()
                })
                .collect(),
        );
    }
    for relationship in &operations.relationships {
        let args = &relationship["args"];
        let table = args["table"]["name"].as_str().unwrap();
        let remote = args["using"]["manual_configuration"]["remote_table"]["name"]
            .as_str()
            .unwrap();
        for side in [table, remote] {
            if !tracked.contains_key(side) {
                problems.push(format!(
                    "a relationship names `{side}`, which is not tracked"
                ));
            }
        }
        let mapping = args["using"]["manual_configuration"]["column_mapping"]
            .as_object()
            .unwrap();
        let (own, theirs) = (
            columns_of(table).unwrap_or_default(),
            columns_of(remote).unwrap_or_default(),
        );
        for (from, to) in mapping {
            if !own.contains(from) || !theirs.contains(to.as_str().unwrap()) {
                problems.push(format!(
                    "`{table}` maps `{from}` to `{remote}`.`{to}`, which is not a column pair"
                ));
            }
        }
        api_names
            .entry(table.to_string())
            .or_default()
            .push(args["name"].as_str().unwrap().to_string());
    }
    for (table, names) in api_names {
        let distinct = names.iter().collect::<BTreeSet<_>>();
        if distinct.len() != names.len() {
            problems.push(format!(
                "`{table}` has two API fields of one name: {names:?}"
            ));
        }
    }
    let _: &Value = &operations.reload;
    problems
}

/// HA1: for schemas covering references, derived fields (every list
/// spelling), per-chain entities on both sides of a reference, `@internal`,
/// renamed columns and descriptions: each table is tracked and permitted once,
/// every relationship joins tracked tables on real columns, and no table's API
/// fields share a name.
#[test]
fn ha1_every_tracked_table_and_relationship_names_what_exists_once() {
    let base = "type Token @index(fields: [\"owner\", \"amount\"]) {
  id: ID!
  \"\"\"who holds it\"\"\"
  owner: Account!
  amount: BigInt!
  tokenId: Int!
  createdAt: Timestamp
}
\"\"\"a holder\"\"\"
type Account {
  id: ID!
  tokens: [Token!]! @derivedFrom(field: \"owner\")
  alias: [Token] @derivedFrom(field: \"owner\")
  best: Token
}
type Secret @internal {
  id: ID!
  account: Account!
}";
    let cases = [
        ("", base),
        (
            "storage:\n  postgres:\n    column_name_format: snake_case\n",
            base,
        ),
        ("disable_default_cross_chain: true\n", base),
    ];
    let found = cases
        .iter()
        .map(|(yaml, graphql)| violations(&schema_of(yaml, graphql)))
        .collect::<Vec<_>>();
    assert_eq!(found, vec![Vec::<String>::new(); cases.len()]);
}

/// HA1 (counterexample, reachable): an entity may take the name of a table
/// the indexer tracks for itself, which then goes to Hasura twice.
#[test]
#[ignore = "counterexample: an entity named `raw_events`, `_meta` or `chain_metadata` is tracked \
            twice in one pg_track_tables request"]
fn ha1_an_entity_named_like_an_internal_table_is_tracked_once() {
    let found = ["raw_events", "_meta", "chain_metadata"]
        .map(|name| violations(&schema_of("", &format!("type {name} {{ id: ID! }}"))));
    assert_eq!(found, [Vec::<String>::new(), Vec::new(), Vec::new()]);
}

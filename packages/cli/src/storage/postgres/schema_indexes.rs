//! The indexes an entity schema promises, on the tables Postgres keeps them
//! on.

use std::collections::{BTreeSet, HashSet};

use super::index_definition::{BTREE, IndexColumn, IndexDefinition};
use crate::config_parsing::entity_parsing::{IndexLiteral, IndexOperator};
use crate::storage::schema::{Direction, Entity, IndexCondition, Schema};

fn single(table_name: &str, column: &str) -> IndexDefinition {
    IndexDefinition {
        table_name: table_name.to_string(),
        columns: vec![IndexColumn {
            name: column.to_string(),
            direction: Direction::Asc,
        }],
        include: Vec::new(),
        predicate: None,
        method: BTREE.to_string(),
    }
}

/// The escape form whenever the text holds a backslash, so the literal reads
/// the same whatever `standard_conforming_strings` is set to.
fn text_literal(text: &str) -> String {
    let quoted = text.replace('\'', "''");
    if quoted.contains('\\') {
        format!("E'{}'", quoted.replace('\\', "\\\\"))
    } else {
        format!("'{quoted}'")
    }
}

fn literal(value: &IndexLiteral) -> String {
    match value {
        IndexLiteral::Boolean(value) => value.to_string(),
        // Config parsing let through digits, a sign and a decimal point only.
        IndexLiteral::Number(digits) => digits.clone(),
        IndexLiteral::Text(text) => text_literal(text),
    }
}

/// The WHERE clause of a partial index: every condition, in the order config
/// parsing sorted them into, so one restriction always renders as one text.
fn predicate(entity: &Entity, conditions: &[IndexCondition]) -> Option<String> {
    let rendered = conditions
        .iter()
        .filter_map(|condition| {
            let column = entity.pg_column(&condition.field)?;
            let values = condition.values.iter().map(literal).collect::<Vec<_>>();
            let comparison = match condition.operator {
                IndexOperator::Eq => "=",
                IndexOperator::Gt => ">",
                IndexOperator::Gte => ">=",
                IndexOperator::Lt => "<",
                IndexOperator::Lte => "<=",
                IndexOperator::In => {
                    return Some(format!("\"{column}\" IN ({})", values.join(", ")));
                }
                IndexOperator::IsNull => {
                    let test = match condition.values.as_slice() {
                        [IndexLiteral::Boolean(true)] => "IS NULL",
                        [IndexLiteral::Boolean(false)] => "IS NOT NULL",
                        _ => return None,
                    };
                    return Some(format!("\"{column}\" {test}"));
                }
            };
            Some(format!("\"{column}\" {comparison} {}", values.join(", ")))
        })
        .collect::<Vec<_>>();
    (!rendered.is_empty()).then(|| rendered.join(" AND "))
}

/// The physical tables an index on the entity is built on. A per-chain
/// entity's rows are partitioned by chain, and each chain's partition gets an
/// index of its own rather than a share of one declared on the parent: the
/// planner uses it either way, and it is built, dropped and waited for without
/// touching another chain's rows.
fn index_tables(entity: &Entity, chain_ids: &[i64]) -> Vec<String> {
    if entity.chain_id.is_some() {
        chain_ids
            .iter()
            .map(|&chain_id| entity.partition_table_name(chain_id))
            .collect()
    } else {
        vec![entity.name.clone()]
    }
}

/// Every index the schema promises for the entities Postgres keeps: an
/// `@index` field, a composite, covering or partial index, or the index
/// backing a derived relationship. A per-chain entity's index is one per
/// partition of the given chains.
///
/// Every `@derivedFrom` target among them resolves: config parsing rejects a
/// Postgres entity deriving from one that isn't in Postgres.
pub(crate) fn schema_indexes(schema: &Schema, chain_ids: &[i64]) -> Vec<IndexDefinition> {
    let entities = schema
        .entities
        .iter()
        .filter(|entity| entity.postgres)
        .collect::<Vec<_>>();
    let mut all = Vec::new();
    for entity in &entities {
        let column = |name: &str| entity.pg_column(name).map(str::to_string);
        // A composite index of one field is a single index all the same.
        let singles = entity
            .fields
            .iter()
            .filter(|field| field.is_index)
            .map(|field| field.pg_column.clone())
            .chain(entity.composite_indexes.iter().filter_map(
                |index| match index.fields.as_slice() {
                    [field] if index.include.is_empty() && index.filter.is_empty() => {
                        column(&field.field)
                    }
                    _ => None,
                },
            ))
            .collect::<BTreeSet<_>>();
        all.extend(singles.iter().map(|column| single(&entity.name, column)));
        all.extend(
            entity
                .composite_indexes
                .iter()
                .filter(|index| {
                    index.fields.len() > 1 || !index.include.is_empty() || !index.filter.is_empty()
                })
                .map(|index| IndexDefinition {
                    table_name: entity.name.clone(),
                    columns: index
                        .fields
                        .iter()
                        .filter_map(|field| {
                            Some(IndexColumn {
                                name: column(&field.field)?,
                                direction: field.direction,
                            })
                        })
                        .collect(),
                    include: index
                        .include
                        .iter()
                        .filter_map(|field| column(field))
                        .collect::<BTreeSet<_>>()
                        .into_iter()
                        .collect(),
                    predicate: predicate(entity, &index.filter),
                    method: BTREE.to_string(),
                }),
        );
    }
    for entity in &entities {
        for derived in &entity.derived_from {
            if let Some(column) = entities
                .iter()
                .find(|target| target.name == derived.entity)
                .and_then(|target| target.pg_column(&derived.field))
            {
                all.push(single(&derived.entity, column));
            }
        }
    }

    // An `@index` field and a derived relationship pointing at it describe the
    // same index, so the list is deduped on identity rather than on name.
    let mut seen = HashSet::new();
    all.into_iter()
        .filter(|definition| seen.insert(definition.key()))
        .flat_map(|definition| {
            let entity = entities
                .iter()
                .find(|entity| entity.name == definition.table_name)
                .expect("an index is on an entity Postgres keeps");
            index_tables(entity, chain_ids)
                .into_iter()
                .map(move |table_name| IndexDefinition {
                    table_name,
                    ..definition.clone()
                })
        })
        .collect()
}

/// The single-column indexes a getWhere on `columns` of the entity wants, on
/// the table its query for `chain_id`'s scope is planned against: a per-chain
/// entity's query carries the chain, so it is planned against that chain's
/// partition.
pub(crate) fn query_indexes(
    entity: &Entity,
    chain_id: Option<i64>,
    columns: &[String],
) -> Vec<IndexDefinition> {
    let table_name = match chain_id {
        Some(chain_id) if entity.chain_id.is_some() => entity.partition_table_name(chain_id),
        _ => entity.name.clone(),
    };
    columns
        .iter()
        .map(|column| single(&table_name, column))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_parsing::indexer_config::ChainIdMode;
    use crate::storage::schema::test_support::{entity, id};
    use crate::storage::schema::{CompositeIndex, DerivedFrom, Field, FieldType, IndexField};
    use crate::storage::types::Sequence;
    use pretty_assertions::assert_eq;
    use std::sync::Arc;

    fn schema() -> Schema {
        let mut owner_field = Field::new("owner_id", FieldType::String);
        owner_field.schema_name = "owner".to_string();
        owner_field.pg_column = "owner_id".to_string();
        let mut balance = Field::new("balance", FieldType::Int32);
        balance.is_index = true;
        let mut account = entity("Account", vec![id(), owner_field, balance], Some("chainId"));
        account.composite_indexes = vec![
            CompositeIndex {
                fields: vec![IndexField {
                    field: "owner".to_string(),
                    direction: Direction::Desc,
                }],
                include: Vec::new(),
                filter: Vec::new(),
            },
            CompositeIndex {
                fields: vec![
                    IndexField {
                        field: "owner".to_string(),
                        direction: Direction::Asc,
                    },
                    IndexField {
                        field: "balance".to_string(),
                        direction: Direction::Desc,
                    },
                ],
                include: Vec::new(),
                filter: Vec::new(),
            },
        ];
        let mut owner = entity("Owner", vec![id()], None);
        owner.index = 1;
        owner.derived_from = vec![DerivedFrom {
            name: "accounts".to_string(),
            entity: "Account".to_string(),
            field: "owner".to_string(),
            description: None,
        }];
        Schema {
            entities: vec![Arc::new(account), Arc::new(owner)],
            enums: Vec::new(),
            sequence: Sequence::SharedAcrossChains,
            chain_id_mode: ChainIdMode::Int32,
        }
    }

    #[test]
    fn every_promised_index_once_on_the_tables_that_hold_it() {
        let described = |chain_ids: &[i64]| {
            schema_indexes(&schema(), chain_ids)
                .iter()
                .map(IndexDefinition::describe)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            (described(&[1]), described(&[1, 10])),
            (
                vec![
                    "Account$1(balance) using btree".to_string(),
                    "Account$1(owner_id) using btree".to_string(),
                    "Account$1(owner_id, balance DESC) using btree".to_string(),
                ],
                vec![
                    "Account$1(balance) using btree".to_string(),
                    "Account$10(balance) using btree".to_string(),
                    "Account$1(owner_id) using btree".to_string(),
                    "Account$10(owner_id) using btree".to_string(),
                    "Account$1(owner_id, balance DESC) using btree".to_string(),
                    "Account$10(owner_id, balance DESC) using btree".to_string(),
                ]
            )
        );
    }

    /// A derived field is read by looking the owner's id up on the other
    /// table, so the relation is only usable if that column is indexed. Every
    /// spelling of the list points at one column, and the index is emitted
    /// once.
    #[test]
    fn a_derived_lookup_indexes_the_column_it_reads_once() {
        let indexes = |spelling: &str| {
            let config = crate::config_parsing::indexer_config::IndexerConfig::parse_yaml(
                "name: derived-from\nchains:\n  - id: 1\n    start_block: 0\n",
                Some(&format!(
                    "type Parent {{
  id: ID!
  children: {spelling} @derivedFrom(field: \"parent\")
  alias: {spelling} @derivedFrom(field: \"parent\")
}}
type Child {{
  id: ID!
  parent: Parent!
}}"
                )),
                &std::collections::HashMap::new(),
                &std::collections::HashMap::new(),
            )
            .unwrap();
            let schema = Schema::from_indexer_config(&config).unwrap();
            schema_indexes(&schema, &[1])
                .iter()
                .map(IndexDefinition::describe)
                .collect::<Vec<_>>()
        };
        let spellings = ["[Child!]!", "[Child!]", "[Child]!", "[Child]"];
        assert_eq!(
            spellings.map(indexes),
            spellings.map(|_| vec!["Child(parent_id) using btree".to_string()])
        );
    }

    fn described(yaml: &str, graphql: &str) -> Vec<String> {
        let config = crate::config_parsing::indexer_config::IndexerConfig::parse_yaml(
            yaml,
            Some(graphql),
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
        )
        .unwrap();
        let schema = Schema::from_indexer_config(&config).unwrap();
        schema_indexes(&schema, &[1])
            .iter()
            .map(IndexDefinition::describe)
            .collect()
    }

    /// Each `@index(fields:)` keeps the order the entity declares its columns
    /// in and the direction each was given, ascending when none was; a lone
    /// column is a single index rather than a composite one, and only a lone
    /// id is redundant; leading a composite is not.
    #[test]
    fn an_index_directive_keeps_its_columns_order_and_directions() {
        let yaml = "name: entity-index-directive\nchains:\n  - id: 1\n    start_block: 0\n";
        let with = |index: &str| {
            described(
                yaml,
                &format!(
                    "type TestEntity {index} {{
  id: ID!
  tokenId: Int!
  collection: String!
}}"
                ),
            )
        };
        assert_eq!(
            (
                described(
                    yaml,
                    "type TestEntity @index(fields: [\"a\", \"b\"]) @index(fields: [\"b\", \"a\"]) {
  id: ID!
  a: String!
  b: String!
}"
                ),
                with("@index(fields: [[\"tokenId\", \"DESC\"], [\"collection\", \"ASC\"]])"),
                with("@index(fields: [\"tokenId\", [\"collection\", \"DESC\"]])"),
                with("@index(fields: [[\"tokenId\", \"desc\"], [\"collection\", \"asc\"]])"),
                with("@index(fields: [[\"tokenId\", \"DESC\"]])"),
                with("@index(fields: [\"id\", \"tokenId\"])"),
            ),
            (
                vec![
                    "TestEntity(a, b) using btree".to_string(),
                    "TestEntity(b, a) using btree".to_string(),
                ],
                vec!["TestEntity(tokenId DESC, collection) using btree".to_string()],
                vec!["TestEntity(tokenId, collection DESC) using btree".to_string()],
                vec!["TestEntity(tokenId DESC, collection) using btree".to_string()],
                vec!["TestEntity(tokenId) using btree".to_string()],
                vec!["TestEntity(id, tokenId) using btree".to_string()],
            )
        );
    }

    /// `include:` carries columns in the index without keying on them. One key
    /// column with included ones is its own index rather than the plain single
    /// one, and a lone `id` is worth indexing again once it carries a payload
    /// the primary key doesn't. The order the columns are included in changes
    /// nothing about the index, so it is not part of what is built.
    #[test]
    fn an_index_directive_carries_the_columns_it_includes() {
        let yaml = "name: entity-index-include\nchains:\n  - id: 1\n    start_block: 0\n";
        let with = |index: &str| {
            described(
                yaml,
                &format!(
                    "type Token {index} {{
  id: ID!
  owner: String!
  tokenId: Int!
  balance: BigInt!
  collection: Collection!
}}
type Collection {{
  id: ID!
}}"
                ),
            )
        };
        assert_eq!(
            (
                with(
                    "@index(fields: [\"owner\", [\"tokenId\", \"DESC\"]], include: [\"balance\"])"
                ),
                with(
                    "@index(fields: [\"owner\"], include: [\"tokenId\", \"collection\", \"balance\"])"
                ),
                with("@index(fields: [\"id\"], include: [\"owner\"])"),
                with(
                    "@index(fields: [\"owner\", \"tokenId\"]) @index(fields: [\"owner\", \
                     \"tokenId\"], include: [\"balance\"])"
                ),
            ),
            (
                vec!["Token(owner, tokenId DESC) include (balance) using btree".to_string()],
                vec![
                    "Token(owner) include (balance, collection_id, tokenId) using btree"
                        .to_string()
                ],
                vec!["Token(id) include (owner) using btree".to_string()],
                vec![
                    "Token(owner, tokenId) using btree".to_string(),
                    "Token(owner, tokenId) include (balance) using btree".to_string(),
                ],
            )
        );
    }

    /// The config is persisted and diffed against the running one on resume,
    /// so a schema that includes nothing has to keep the JSON it always
    /// produced, and one that does must not change the shape of the plain
    /// composite indexes next to it.
    #[test]
    fn included_columns_reach_the_config_without_changing_what_was_already_there() {
        let entity = |index: &str| {
            let config = crate::config_parsing::indexer_config::IndexerConfig::parse_yaml(
                "name: entity-index-include\nchains:\n  - id: 1\n    start_block: 0\n",
                Some(&format!(
                    "type Token {index} {{
  id: ID!
  owner: String!
  tokenId: Int!
  balance: BigInt!
}}"
                )),
                &std::collections::HashMap::new(),
                &std::collections::HashMap::new(),
            )
            .unwrap();
            let json: serde_json::Value =
                serde_json::from_str(&config.to_public_config_json().unwrap()).unwrap();
            let token = &json["entities"][0];
            (
                token["compositeIndices"].clone(),
                token["coveringIndices"].clone(),
            )
        };
        let composite = serde_json::json!([[
            {"fieldName": "owner", "direction": "Asc"},
            {"fieldName": "tokenId", "direction": "Desc"},
        ]]);
        assert_eq!(
            (
                entity("@index(fields: [\"owner\", [\"tokenId\", \"DESC\"]])"),
                entity(
                    "@index(fields: [\"owner\", [\"tokenId\", \"DESC\"]]) @index(fields: \
                     [\"owner\"], include: [\"tokenId\", \"balance\"])"
                ),
            ),
            (
                (composite.clone(), serde_json::Value::Null),
                (
                    composite,
                    serde_json::json!([{
                        "fields": [{"fieldName": "owner", "direction": "Asc"}],
                        "include": ["balance", "tokenId"],
                    }]),
                ),
            )
        );
    }

    /// `where:` restricts the index to the rows that hold every condition. One
    /// key column restricted is its own index next to the plain one on the
    /// field, each value is written as its column's type takes it, and the
    /// order conditions and `_in` values are spelled in is not part of what is
    /// built.
    #[test]
    fn an_index_directive_is_restricted_to_the_rows_of_its_where() {
        let yaml = "name: entity-index-where\nchains:\n  - id: 1\n    start_block: 0\n";
        let with = |index: &str| {
            described(
                yaml,
                &format!(
                    "enum Status {{
  Pending
  Executed
}}
type Tx {index} {{
  id: ID!
  safe: Safe! @index
  nonce: BigInt!
  blockNumber: Int!
  isExecuted: Boolean!
  status: Status!
  note: String!
}}
type Safe {{
  id: ID!
}}"
                ),
            )
        };
        let range = "Tx(nonce DESC) include (blockNumber) where \"blockNumber\" >= 100 AND \
                     \"blockNumber\" < 200 AND \"status\" IN ('Executed', 'Pending') using btree";
        assert_eq!(
            (
                with("@index(fields: [\"safe\"], where: { isExecuted: { _eq: true } })"),
                with(
                    "@index(fields: [[\"nonce\", \"DESC\"]], include: [\"blockNumber\"], where: { \
                     status: { _in: [Pending, \"Executed\", Pending] }, blockNumber: { _lt: 200, \
                     _gte: 100 } })"
                ),
                with(
                    "@index(fields: [[\"nonce\", \"DESC\"]], include: [\"blockNumber\"], where: { \
                     blockNumber: { _gte: 100, _lt: 200 }, status: { _in: [Executed, Pending] } })"
                ),
                with(
                    "@index(fields: [\"id\"], where: { safe: { _eq: \"0xabc\" }, nonce: { _gt: \
                     \"340282366920938463463374607431768211455\" }, note: { _eq: \"it's\" } })"
                ),
            ),
            (
                vec![
                    "Tx(safe_id) using btree".to_string(),
                    "Tx(safe_id) where \"isExecuted\" = true using btree".to_string(),
                ],
                vec!["Tx(safe_id) using btree".to_string(), range.to_string()],
                vec!["Tx(safe_id) using btree".to_string(), range.to_string()],
                vec![
                    "Tx(safe_id) using btree".to_string(),
                    "Tx(id) where \"nonce\" > 340282366920938463463374607431768211455 AND \
                     \"note\" = 'it''s' AND \"safe_id\" = '0xabc' using btree"
                        .to_string(),
                ],
            )
        );
    }

    /// `_is_null` asks whether a column is set rather than comparing it, so it
    /// takes a column of any type, the ones no other operator can compare
    /// included.
    #[test]
    fn a_where_restricts_an_index_to_the_rows_a_column_is_set_or_unset_on() {
        let yaml = "name: entity-index-is-null\nchains:\n  - id: 1\n    start_block: 0\n";
        let with = |index: &str| {
            described(
                yaml,
                &format!(
                    "type Tx {index} {{
  id: ID!
  nonce: BigInt!
  executedAt: Timestamp
  executor: Safe
  payload: Json
}}
type Safe {{
  id: ID!
}}"
                ),
            )
        };
        assert_eq!(
            (
                with("@index(fields: [\"nonce\"], where: { executedAt: { _is_null: false } })"),
                with(
                    "@index(fields: [\"nonce\"], where: { payload: { _is_null: true }, executor: \
                     { _is_null: false, _eq: \"0xabc\" } })"
                ),
            ),
            (
                vec!["Tx(nonce) where \"executedAt\" IS NOT NULL using btree".to_string()],
                vec![
                    "Tx(nonce) where \"executor_id\" = '0xabc' AND \"executor_id\" IS NOT NULL \
                     AND \"payload\" IS NULL using btree"
                        .to_string()
                ],
            )
        );
    }

    /// A schema with no `where` has to keep the JSON it always produced, its
    /// covering indexes included, or every deployed indexer would be asked to
    /// reset.
    #[test]
    fn conditions_reach_the_config_without_changing_what_was_already_there() {
        let entity = |index: &str| {
            let config = crate::config_parsing::indexer_config::IndexerConfig::parse_yaml(
                "name: entity-index-where\nchains:\n  - id: 1\n    start_block: 0\n",
                Some(&format!(
                    "type Token {index} {{
  id: ID!
  owner: String!
  tokenId: Int!
  balance: BigInt!
  isBurned: Boolean!
}}"
                )),
                &std::collections::HashMap::new(),
                &std::collections::HashMap::new(),
            )
            .unwrap();
            let json: serde_json::Value =
                serde_json::from_str(&config.to_public_config_json().unwrap()).unwrap();
            let token = &json["entities"][0];
            (
                token["compositeIndices"].clone(),
                token["coveringIndices"].clone(),
                token.get("partialIndices").cloned(),
            )
        };
        let declared_before = "@index(fields: [\"owner\", \"tokenId\"]) @index(fields: \
                               [\"owner\"], include: [\"balance\"])";
        let composite = serde_json::json!([[
            {"fieldName": "owner", "direction": "Asc"},
            {"fieldName": "tokenId", "direction": "Asc"},
        ]]);
        let covering = serde_json::json!([{
            "fields": [{"fieldName": "owner", "direction": "Asc"}],
            "include": ["balance"],
        }]);
        assert_eq!(
            (
                entity(declared_before),
                entity(&format!(
                    "{declared_before} @index(fields: [\"owner\"], include: [\"balance\"], where: \
                     {{ isBurned: {{ _eq: false }}, balance: {{ _in: [\"2\", 1] }}, owner: {{ _gt: \
                     \"0x\" }} }})"
                )),
            ),
            (
                (composite.clone(), covering.clone(), None),
                (
                    composite,
                    covering,
                    Some(serde_json::json!([{
                        "fields": [{"fieldName": "owner", "direction": "Asc"}],
                        "include": ["balance"],
                        "where": [
                            {
                                "fieldName": "balance",
                                "operator": "_in",
                                "values": [{"number": "1"}, {"number": "2"}],
                            },
                            {
                                "fieldName": "isBurned",
                                "operator": "_eq",
                                "values": [{"boolean": false}],
                            },
                            {
                                "fieldName": "owner",
                                "operator": "_gt",
                                "values": [{"text": "0x"}],
                            },
                        ],
                    }])),
                ),
            )
        );
    }

    /// https://github.com/enviodev/hyperindex/issues/1542
    ///
    /// The chain column envio appends to a per-chain entity is a column an
    /// index can name like any other.
    #[test]
    fn an_index_names_the_appended_chain_column() {
        assert_eq!(
            described(
                "name: per-chain\ndisable_default_cross_chain: true\nchains:\n  - id: 1\n    start_block: 0\n",
                "type Transfer @index(fields: [\"chainId\", \"timestamp\"]) {
  id: ID!
  timestamp: Timestamp!
}"
            ),
            vec!["Transfer$1(chainId, timestamp) using btree".to_string()]
        );
    }

    /// A per-chain entity's covering index is built on each partition like any
    /// other, and can carry the appended chain column.
    #[test]
    fn a_covering_index_is_built_per_partition_and_can_include_the_chain_column() {
        let config = crate::config_parsing::indexer_config::IndexerConfig::parse_yaml(
            "name: per-chain\ndisable_default_cross_chain: true\nchains:\n  - id: 1\n    start_block: 0\n",
            Some(
                "type Transfer @index(fields: [\"timestamp\"], include: [\"chainId\", \"amount\"]) {
  id: ID!
  timestamp: Timestamp!
  amount: BigInt!
}",
            ),
            &std::collections::HashMap::new(),
            &std::collections::HashMap::new(),
        )
        .unwrap();
        let schema = Schema::from_indexer_config(&config).unwrap();
        let described = |chain_ids: &[i64]| {
            schema_indexes(&schema, chain_ids)
                .iter()
                .map(IndexDefinition::describe)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            (described(&[1]), described(&[1, 10])),
            (
                vec!["Transfer$1(timestamp) include (amount, chainId) using btree".to_string()],
                vec![
                    "Transfer$1(timestamp) include (amount, chainId) using btree".to_string(),
                    "Transfer$10(timestamp) include (amount, chainId) using btree".to_string(),
                ],
            )
        );
    }
}

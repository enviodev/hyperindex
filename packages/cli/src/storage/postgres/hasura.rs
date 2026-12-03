//! Hasura serves the GraphQL API over the tables Postgres keeps. A schema
//! created from scratch is tracked once, right after it is created: the
//! entities and the indexer's public tables, read permissions for the
//! anonymous role, and the relationships between the entities.
//!
//! Indexing never depends on it. A request Hasura refuses is logged and the
//! rest still go; once Hasura can't be reached, the rest are skipped.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::internal::{CHAIN_METADATA_VIEW, META_VIEW};
use crate::indexer_env::HasuraEnv;
use crate::logger::{BoundLogger, Level};
use crate::storage::schema::{Entity, Schema, RAW_EVENTS_TABLE};

/// Hasura's answer to a request repeating what its metadata already holds.
const ALREADY_DONE_CODES: [&str; 2] = ["already-exists", "already-tracked"];
/// Delays before each retry of a request Hasura didn't answer.
const RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
];
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) struct Hasura {
    client: reqwest::Client,
    settings: HasuraEnv,
    pg_schema: String,
    logger: BoundLogger,
}

enum Failure {
    /// Hasura answered and refused the request.
    Refused { status: u16, body: String },
    /// No answer, or an answer that says Hasura can't serve any.
    Unreachable(String),
}

impl Hasura {
    pub(crate) fn new(
        settings: HasuraEnv,
        pg_schema: String,
        logger: BoundLogger,
    ) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(crate::hypersync_http::CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()?;
        Ok(Self {
            client,
            settings,
            pg_schema,
            logger,
        })
    }

    /// Tracks a schema Postgres has just created. Never fails: what Hasura
    /// doesn't take is logged.
    pub(crate) async fn track(&self, schema: &Schema) {
        self.logger
            .log(Level::INFO, "Tracking tables in Hasura", &json!({}));
        for operation in operations(schema, &self.pg_schema, &self.settings) {
            match self.send(&operation).await {
                Ok(()) => {}
                Err(Failure::Refused { status, body }) => self.logger.log(
                    Level::WARN,
                    "Hasura refused a request to set up the GraphQL API. Indexing continues, \
                     but GraphQL may not serve what the request was for.",
                    &json!({"request": operation, "status": status, "response": body}),
                ),
                Err(Failure::Unreachable(err)) => {
                    self.logger.log(
                        Level::WARN,
                        "Couldn't reach Hasura, so the GraphQL API isn't set up. Indexing \
                         continues. Check HASURA_GRAPHQL_ENDPOINT and that Hasura is running, \
                         then start the indexer from scratch to track the tables.",
                        &json!({"endpoint": self.settings.graphql_endpoint, "err": err}),
                    );
                    return;
                }
            }
        }
        self.logger
            .log(Level::INFO, "Hasura configuration completed", &json!({}));
    }

    /// Retries only what Hasura didn't answer: a refusal says the same the
    /// next time.
    async fn send(&self, operation: &Value) -> Result<(), Failure> {
        let mut delays = RETRY_DELAYS.iter();
        loop {
            let failure = match self.send_once(operation).await {
                Err(Failure::Unreachable(err)) => Failure::Unreachable(err),
                settled => return settled,
            };
            match delays.next() {
                Some(delay) => tokio::time::sleep(*delay).await,
                None => return Err(failure),
            }
        }
    }

    async fn send_once(&self, operation: &Value) -> Result<(), Failure> {
        let response = self
            .client
            .post(&self.settings.graphql_endpoint)
            .header("X-Hasura-Role", &self.settings.role)
            .header("X-Hasura-Admin-Secret", &self.settings.secret)
            .json(operation)
            .send()
            .await
            .map_err(|err| Failure::Unreachable(format!("{err:#}")))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|err| Failure::Unreachable(format!("{err:#}")))?;
        if status.is_success() || is_already_done(&body) {
            Ok(())
        } else if status.is_server_error() {
            Err(Failure::Unreachable(format!("{status}: {body}")))
        } else {
            Err(Failure::Refused {
                status: status.as_u16(),
                body,
            })
        }
    }
}

fn is_already_done(body: &str) -> bool {
    #[derive(Deserialize)]
    struct ErrorBody {
        code: String,
    }
    serde_json::from_str::<ErrorBody>(body)
        .is_ok_and(|error| ALREADY_DONE_CODES.contains(&error.code.as_str()))
}

/// The metadata requests that track `schema` in `pg_schema`, in the order they
/// have to be sent.
fn operations(schema: &Schema, pg_schema: &str, settings: &HasuraEnv) -> Vec<Value> {
    let table = |name: &str| json!({"schema": pg_schema, "name": name});
    // Hasura serves what Postgres keeps; `@internal` keeps an entity out of
    // the API.
    let exposed = schema
        .entities
        .iter()
        .filter(|entity| entity.postgres && !entity.internal)
        .collect::<Vec<_>>();
    let table_names = [RAW_EVENTS_TABLE, META_VIEW, CHAIN_METADATA_VIEW]
        .into_iter()
        .chain(exposed.iter().map(|entity| entity.name.as_str()))
        .collect::<Vec<_>>();

    let tables = [RAW_EVENTS_TABLE, META_VIEW, CHAIN_METADATA_VIEW]
        .into_iter()
        .map(|name| json!({"table": table(name), "configuration": {"custom_name": name}}))
        .chain(exposed.iter().map(
            |entity| json!({"table": table(&entity.name), "configuration": configuration(entity)}),
        ))
        .collect::<Vec<_>>();

    let mut operations = vec![
        json!({"type": "clear_metadata", "args": {}}),
        // Without it Hasura may not have seen the tables just created, and
        // tracking them fails with `metadata-warnings`.
        json!({"type": "reload_metadata", "args": {"reload_sources": ["default"]}}),
        json!({"type": "pg_track_tables", "args": {"allow_warnings": false, "tables": tables}}),
    ];
    operations.extend(table_names.iter().map(|name| {
        let mut permission = json!({
            "columns": "*",
            "filter": {},
            "allow_aggregations": settings.aggregate_entities.iter().any(|aggregated| aggregated == name),
        });
        if let Some(limit) = settings.response_limit {
            permission["limit"] = json!(limit);
        }
        json!({
            "type": "pg_create_select_permission",
            "args": {"table": table(name), "role": "public", "source": "default", "permission": permission},
        })
    }));
    operations.extend(
        exposed
            .iter()
            .flat_map(|entity| relationships(entity, schema))
            .map(|relationship| relationship.operation(&table)),
    );
    operations
}

/// Each renamed column keeps the name schema.graphql gave its field in the
/// API.
fn configuration(entity: &Entity) -> Value {
    let mut configuration = Map::new();
    configuration.insert("custom_name".to_string(), json!(entity.name));
    if let Some(description) = &entity.description {
        configuration.insert("comment".to_string(), json!(description));
    }
    let mut columns = Map::new();
    for field in entity
        .fields
        .iter()
        .cloned()
        .chain(entity.chain_id.iter().map(|chain_id| chain_id.field()))
    {
        let mut column = Map::new();
        if field.name != field.pg_column {
            column.insert("custom_name".to_string(), json!(field.name));
        }
        if let Some(description) = &field.description {
            column.insert("comment".to_string(), json!(description));
        }
        if !column.is_empty() {
            columns.insert(field.pg_column, Value::Object(column));
        }
    }
    if !columns.is_empty() {
        configuration.insert("column_config".to_string(), Value::Object(columns));
    }
    Value::Object(configuration)
}

struct Relationship<'a> {
    entity: &'a Entity,
    /// What GraphQL names it.
    name: &'a str,
    target: &'a Entity,
    /// Pairs of this entity's column and the target's.
    columns: Vec<(&'a str, &'a str)>,
    /// An array relationship when true, an object one otherwise.
    is_array: bool,
    description: Option<&'a str>,
}

impl Relationship<'_> {
    fn operation(&self, table: &impl Fn(&str) -> Value) -> Value {
        let mut args = Map::new();
        args.insert("table".to_string(), table(&self.entity.name));
        args.insert("name".to_string(), json!(self.name));
        args.insert("source".to_string(), json!("default"));
        args.insert(
            "using".to_string(),
            json!({
                "manual_configuration": {
                    "remote_table": table(&self.target.name),
                    "column_mapping": self.columns.iter().map(|(own, target)| (own.to_string(), json!(target))).collect::<Map<_, _>>(),
                },
            }),
        );
        if let Some(description) = self.description {
            args.insert("comment".to_string(), json!(description));
        }
        json!({
            "type": if self.is_array { "pg_create_array_relationship" } else { "pg_create_object_relationship" },
            "args": args,
        })
    }
}

/// An entity's relationships to the entities Postgres keeps, its derived
/// fields first. Codegen rejects a reference to an `@internal` entity from an
/// exposed one, and a `@derivedFrom` across stores.
fn relationships<'a>(entity: &'a Entity, schema: &'a Schema) -> Vec<Relationship<'a>> {
    let in_postgres = |name: &str| {
        schema
            .entities
            .iter()
            .find(|entity| entity.name == name && entity.postgres)
            .map(AsRef::as_ref)
    };
    // A reference between two per-chain entities only means something within
    // one chain, so the chain joins alongside the id. A per-chain entity
    // pointing at a cross-chain one resolves by id alone.
    let shared_chain_id = |target: &Entity| {
        entity
            .chain_id
            .as_ref()
            .filter(|_| target.chain_id.is_some())
            .map(|chain_id| (chain_id.pg_column.as_str(), chain_id.pg_column.as_str()))
    };
    let derived = entity.derived_from.iter().filter_map(|derived| {
        let target = in_postgres(&derived.entity)?;
        let reference = target.pg_column(&derived.field)?;
        Some(Relationship {
            entity,
            name: &derived.name,
            target,
            columns: [("id", reference)]
                .into_iter()
                .chain(shared_chain_id(target))
                .collect(),
            is_array: true,
            description: derived.description.as_deref(),
        })
    });
    // An entity kept in ClickHouse alone has no table to point at.
    let references = entity.fields.iter().filter_map(|field| {
        let target = in_postgres(field.linked_entity.as_deref()?)?;
        Some(Relationship {
            entity,
            name: &field.schema_name,
            target,
            columns: [(field.pg_column.as_str(), "id")]
                .into_iter()
                .chain(shared_chain_id(target))
                .collect(),
            is_array: false,
            description: field.description.as_deref(),
        })
    });
    derived.chain(references).collect()
}

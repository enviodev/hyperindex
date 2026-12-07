//! Hasura serves the GraphQL API over the tables Postgres keeps. A schema
//! created from scratch is tracked once, right after it is created: the
//! entities and the indexer's public tables, read permissions for the
//! anonymous role, and the relationships between the entities.
//!
//! Only a fresh initialize contacts Hasura.
//!
//! A run that can't reach Hasura doesn't start, since it couldn't serve the
//! API. Once it is reached, what Hasura doesn't take is logged and indexing
//! goes on.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::internal::{CHAIN_METADATA_VIEW, META_VIEW};
use crate::indexer_env::HasuraEnv;
use crate::logger::{BoundLogger, Level};
use crate::storage::schema::{Entity, Schema, RAW_EVENTS_TABLE};

/// Hasura's answer to a request repeating what its metadata already holds.
const ALREADY_DONE_CODES: [&str; 2] = ["already-exists", "already-tracked"];
/// Delays before each retry of the liveness check, a permission or a
/// relationship request.
const RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
];
/// The indexer's own tables and views Hasura serves beside the entities.
const PUBLIC_INTERNAL_TABLES: [&str; 3] = [RAW_EVENTS_TABLE, META_VIEW, CHAIN_METADATA_VIEW];
/// Node's `fetch` defaults, which the JavaScript client this replaced ran on.
pub(crate) const FETCH_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub(crate) const FETCH_READ_TIMEOUT: Duration = Duration::from_secs(300);

pub(crate) struct Hasura {
    client: reqwest::Client,
    settings: HasuraEnv,
    pg_schema: String,
    logger: BoundLogger,
}

enum Answer {
    Done,
    AlreadyDone,
}

impl Hasura {
    pub(crate) fn new(
        settings: HasuraEnv,
        pg_schema: String,
        logger: BoundLogger,
    ) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(FETCH_CONNECT_TIMEOUT)
            .read_timeout(FETCH_READ_TIMEOUT)
            .build()?;
        Ok(Self {
            client,
            settings,
            pg_schema,
            logger,
        })
    }

    /// Fails unless Hasura answers a metadata request with a 200, which a
    /// wrong admin secret also prevents, so the run stops before it creates
    /// anything Hasura would then never track.
    pub(crate) async fn check_live(&self) -> anyhow::Result<()> {
        self.send_with_retries(&json!({"type": "export_metadata", "args": {}}))
            .await
            .map(|_| ())
            .map_err(|err| {
                anyhow::anyhow!(
                    "The indexer's metadata request to Hasura at {} failed, so the GraphQL API \
                     can't be set up: {err}. Check that Hasura is running and that \
                     HASURA_GRAPHQL_ADMIN_SECRET is its admin secret, or set ENVIO_HASURA=false \
                     to run without it, then start the indexer again.",
                    self.settings.graphql_endpoint
                )
            })
    }

    /// Tracks a schema Postgres has just created. Never fails: what Hasura
    /// doesn't take is logged, and the requests after it still go.
    pub(crate) async fn track(&self, schema: &Schema) {
        let Operations {
            table_names,
            clear,
            reload,
            track,
            permissions,
            relationships,
        } = operations(schema, &self.pg_schema, &self.settings);
        self.logger
            .log(Level::INFO, "Tracking tables in Hasura", &json!({}));

        match self.send(&clear).await {
            Ok(answer) => self.trace(
                answer,
                "Hasura metadata cleared",
                "Hasura metadata already cleared",
                json!({}),
            ),
            Err(err) => self.logger.log(
                Level::ERROR,
                "There was an issue clearing metadata in hasura - indexing may still work - \
                 but you may have issues querying the data in hasura.",
                &json!({"err": err}),
            ),
        }
        match self.send(&reload).await {
            Ok(answer) => self.trace(
                answer,
                "Hasura metadata reloaded",
                "Hasura metadata reload acknowledged",
                json!({}),
            ),
            Err(err) => self.logger.log(
                Level::ERROR,
                "There was an issue reloading hasura metadata - table tracking may race with \
                 schema creation.",
                &json!({"err": err}),
            ),
        }
        match self.send(&track).await {
            Ok(answer) => self.trace(
                answer,
                "Hasura finished tracking tables",
                "Hasura tables already tracked",
                json!({"tableNames": table_names}),
            ),
            Err(err) => self.logger.log(
                Level::ERROR,
                "There was an issue tracking tables in hasura - indexing may still work - but \
                 you may have issues querying the data in hasura.",
                &json!({"tableNames": table_names, "err": err}),
            ),
        }
        for operation in permissions.iter().chain(&relationships) {
            if let Err(err) = self.send_with_retries(operation).await {
                self.logger.log(
                    Level::WARN,
                    "Hasura configuration request failed. Indexing will still work - but you \
                     may have issues querying data via GraphQL.",
                    &json!({"err": err}),
                );
            }
        }
        self.logger
            .log(Level::INFO, "Hasura configuration completed", &json!({}));
    }

    fn trace(&self, answer: Answer, done: &str, already_done: &str, params: Value) {
        let msg = match answer {
            Answer::Done => done,
            Answer::AlreadyDone => already_done,
        };
        self.logger.log(Level::TRACE, msg, &params);
    }

    async fn send_with_retries(&self, operation: &Value) -> Result<Answer, String> {
        let mut delays = RETRY_DELAYS.iter();
        loop {
            match (self.send(operation).await, delays.next()) {
                (Err(_), Some(delay)) => tokio::time::sleep(*delay).await,
                (settled, _) => return settled,
            }
        }
    }

    /// A 200 is done. Any other answer is done only when Hasura says its
    /// metadata already holds what was asked.
    async fn send(&self, operation: &Value) -> Result<Answer, String> {
        let response = self
            .client
            .post(&self.settings.graphql_endpoint)
            .header("X-Hasura-Role", &self.settings.role)
            .header("X-Hasura-Admin-Secret", &self.settings.secret)
            .json(operation)
            .send()
            .await
            .map_err(|err| format!("{err:#}"))?;
        let status = response.status();
        let body = response.text().await.map_err(|err| format!("{err:#}"))?;
        if status == reqwest::StatusCode::OK {
            Ok(Answer::Done)
        } else if is_already_done(&body) {
            Ok(Answer::AlreadyDone)
        } else {
            Err(format!("Hasura responded with {status}: {body}"))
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

struct Operations {
    /// The tables tracked, as the track request's log names them.
    table_names: Vec<String>,
    clear: Value,
    reload: Value,
    track: Value,
    permissions: Vec<Value>,
    relationships: Vec<Value>,
}

/// The metadata requests that track `schema` in `pg_schema`.
fn operations(schema: &Schema, pg_schema: &str, settings: &HasuraEnv) -> Operations {
    let table = |name: &str| json!({"schema": pg_schema, "name": name});
    // Hasura serves what Postgres keeps; `@internal` keeps an entity out of
    // the API.
    let exposed = schema
        .entities
        .iter()
        .filter(|entity| entity.postgres && !entity.internal)
        .collect::<Vec<_>>();
    let table_names = PUBLIC_INTERNAL_TABLES
        .into_iter()
        .chain(exposed.iter().map(|entity| entity.name.as_str()))
        .collect::<Vec<_>>();

    let tables = PUBLIC_INTERNAL_TABLES
        .into_iter()
        .map(|name| json!({"table": table(name), "configuration": {"custom_name": name}}))
        .chain(exposed.iter().map(
            |entity| json!({"table": table(&entity.name), "configuration": configuration(entity)}),
        ))
        .collect::<Vec<_>>();

    let permissions = table_names
        .iter()
        .map(|name| {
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
        })
        .collect();
    let relationships = exposed
        .iter()
        .flat_map(|entity| relationships(entity, schema))
        .map(|relationship| relationship.operation(&table))
        .collect();
    Operations {
        table_names: table_names.iter().map(|name| name.to_string()).collect(),
        clear: json!({"type": "clear_metadata", "args": {}}),
        // Without it Hasura may not have seen the tables just created, and
        // tracking them fails with `metadata-warnings`.
        reload: json!({"type": "reload_metadata", "args": {"reload_sources": ["default"]}}),
        track: json!({"type": "pg_track_tables", "args": {"allow_warnings": false, "tables": tables}}),
        permissions,
        relationships,
    }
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

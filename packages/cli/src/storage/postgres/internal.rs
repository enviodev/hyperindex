//! The tables the indexer keeps for itself, and every statement against them.

use super::ddl::{ColumnSpec, TableSpec};
use super::history::bounds;
use super::pg_type::{ChainIdMode, pg_field_type};
use crate::storage::schema::{
    DELIVERIES_TABLE as DELIVERIES, DELIVERY_STATUS_TYPE, DELIVERY_STATUSES, EFFECT_MODE_TYPE,
    EFFECT_MODES, EFFECTS_TABLE as EFFECTS, FieldType, effect_mode_type,
};
use crate::storage::types::{
    CHAINS_TABLE as CHAINS, CHECKPOINTS_TABLE as CHECKPOINTS, ChainConfig, INFO_TABLE as INFO,
    Sequence,
};

pub(crate) const CONTRACTS: &str = "envio_contracts";
pub(crate) const ADDRESSES: &str = "envio_addresses";
const INDEXING_ERROR_BLOCK: &str = "indexing_error_block";
const RUNNING_BATCHES: &str = "envio_running_batches";
pub(crate) const META_VIEW: &str = "_meta";
pub(crate) const CHAIN_METADATA_VIEW: &str = "chain_metadata";

fn column(name: &str, field_type: FieldType) -> ColumnSpec {
    ColumnSpec {
        name: name.to_string(),
        field_type,
        is_array: false,
        is_nullable: false,
        is_primary_key: false,
        default_value: None,
    }
}

fn key(name: &str, field_type: FieldType) -> ColumnSpec {
    ColumnSpec {
        is_primary_key: true,
        ..column(name, field_type)
    }
}

fn nullable(name: &str, field_type: FieldType) -> ColumnSpec {
    ColumnSpec {
        is_nullable: true,
        ..column(name, field_type)
    }
}

fn table(table_name: &str, columns: Vec<ColumnSpec>) -> TableSpec {
    TableSpec {
        table_name: table_name.to_string(),
        columns,
        partition_by_column: None,
    }
}

/// Every table the indexer keeps outside the entities', for a schema counting
/// checkpoints the way `sequence` says.
pub(crate) fn tables(sequence: Sequence) -> Vec<TableSpec> {
    vec![
        table(
            CHAINS,
            vec![
                key("id", FieldType::ChainId),
                // Chain ids are only unique within an ecosystem (HOS-1880: Svm
                // ids are Envio-assigned), so consumers treat (ecosystem, id)
                // as the chain's identity.
                column("ecosystem", FieldType::String),
                column("start_block", FieldType::Int32),
                nullable("end_block", FieldType::Int32),
                column("max_reorg_depth", FieldType::Int32),
                // The latest block fetched from the source.
                column("buffer_block", FieldType::Int32),
                // The height of the source in use.
                column("source_block", FieldType::Int32),
                nullable("first_event_block", FieldType::Int32),
                // When the chain caught up, which the TUI and the Hosted
                // Service read as how long historical sync took.
                nullable("ready_at", FieldType::Date),
                column("events_processed", FieldType::UInt52),
                column("_is_hyper_sync", FieldType::Boolean),
                // The block every event up to and including has been processed.
                column("progress_block", FieldType::Int32),
                // When that block was produced, so `now() - progress_block_time`
                // is how far behind chain time the indexer is.
                nullable("progress_block_time", FieldType::Date),
                // The last checkpoint the chain committed. Kept here rather than
                // read off the checkpoints: their rows are only kept while a
                // rollback could reach them, but an append-only store resolves
                // current state through every id ever handed out, so a resume
                // has to continue the sequence where no row backs it.
                column("checkpoint_id", FieldType::UInt64),
                // The block the chain stopped at, as its handlers fail on it.
                // Last, as `add_indexing_error_block` adds it.
                nullable(INDEXING_ERROR_BLOCK, FieldType::Int32),
            ],
        ),
        // A singleton, which the fixed default and the key on it make sure of.
        // The config is TEXT rather than JSONB so it reads back byte for byte:
        // jsonb re-spells numbers and escapes, which the resume compat check
        // would report as changes.
        table(
            INFO,
            vec![
                ColumnSpec {
                    default_value: Some("1".to_string()),
                    ..key("id", FieldType::Int32)
                },
                column("config", FieldType::String),
                // Initialize writes one random id here and into the ClickHouse
                // database it builds. A start refuses a ClickHouse holding a
                // different id: it was built beside another Postgres.
                column("instance", FieldType::String),
            ],
        ),
        // The canonical contract ids: a name's position in the list written at
        // initialize, so an id names the same contract on every chain and
        // across restarts.
        table(
            CONTRACTS,
            vec![
                key("id", FieldType::SmallInt),
                column("name", FieldType::String),
            ],
        ),
        table(
            ADDRESSES,
            vec![
                key("chain_id", FieldType::ChainId),
                key("address", FieldType::Bytea),
                key("contract_id", FieldType::SmallInt),
                column("registration_block", FieldType::Int32),
            ],
        ),
        // Per chain, the chain leads the key: ids are only unique within it,
        // and every bound a rollback or a prune applies names it. Under one
        // shared sequence the id is unique by itself and the bounds are id
        // ranges with no chain in them, which a key led by the chain can't
        // serve.
        table(
            CHECKPOINTS,
            vec![
                ColumnSpec {
                    is_primary_key: sequence == Sequence::PerChain,
                    ..column("chain_id", FieldType::ChainId)
                },
                key("id", FieldType::UInt64),
                column("block_number", FieldType::Int32),
                nullable("block_hash", FieldType::String),
                column("events_processed", FieldType::Int32),
            ],
        ),
        // Every effect the indexer ever created, so a saved delivery refers to
        // its effect by a small id rather than repeating its name.
        table(
            EFFECTS,
            vec![
                key("effect_name", FieldType::String),
                column("effect_id", FieldType::Serial),
                column("mode", effect_mode_type()),
            ],
        ),
        running_batches(),
    ]
}

/// A chain's `RunningBatch`.
pub(crate) fn running_batches() -> TableSpec {
    table(
        RUNNING_BATCHES,
        vec![
            key("chain_id", FieldType::ChainId),
            column("from_block", FieldType::Int32),
            column("to_block", FieldType::Int32),
            column("is_on_its_own", FieldType::Boolean),
        ],
    )
}

pub(crate) fn read_running_batches(pg_schema: &str) -> String {
    format!(
        "SELECT \"chain_id\"::int8, \"from_block\"::int8, \"to_block\"::int8, \
         \"is_on_its_own\" FROM \"{pg_schema}\".\"{RUNNING_BATCHES}\" \
         WHERE \"chain_id\" = ANY($1::int8[]);"
    )
}

/// Replaces what a handler thread ran before with what it runs now. The two
/// name different chains, as one statement can't change a row twice.
pub(crate) fn replace_running_batches(pg_schema: &str) -> String {
    format!(
        "WITH envio_ended AS (DELETE FROM \"{pg_schema}\".\"{RUNNING_BATCHES}\" WHERE \
         \"chain_id\" = ANY($1::int8[]))\nINSERT INTO \"{pg_schema}\".\"{RUNNING_BATCHES}\" \
         (\"chain_id\", \"from_block\", \"to_block\", \"is_on_its_own\")\n\
         SELECT * FROM unnest($2::int8[], $3::int4[], $4::int4[], $5::bool[])\n\
         ON CONFLICT(\"chain_id\") DO UPDATE SET \"from_block\" = EXCLUDED.\"from_block\", \
         \"to_block\" = EXCLUDED.\"to_block\", \
         \"is_on_its_own\" = EXCLUDED.\"is_on_its_own\";"
    )
}

pub(crate) fn delete_running_batches(pg_schema: &str) -> String {
    format!(
        "DELETE FROM \"{pg_schema}\".\"{RUNNING_BATCHES}\" WHERE \"chain_id\" = ANY($1::int8[]);"
    )
}

pub(crate) fn give_running_batches_another_start(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{RUNNING_BATCHES}\" SET \"is_on_its_own\" = false WHERE \
         \"chain_id\" = ANY($1::int8[]);"
    )
}

/// The CREATE TYPE statements the internal tables need before they are
/// created.
pub(crate) fn enum_types(pg_schema: &str) -> Vec<String> {
    [
        (EFFECT_MODE_TYPE, EFFECT_MODES.as_slice()),
        (DELIVERY_STATUS_TYPE, DELIVERY_STATUSES.as_slice()),
    ]
    .iter()
    .map(|(name, variants)| {
        let variants = variants
            .iter()
            .map(|variant| format!("'{variant}'"))
            .collect::<Vec<_>>()
            .join(", ");
        format!("CREATE TYPE \"{pg_schema}\".{name} AS ENUM({variants});")
    })
    .collect()
}

/// What the delivery loop reads: a lane's pending deliveries in key order.
/// Pending rows are a small share of a table that keeps every delivery ever
/// sent, so the index holds only them.
pub(crate) fn pending_deliveries_index(pg_schema: &str) -> String {
    format!(
        "CREATE INDEX IF NOT EXISTS \"{DELIVERIES}_pending\" ON \"{pg_schema}\".\"{DELIVERIES}\" \
         (\"chain_id\", \"effect_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\") \
         WHERE \"status\" = 'pending';"
    )
}

/// Registers the effects by name, `$1` the names and `$2` their modes, and
/// returns the id of each. A name that comes back with another mode takes the
/// new one: the effect is matched by name, as its cache table is.
pub(crate) fn upsert_effects(pg_schema: &str) -> String {
    format!(
        "INSERT INTO \"{pg_schema}\".\"{EFFECTS}\" (\"effect_name\", \"mode\")\nSELECT * FROM \
         unnest($1::TEXT[], $2::TEXT[]::\"{pg_schema}\".{EFFECT_MODE_TYPE}[])\nON \
         CONFLICT(\"effect_name\") DO UPDATE SET \"mode\" = EXCLUDED.\"mode\"\nRETURNING \
         \"effect_name\", \"effect_id\";"
    )
}

pub(crate) fn read_effects(pg_schema: &str) -> String {
    format!(
        "SELECT \"effect_name\", \"effect_id\", \"mode\"::text FROM \"{pg_schema}\".\"{EFFECTS}\" \
         ORDER BY \"effect_id\";"
    )
}

/// How many deliveries wait to be sent and read a window at a time, per
/// effect and chain of `$1`: those called from onRollback are read apart.
pub(crate) fn pending_delivery_counts(pg_schema: &str) -> String {
    format!(
        "SELECT \"effect_id\", \"chain_id\"::int8, COUNT(*)::int8 FROM \
         \"{pg_schema}\".\"{DELIVERIES}\"\nWHERE \"status\" = 'pending' AND NOT \
         \"is_rollback_boundary\" AND \"chain_id\" = ANY($1::int8[])\nGROUP BY \"effect_id\", \"chain_id\"\nORDER BY \"effect_id\", \
         \"chain_id\";"
    )
}

const DELIVERY_COLUMNS: &str = "\"chain_id\"::int8, \"checkpoint_id\"::int8, \
     \"delivery_index_in_checkpoint\", \"effect_id\", \"is_rollback_boundary\", \"input\", \
     \"attempt_count\", (extract(epoch FROM \"first_attempted_at\") * 1000)::float8, \
     (extract(epoch FROM \"last_attempted_at\") * 1000)::float8";

/// The pending deliveries called from onRollback on the chains of `$1`: few,
/// and every one gates its chain, so a start reads them all.
pub(crate) fn pending_rollback_boundaries(pg_schema: &str) -> String {
    format!(
        "SELECT {DELIVERY_COLUMNS}\nFROM \"{pg_schema}\".\"{DELIVERIES}\"\nWHERE \"status\" = \
         'pending' AND \"is_rollback_boundary\" AND \"chain_id\" = ANY($1::int8[])\nORDER BY \
         \"chain_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\";"
    )
}

/// One lane's next pending deliveries after a key: effect `$1`, chain `$2`,
/// past (`$3`, `$4`), at most `$5`.
pub(crate) fn read_pending_deliveries(pg_schema: &str) -> String {
    format!(
        "SELECT {DELIVERY_COLUMNS}\nFROM \"{pg_schema}\".\"{DELIVERIES}\"\nWHERE \"status\" = \
         'pending' AND NOT \"is_rollback_boundary\" AND \"effect_id\" = $1::int4 AND \
         \"chain_id\" = $2::int8\n  AND (\"checkpoint_id\", \"delivery_index_in_checkpoint\") > \
         ($3::int8, $4::int4)\nORDER BY \"chain_id\", \"effect_id\", \"checkpoint_id\", \
         \"delivery_index_in_checkpoint\"\nLIMIT $5::int8;"
    )
}

/// How many of a lane's pending deliveries storage holds past a key, up to a
/// checkpoint: effect `$1`, chain `$2`, past (`$3`, `$4`), checkpoint id at
/// most `$5`.
pub(crate) fn count_pending_deliveries(pg_schema: &str) -> String {
    format!(
        "SELECT COUNT(*)::int8 FROM \"{pg_schema}\".\"{DELIVERIES}\"\nWHERE \"status\" = 'pending' \
         AND NOT \"is_rollback_boundary\" AND \"effect_id\" = $1::int4 AND \"chain_id\" = \
         $2::int8\n  AND (\"checkpoint_id\", \"delivery_index_in_checkpoint\") > ($3::int8, \
         $4::int4) AND \"checkpoint_id\" <= $5::int8;"
    )
}

/// Which outcome an UPDATE records, and so which columns its rows carry.
#[derive(Clone, Copy)]
pub(crate) enum OutcomeKind {
    Succeeded,
    Failed,
    GivenUp,
}

impl OutcomeKind {
    /// A finished delivery records when its last attempt ended.
    pub(crate) fn records_end(self) -> bool {
        matches!(self, Self::Succeeded | Self::GivenUp)
    }

    pub(crate) fn records_error(self) -> bool {
        matches!(self, Self::Failed | Self::GivenUp)
    }
}

/// The deliveries of `$1`..`$3` (chain, checkpoint, index), with their
/// attempt counts `$4`, first and latest attempts `$5` and `$6` (ms), then
/// for a finished one the end of its last attempt (ms), and for a failed or
/// given-up one its last error, joined to the rows they update.
fn delivery_outcomes(kind: OutcomeKind) -> String {
    let mut params = String::new();
    let mut columns = String::new();
    let mut next = 7;
    if kind.records_end() {
        params.push_str(&format!(", ${next}::float8[]"));
        columns.push_str(", attempt_ended_at");
        next += 1;
    }
    if kind.records_error() {
        params.push_str(&format!(", ${next}::TEXT[]"));
        columns.push_str(", last_error");
    }
    format!(
        "unnest($1::int8[], $2::int8[], $3::int4[], $4::int4[], $5::float8[], \
         $6::float8[]{params}) AS o(chain_id, checkpoint_id, delivery_index, attempt_count, \
         first_attempted_at, last_attempted_at{columns})"
    )
}

fn delivery_match() -> &'static str {
    "d.\"chain_id\" = o.chain_id AND d.\"checkpoint_id\" = o.checkpoint_id AND \
     d.\"delivery_index_in_checkpoint\" = o.delivery_index"
}

const ATTEMPTS: &str = "\"attempt_count\" = o.attempt_count, \"first_attempted_at\" = \
     COALESCE(d.\"first_attempted_at\", to_timestamp(o.first_attempted_at / 1000)), \
     \"last_attempted_at\" = to_timestamp(o.last_attempted_at / 1000)";

/// Deliveries sent, finished when their last attempt ended. A delivery a rollback cancelled
/// while its attempt was on the way was sent all the same, and says so.
pub(crate) fn record_succeeded_deliveries(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{DELIVERIES}\" d SET \"status\" = 'succeeded', \"finished_at\" = \
         to_timestamp(o.attempt_ended_at / 1000), {ATTEMPTS}\nFROM {}\nWHERE {} AND d.\"status\" IN ('pending', 'rolled_back');",
        delivery_outcomes(OutcomeKind::Succeeded),
        delivery_match()
    )
}

/// Attempts that failed and are retried, with their errors.
pub(crate) fn record_failed_deliveries(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{DELIVERIES}\" d SET {ATTEMPTS}, \"last_error\" = \
         o.last_error\nFROM {}\nWHERE {};",
        delivery_outcomes(OutcomeKind::Failed),
        delivery_match()
    )
}

/// Deliveries whose `retry.giveUpAfter` passed, finished when they were given
/// up. One given up before its next attempt has no error of its own and keeps
/// the stored one. Only a pending one: a rollback's cancel already said it is
/// never sent.
pub(crate) fn record_given_up_deliveries(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{DELIVERIES}\" d SET \"status\" = 'given_up', \"finished_at\" = \
         to_timestamp(o.attempt_ended_at / 1000), {ATTEMPTS}, \"last_error\" = \
         COALESCE(o.last_error, d.\"last_error\")\nFROM {}\nWHERE {} AND d.\"status\" = \
         'pending';",
        delivery_outcomes(OutcomeKind::GivenUp),
        delivery_match()
    )
}

/// Cancels the deliveries of the blocks a rollback removes, finished at the
/// parameter after the bounds' (ms). One called from onRollback is the
/// rollback's own report, so it stays, as does one already finished.
pub(crate) fn cancel_deliveries(pg_schema: &str, sequence: Sequence) -> anyhow::Result<String> {
    let table_ref = format!("\"{pg_schema}\".\"{DELIVERIES}\"");
    let bounds = bounds(sequence, Some("chain_id"), &table_ref)?;
    let at = match sequence {
        Sequence::SharedAcrossChains => "$2",
        Sequence::PerChain => "$3",
    };
    Ok(format!(
        "UPDATE {table_ref} SET \"status\" = 'rolled_back', \"finished_at\" = \
         to_timestamp({at}::float8 / 1000){}\nWHERE {table_ref}.\"checkpoint_id\" > {}{} AND \
         {table_ref}.\"status\" = 'pending' AND NOT {table_ref}.\"is_rollback_boundary\";",
        bounds.from, bounds.checkpoint_id, bounds.using_match
    ))
}

pub(crate) fn chain_id_array(pg_schema: &str, chain_id_mode: ChainIdMode) -> String {
    pg_field_type(
        &FieldType::ChainId,
        pg_schema,
        true,
        false,
        false,
        chain_id_mode,
    )
}

/// One `INSERT` for the chains' first rows, values written in: it runs inside
/// the initialization's multi-statement text, which binds nothing.
pub(crate) fn insert_chains(pg_schema: &str, chains: &[ChainConfig]) -> Option<String> {
    if chains.is_empty() {
        return None;
    }
    let rows = chains
        .iter()
        .map(|chain| {
            format!(
                "({}, '{}', {}, {}, {}, 0, NULL, -1, -1, NULL, NULL, 0, false, 0)",
                chain.id,
                chain.ecosystem.replace('\'', "''"),
                chain.start_block,
                chain
                    .end_block
                    .map_or_else(|| "NULL".to_string(), |block| block.to_string()),
                chain.max_reorg_depth,
            )
        })
        .collect::<Vec<_>>();
    Some(format!(
        "INSERT INTO \"{pg_schema}\".\"{CHAINS}\" (\"id\", \"ecosystem\", \"start_block\", \
         \"end_block\", \"max_reorg_depth\", \"source_block\", \"first_event_block\", \
         \"buffer_block\", \"progress_block\", \"progress_block_time\", \"ready_at\", \
         \"events_processed\", \"_is_hyper_sync\", \"checkpoint_id\")\nVALUES {};",
        rows.join(",\n       ")
    ))
}

pub(crate) fn add_indexing_error_block(pg_schema: &str) -> String {
    format!(
        "ALTER TABLE \"{pg_schema}\".\"{CHAINS}\" ADD COLUMN IF NOT EXISTS \"{INDEXING_ERROR_BLOCK}\" \
         INTEGER;"
    )
}

/// Before their table is locked to add a column: who reads a view locks it
/// first, and would wait for this while this waits for them.
pub(crate) fn lock_views(pg_schema: &str) -> String {
    format!(
        "LOCK TABLE \"{pg_schema}\".\"{META_VIEW}\", \"{pg_schema}\".\"{CHAIN_METADATA_VIEW}\" \
         IN ACCESS EXCLUSIVE MODE;"
    )
}

/// Replaced on a schema of an older version, which only takes new columns after
/// those it has.
pub(crate) fn views(pg_schema: &str) -> String {
    format!(
        "CREATE OR REPLACE VIEW \"{pg_schema}\".\"{META_VIEW}\" AS \n\
         SELECT \n  \
         \"id\" AS \"chainId\",\n  \
         \"ecosystem\" AS \"ecosystem\",\n  \
         \"start_block\" AS \"startBlock\", \n  \
         \"end_block\" AS \"endBlock\",\n  \
         \"progress_block\" AS \"progressBlock\",\n  \
         \"progress_block_time\" AS \"progressBlockTime\",\n  \
         \"buffer_block\" AS \"bufferBlock\",\n  \
         \"first_event_block\" AS \"firstEventBlock\",\n  \
         \"events_processed\"::float4 AS \"eventsProcessed\",\n  \
         \"source_block\" AS \"sourceBlock\",\n  \
         \"ready_at\" AS \"readyAt\",\n  \
         (\"ready_at\" IS NOT NULL) AS \"isReady\",\n  \
         (\"{INDEXING_ERROR_BLOCK}\" IS NOT NULL) AS \"hasIndexingError\",\n  \
         \"{INDEXING_ERROR_BLOCK}\" AS \"indexingErrorBlock\"\n\
         FROM \"{pg_schema}\".\"{CHAINS}\"\n\
         ORDER BY \"id\";\n\
         CREATE OR REPLACE VIEW \"{pg_schema}\".\"{CHAIN_METADATA_VIEW}\" AS \n\
         SELECT \n  \
         \"source_block\" AS \"block_height\",\n  \
         \"id\" AS \"chain_id\",\n  \
         \"ecosystem\" AS \"ecosystem\",\n  \
         \"end_block\" AS \"end_block\", \n  \
         \"first_event_block\" AS \"first_event_block_number\",\n  \
         \"_is_hyper_sync\" AS \"is_hyper_sync\",\n  \
         \"buffer_block\" AS \"latest_fetched_block_number\",\n  \
         \"progress_block\" AS \"latest_processed_block\",\n  \
         0 AS \"num_batches_fetched\",\n  \
         \"events_processed\"::float4 AS \"num_events_processed\",\n  \
         \"start_block\" AS \"start_block\",\n  \
         \"ready_at\" AS \"timestamp_caught_up_to_head_or_endblock\"\n\
         FROM \"{pg_schema}\".\"{CHAINS}\";"
    )
}

pub(crate) fn write_info(pg_schema: &str) -> String {
    format!(
        "INSERT INTO \"{pg_schema}\".\"{INFO}\" (\"id\", \"config\", \"instance\") VALUES (1, $1, \
         $2) ON CONFLICT (\"id\") DO UPDATE SET \"config\" = EXCLUDED.\"config\", \"instance\" = \
         EXCLUDED.\"instance\";"
    )
}

pub(crate) fn read_info(pg_schema: &str) -> String {
    format!("SELECT \"config\" FROM \"{pg_schema}\".\"{INFO}\" LIMIT 1;")
}

pub(crate) fn read_instance(pg_schema: &str) -> String {
    format!("SELECT \"instance\" FROM \"{pg_schema}\".\"{INFO}\" LIMIT 1;")
}

pub(crate) fn insert_contracts(pg_schema: &str) -> String {
    format!(
        "INSERT INTO \"{pg_schema}\".\"{CONTRACTS}\" (\"id\", \"name\")\nSELECT * FROM \
         unnest($1::SMALLINT[],$2::TEXT[]);"
    )
}

pub(crate) fn read_contracts(pg_schema: &str) -> String {
    format!("SELECT \"name\" FROM \"{pg_schema}\".\"{CONTRACTS}\" ORDER BY \"id\";")
}

/// A registration already stored is one a reorg replayed, so it is kept rather
/// than refused.
pub(crate) fn insert_addresses(pg_schema: &str, chain_id_mode: ChainIdMode) -> String {
    format!(
        "INSERT INTO \"{pg_schema}\".\"{ADDRESSES}\" (\"chain_id\", \"address\", \
         \"contract_id\", \"registration_block\")\nSELECT * FROM \
         unnest($1::{},$2::BYTEA[],$3::SMALLINT[],$4::INTEGER[])\nON CONFLICT (\"chain_id\", \
         \"address\", \"contract_id\") DO NOTHING;",
        chain_id_array(pg_schema, chain_id_mode)
    )
}

pub(crate) fn delete_addresses(pg_schema: &str, chain_id_mode: ChainIdMode) -> String {
    format!(
        "DELETE FROM \"{pg_schema}\".\"{ADDRESSES}\"\nUSING unnest($1::{},$2::BYTEA[],\
         $3::SMALLINT[]) AS dead(chain_id, address, contract_id)\nWHERE \
         \"{ADDRESSES}\".\"chain_id\" = dead.chain_id\n  AND \"{ADDRESSES}\".\"address\" = \
         dead.address\n  AND \"{ADDRESSES}\".\"contract_id\" = dead.contract_id;",
        chain_id_array(pg_schema, chain_id_mode)
    )
}

/// Plain rows rather than an aggregate per chain: one chain's `json_agg` can
/// outgrow the longest string V8 will hold. Takes the chain ids as an `int8[]`
/// in `$1`.
pub(crate) fn read_addresses_of_chains(pg_schema: &str) -> String {
    format!(
        "SELECT \"chain_id\"::int8, \"address\", \"contract_id\"::int4, \"registration_block\"\nFROM \
         \"{pg_schema}\".\"{ADDRESSES}\" WHERE \"chain_id\" = ANY($1::int8[]);"
    )
}

pub(crate) fn read_stored_chains(pg_schema: &str) -> String {
    format!(
        "SELECT \"id\"::int8, \"ecosystem\", \"start_block\", \"end_block\", \
         \"max_reorg_depth\" FROM \"{pg_schema}\".\"{CHAINS}\";"
    )
}

pub(crate) fn read_frontier(pg_schema: &str) -> String {
    format!("SELECT \"id\"::int8, \"checkpoint_id\"::int8 FROM \"{pg_schema}\".\"{CHAINS}\";")
}

pub(crate) fn read_resumed_chains(pg_schema: &str) -> String {
    format!(
        "SELECT \"id\"::int8, \"start_block\", \"end_block\", \"max_reorg_depth\", \
         \"first_event_block\", (extract(epoch from \"ready_at\") * 1000)::float8, \
         \"events_processed\"::float8, \"progress_block\", \
         trunc(extract(epoch from \"progress_block_time\"))::int8, \"source_block\", \
         \"checkpoint_id\"::int8 FROM \"{pg_schema}\".\"{CHAINS}\" \
         WHERE \"id\" = ANY($1::int8[]);"
    )
}

pub(crate) fn set_progress(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{CHAINS}\"\nSET \"progress_block\" = $2,\n    \
         \"progress_block_time\" = to_timestamp($3::float8),\n    \
         \"events_processed\" = $4,\n    \"source_block\" = $5\nWHERE \"id\" = $1;"
    )
}

/// A chain that caught up never un-catches up, so a null `ready_at` keeps the
/// stamp: metadata is written on a throttle of its own, and a write staged
/// before the stamp can land after it.
pub(crate) fn set_meta(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{CHAINS}\"\nSET \"buffer_block\" = $2,\n    \
         \"first_event_block\" = $3,\n    \
         \"ready_at\" = COALESCE(to_timestamp($4::float8 / 1000), \"ready_at\"),\n    \
         \"_is_hyper_sync\" = $5,\n    \"{INDEXING_ERROR_BLOCK}\" = $6\nWHERE \"id\" = $1;"
    )
}

/// `IS NULL` so a chain keeps the time it first caught up at, as the in-memory
/// state does: a partial recovery (a chain added to an indexer already synced)
/// would otherwise restamp the chains already ready, and the next metadata
/// write would push the stale in-memory value back over it.
pub(crate) fn set_ready_at(pg_schema: &str) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{CHAINS}\"\nSET \"ready_at\" = to_timestamp($1::float8 / \
         1000)\nWHERE \"id\" = $2\n  AND \"ready_at\" IS NULL;"
    )
}

pub(crate) fn set_frontier(pg_schema: &str, chain_id_mode: ChainIdMode) -> String {
    format!(
        "UPDATE \"{pg_schema}\".\"{CHAINS}\"\nSET \"checkpoint_id\" = \
         envio_frontier.checkpoint_id\nFROM unnest($1::{},$2::BIGINT[]) AS \
         envio_frontier(chain_id, checkpoint_id)\nWHERE \"{CHAINS}\".\"id\" = \
         envio_frontier.chain_id;",
        chain_id_array(pg_schema, chain_id_mode)
    )
}

pub(crate) fn insert_checkpoints(pg_schema: &str, chain_id_mode: ChainIdMode) -> String {
    format!(
        "INSERT INTO \"{pg_schema}\".\"{CHECKPOINTS}\" (\"id\", \"chain_id\", \"block_number\", \
         \"block_hash\", \"events_processed\")\nSELECT * FROM unnest($1::BIGINT[],$2::{},\
         $3::INTEGER[],$4::TEXT[],$5::INTEGER[]);",
        chain_id_array(pg_schema, chain_id_mode)
    )
}

/// The checkpoints a reorg could still roll back to, the safe block's own
/// included so the safe checkpoint can be tracked from it. Chains qualify by
/// the comparison `engine::chain::is_progress_in_reorg_threshold` makes.
///
/// Ordered by id, which within a chain is block order: both consumers read
/// them ascending, and physical order can't stand in for it, since a rollback
/// frees space later checkpoints are written back into.
pub(crate) fn read_reorg_checkpoints(pg_schema: &str) -> String {
    format!(
        "WITH reorg_chains AS (\n  \
         SELECT \"id\" as id, \"source_block\" - \"max_reorg_depth\" - 1 AS safe_block\n  \
         FROM \"{pg_schema}\".\"{CHAINS}\"\n  \
         WHERE \"id\" = ANY($1::int8[])\n    \
         AND \"max_reorg_depth\" > 0\n    \
         AND \"progress_block\" > \"source_block\" - \"max_reorg_depth\" - 1\n\
         )\n\
         SELECT cp.\"id\"::int8, cp.\"chain_id\"::int8, cp.\"block_number\", cp.\"block_hash\"\n\
         FROM \"{pg_schema}\".\"{CHECKPOINTS}\" cp\n\
         INNER JOIN reorg_chains rc ON cp.\"chain_id\" = rc.id\n\
         WHERE cp.\"block_hash\" IS NOT NULL\n  \
         AND cp.\"block_number\" >= rc.safe_block\n\
         ORDER BY cp.\"id\";"
    )
}

fn checkpoints_ref(pg_schema: &str) -> String {
    format!("\"{pg_schema}\".\"{CHECKPOINTS}\"")
}

pub(crate) fn rollback_checkpoints(pg_schema: &str, sequence: Sequence) -> anyhow::Result<String> {
    let table_ref = checkpoints_ref(pg_schema);
    let bounds = bounds(sequence, Some("chain_id"), &table_ref)?;
    Ok(format!(
        "DELETE FROM {table_ref}{} WHERE \"id\" > {}{};",
        bounds.using, bounds.checkpoint_id, bounds.using_match
    ))
}

pub(crate) fn prune_checkpoints(pg_schema: &str, sequence: Sequence) -> anyhow::Result<String> {
    let table_ref = checkpoints_ref(pg_schema);
    let bounds = bounds(sequence, Some("chain_id"), &table_ref)?;
    Ok(format!(
        "DELETE FROM {table_ref}{} WHERE \"id\" < {}{};",
        bounds.using, bounds.checkpoint_id, bounds.using_match
    ))
}

/// Just before the chain's first checkpoint above the block `$2`. Its last one
/// at or below the block may be long gone, or older than what a sibling's
/// rollback already took back and history was pruned to.
pub(crate) fn rollback_target_checkpoint(pg_schema: &str) -> String {
    format!(
        "SELECT \"id\"::int8 - 1 FROM \"{pg_schema}\".\"{CHECKPOINTS}\"\nWHERE \"chain_id\" = $1 \
         AND \"block_number\" > $2\nORDER BY \"id\"\nLIMIT 1;"
    )
}

pub(crate) fn rollback_progress_diff(
    pg_schema: &str,
    sequence: Sequence,
) -> anyhow::Result<String> {
    let bounds = bounds(sequence, Some("chain_id"), "t")?;
    Ok(format!(
        "SELECT t.\"chain_id\"::int8, SUM(t.\"events_processed\")::int8, \
         MIN(t.\"block_number\") - 1\nFROM \"{pg_schema}\".\"{CHECKPOINTS}\" t{}\nWHERE \
         t.\"id\" > {}\nGROUP BY t.\"chain_id\";",
        bounds.join, bounds.checkpoint_id
    ))
}

/// A statement per index built on one of the partitions itself, dropping it. A
/// partition's copy of an index its parent declares, the primary key's
/// included, is not one of them: Postgres drops it only with the parent's.
pub(crate) fn drop_partition_indexes(pg_schema: &str, partitions: &[String]) -> String {
    let partitions = partitions
        .iter()
        .map(|name| format!("'{name}'"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "SELECT format('DROP INDEX %I.%I;', n.nspname, i.relname)\nFROM pg_index ix\nJOIN \
         pg_class i ON i.oid = ix.indexrelid\nJOIN pg_class t ON t.oid = ix.indrelid\nJOIN \
         pg_namespace n ON n.oid = t.relnamespace\nWHERE n.nspname = '{pg_schema}' AND t.relname \
         = ANY(ARRAY[{partitions}]::text[]) AND NOT i.relispartition;"
    )
}

/// The effect caches in the schema: tables named like one whose columns are
/// exactly an `id` and an `output`, so a user entity matching the name pattern
/// is never mistaken for a cache.
pub(crate) fn effect_cache_tables(pg_schema: &str) -> String {
    format!(
        "SELECT t.table_name::TEXT\nFROM information_schema.tables t\nWHERE t.table_schema = \
         '{pg_schema}'\nAND t.table_name ~ '^envio_([0-9]+_)?effect_.+'\nAND (\n  SELECT \
         array_agg(c.column_name::text ORDER BY c.column_name::text)\n  FROM \
         information_schema.columns c\n  WHERE c.table_schema = t.table_schema AND c.table_name \
         = t.table_name\n) = ARRAY['id', 'output']\nORDER BY t.table_name;"
    )
}

/// The name comes from the catalog, so anything cache-shaped created out of
/// band reaches here; both identifiers are quoted with embedded quotes doubled.
pub(crate) fn count_rows(pg_schema: &str, table_name: &str) -> String {
    format!(
        "SELECT COUNT(*)::int FROM {}.{};",
        quote_ident(pg_schema),
        quote_ident(table_name)
    )
}

pub(crate) fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::postgres::ddl::create_table_query;

    fn checkpoints_ddl(sequence: Sequence) -> Option<String> {
        tables(sequence)
            .iter()
            .find(|table| table.table_name == CHECKPOINTS)
            .map(|table| create_table_query(table, "s", false, ChainIdMode::Int32))
    }

    /// Only a per-chain sequence keys the checkpoints by chain.
    #[test]
    fn the_checkpoints_key_follows_the_sequence() {
        assert_eq!(
            (
                checkpoints_ddl(Sequence::PerChain),
                checkpoints_ddl(Sequence::SharedAcrossChains),
            ),
            (
                Some(
                    "CREATE TABLE IF NOT EXISTS \"s\".\"envio_checkpoints\"(\"chain_id\" INTEGER \
                     NOT NULL, \"id\" BIGINT NOT NULL, \"block_number\" INTEGER NOT NULL, \
                     \"block_hash\" TEXT, \"events_processed\" INTEGER NOT NULL, PRIMARY \
                     KEY(\"chain_id\", \"id\"));"
                        .to_string()
                ),
                Some(
                    "CREATE TABLE IF NOT EXISTS \"s\".\"envio_checkpoints\"(\"chain_id\" INTEGER \
                     NOT NULL, \"id\" BIGINT NOT NULL, \"block_number\" INTEGER NOT NULL, \
                     \"block_hash\" TEXT, \"events_processed\" INTEGER NOT NULL, PRIMARY \
                     KEY(\"id\"));"
                        .to_string()
                ),
            )
        );
    }

    fn ddl_in(mode: ChainIdMode, table_name: &str) -> String {
        let table = tables(Sequence::PerChain)
            .into_iter()
            .find(|table| table.table_name == table_name)
            .unwrap();
        create_table_query(&table, "test_schema", false, mode)
    }

    #[test]
    fn small_chain_ids_keep_integer_columns() {
        assert_eq!(
            (
                ddl_in(ChainIdMode::Int32, CHAINS),
                ddl_in(ChainIdMode::Int32, ADDRESSES),
            ),
            (
                "CREATE TABLE IF NOT EXISTS \"test_schema\".\"envio_chains\"(\"id\" INTEGER NOT \
                 NULL, \"ecosystem\" TEXT NOT NULL, \"start_block\" INTEGER NOT NULL, \
                 \"end_block\" INTEGER, \"max_reorg_depth\" INTEGER NOT NULL, \"buffer_block\" \
                 INTEGER NOT NULL, \"source_block\" INTEGER NOT NULL, \"first_event_block\" \
                 INTEGER, \"ready_at\" TIMESTAMP WITH TIME ZONE NULL, \"events_processed\" BIGINT \
                 NOT NULL, \"_is_hyper_sync\" BOOLEAN NOT NULL, \"progress_block\" INTEGER NOT \
                 NULL, \"progress_block_time\" TIMESTAMP WITH TIME ZONE NULL, \"checkpoint_id\" \
                 BIGINT NOT NULL, \"indexing_error_block\" INTEGER, PRIMARY KEY(\"id\"));"
                    .to_string(),
                "CREATE TABLE IF NOT EXISTS \"test_schema\".\"envio_addresses\"(\"chain_id\" \
                 INTEGER NOT NULL, \"address\" BYTEA NOT NULL, \"contract_id\" SMALLINT NOT NULL, \
                 \"registration_block\" INTEGER NOT NULL, PRIMARY KEY(\"chain_id\", \"address\", \
                 \"contract_id\"));"
                    .to_string(),
            )
        );
    }

    /// Every chain-id column and every parameter cast for one widens together,
    /// or a wide id would be refused by the one that didn't.
    #[test]
    fn wide_chain_ids_widen_every_column_and_cast() {
        assert_eq!(
            (
                ddl_in(ChainIdMode::Int64, CHAINS),
                ddl_in(ChainIdMode::Int64, ADDRESSES),
                ddl_in(ChainIdMode::Int64, CHECKPOINTS),
                insert_checkpoints("s", ChainIdMode::Int64).contains("$2::BIGINT[]"),
                insert_addresses("s", ChainIdMode::Int64).contains("$1::BIGINT[]"),
                delete_addresses("s", ChainIdMode::Int64).contains("$1::BIGINT[]"),
                set_frontier("s", ChainIdMode::Int64).contains("$1::BIGINT[]"),
            ),
            (
                ddl_in(ChainIdMode::Int32, CHAINS).replace("\"id\" INTEGER", "\"id\" BIGINT"),
                ddl_in(ChainIdMode::Int32, ADDRESSES)
                    .replace("\"chain_id\" INTEGER", "\"chain_id\" BIGINT"),
                ddl_in(ChainIdMode::Int32, CHECKPOINTS)
                    .replace("\"chain_id\" INTEGER", "\"chain_id\" BIGINT"),
                true,
                true,
                true,
                true,
            )
        );
    }

    #[test]
    fn a_chain_starts_with_nothing_processed() {
        assert_eq!(
            insert_chains(
                "s",
                &[
                    ChainConfig {
                        id: 1,
                        ecosystem: "evm".to_string(),
                        start_block: 10,
                        end_block: None,
                        max_reorg_depth: 200,
                    },
                    ChainConfig {
                        id: 2,
                        ecosystem: "fuel".to_string(),
                        start_block: 0,
                        end_block: Some(5),
                        max_reorg_depth: 0,
                    },
                ]
            ),
            Some(
                "INSERT INTO \"s\".\"envio_chains\" (\"id\", \"ecosystem\", \"start_block\", \
                 \"end_block\", \"max_reorg_depth\", \"source_block\", \"first_event_block\", \
                 \"buffer_block\", \"progress_block\", \"progress_block_time\", \"ready_at\", \
                 \"events_processed\", \"_is_hyper_sync\", \"checkpoint_id\")\nVALUES (1, 'evm', \
                 10, NULL, 200, 0, NULL, -1, -1, NULL, NULL, 0, false, 0),\n       (2, 'fuel', 0, \
                 5, 0, 0, NULL, -1, -1, NULL, NULL, 0, false, 0);"
                    .to_string()
            )
        );
    }

    #[test]
    fn a_name_from_the_catalog_cannot_break_out_of_its_quotes() {
        assert_eq!(
            count_rows("s", "envio_effect_a\"; DROP TABLE x; --"),
            "SELECT COUNT(*)::int FROM \"s\".\"envio_effect_a\"\"; DROP TABLE x; --\";"
        );
    }

    #[test]
    fn deliveries_are_saved_beside_the_effects_they_name() {
        assert_eq!(
            (
                ddl_in(ChainIdMode::Int32, EFFECTS),
                create_table_query(
                    &crate::storage::postgres::storage::Table::deliveries().spec,
                    "s",
                    false,
                    ChainIdMode::Int32
                ),
                enum_types("s"),
                pending_deliveries_index("s"),
            ),
            ("CREATE TABLE IF NOT EXISTS \"test_schema\".\"envio_effects\"(\"effect_name\" TEXT NOT NULL, \"effect_id\" SERIAL NOT NULL, \"mode\" \"test_schema\".envio_effect_mode NOT NULL, PRIMARY KEY(\"effect_name\"));".to_string(), "CREATE TABLE IF NOT EXISTS \"s\".\"envio_deliveries\"(\"chain_id\" INTEGER NOT NULL, \"checkpoint_id\" BIGINT NOT NULL, \"delivery_index_in_checkpoint\" INTEGER NOT NULL, \"effect_id\" INTEGER NOT NULL, \"is_rollback_boundary\" BOOLEAN NOT NULL, \"input\" TEXT NOT NULL, \"status\" \"s\".envio_delivery_status DEFAULT 'pending', \"attempt_count\" INTEGER DEFAULT 0, \"first_attempted_at\" TIMESTAMP WITH TIME ZONE NULL, \"last_attempted_at\" TIMESTAMP WITH TIME ZONE NULL, \"finished_at\" TIMESTAMP WITH TIME ZONE NULL, \"last_error\" TEXT, PRIMARY KEY(\"chain_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\"));".to_string(), vec!["CREATE TYPE \"s\".envio_effect_mode AS ENUM('readWithSpeculativeInput', 'durableDeliveryAfterCommit');".to_string(), "CREATE TYPE \"s\".envio_delivery_status AS ENUM('pending', 'succeeded', 'given_up', 'rolled_back');".to_string()], "CREATE INDEX IF NOT EXISTS \"envio_deliveries_pending\" ON \"s\".\"envio_deliveries\" (\"chain_id\", \"effect_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\") WHERE \"status\" = 'pending';".to_string())
        );
    }

    #[test]
    fn a_rollback_cancels_only_the_unsent_deliveries_of_the_blocks_it_removes() {
        assert_eq!(
            (
                cancel_deliveries("s", Sequence::PerChain).unwrap(),
                cancel_deliveries("s", Sequence::SharedAcrossChains).unwrap(),
            ),
            ("UPDATE \"s\".\"envio_deliveries\" SET \"status\" = 'rolled_back', \"finished_at\" = to_timestamp($3::float8 / 1000) FROM unnest($1::BIGINT[],$2::BIGINT[]) AS envio_bounds(chain_id, checkpoint_id)\nWHERE \"s\".\"envio_deliveries\".\"checkpoint_id\" > envio_bounds.checkpoint_id AND envio_bounds.chain_id = \"s\".\"envio_deliveries\".\"chain_id\" AND \"s\".\"envio_deliveries\".\"status\" = 'pending' AND NOT \"s\".\"envio_deliveries\".\"is_rollback_boundary\";".to_string(), "UPDATE \"s\".\"envio_deliveries\" SET \"status\" = 'rolled_back', \"finished_at\" = to_timestamp($2::float8 / 1000)\nWHERE \"s\".\"envio_deliveries\".\"checkpoint_id\" > $1 AND \"s\".\"envio_deliveries\".\"status\" = 'pending' AND NOT \"s\".\"envio_deliveries\".\"is_rollback_boundary\";".to_string())
        );
    }

    #[test]
    fn outcomes_update_only_the_deliveries_they_may_finish() {
        assert_eq!(
            (
                record_succeeded_deliveries("s"),
                record_failed_deliveries("s"),
                record_given_up_deliveries("s"),
            ),
            (
                "UPDATE \"s\".\"envio_deliveries\" d SET \"status\" = 'succeeded', \"finished_at\" = to_timestamp(o.attempt_ended_at / 1000), \"attempt_count\" = o.attempt_count, \"first_attempted_at\" = COALESCE(d.\"first_attempted_at\", to_timestamp(o.first_attempted_at / 1000)), \"last_attempted_at\" = to_timestamp(o.last_attempted_at / 1000)\nFROM unnest($1::int8[], $2::int8[], $3::int4[], $4::int4[], $5::float8[], $6::float8[], $7::float8[]) AS o(chain_id, checkpoint_id, delivery_index, attempt_count, first_attempted_at, last_attempted_at, attempt_ended_at)\nWHERE d.\"chain_id\" = o.chain_id AND d.\"checkpoint_id\" = o.checkpoint_id AND d.\"delivery_index_in_checkpoint\" = o.delivery_index AND d.\"status\" IN ('pending', 'rolled_back');"
                    .to_string(),
                "UPDATE \"s\".\"envio_deliveries\" d SET \"attempt_count\" = o.attempt_count, \"first_attempted_at\" = COALESCE(d.\"first_attempted_at\", to_timestamp(o.first_attempted_at / 1000)), \"last_attempted_at\" = to_timestamp(o.last_attempted_at / 1000), \"last_error\" = o.last_error\nFROM unnest($1::int8[], $2::int8[], $3::int4[], $4::int4[], $5::float8[], $6::float8[], $7::TEXT[]) AS o(chain_id, checkpoint_id, delivery_index, attempt_count, first_attempted_at, last_attempted_at, last_error)\nWHERE d.\"chain_id\" = o.chain_id AND d.\"checkpoint_id\" = o.checkpoint_id AND d.\"delivery_index_in_checkpoint\" = o.delivery_index;"
                    .to_string(),
                "UPDATE \"s\".\"envio_deliveries\" d SET \"status\" = 'given_up', \"finished_at\" = to_timestamp(o.attempt_ended_at / 1000), \"attempt_count\" = o.attempt_count, \"first_attempted_at\" = COALESCE(d.\"first_attempted_at\", to_timestamp(o.first_attempted_at / 1000)), \"last_attempted_at\" = to_timestamp(o.last_attempted_at / 1000), \"last_error\" = COALESCE(o.last_error, d.\"last_error\")\nFROM unnest($1::int8[], $2::int8[], $3::int4[], $4::int4[], $5::float8[], $6::float8[], $7::float8[], $8::TEXT[]) AS o(chain_id, checkpoint_id, delivery_index, attempt_count, first_attempted_at, last_attempted_at, attempt_ended_at, last_error)\nWHERE d.\"chain_id\" = o.chain_id AND d.\"checkpoint_id\" = o.checkpoint_id AND d.\"delivery_index_in_checkpoint\" = o.delivery_index AND d.\"status\" = 'pending';"
                    .to_string(),
            )
        );
    }

    #[test]
    fn a_lane_reads_its_pending_deliveries_in_key_order() {
        assert_eq!(
            (
                upsert_effects("s"),
                read_pending_deliveries("s"),
                count_pending_deliveries("s"),
                pending_rollback_boundaries("s"),
                pending_delivery_counts("s"),
                read_effects("s"),
            ),
            ("INSERT INTO \"s\".\"envio_effects\" (\"effect_name\", \"mode\")\nSELECT * FROM unnest($1::TEXT[], $2::TEXT[]::\"s\".envio_effect_mode[])\nON CONFLICT(\"effect_name\") DO UPDATE SET \"mode\" = EXCLUDED.\"mode\"\nRETURNING \"effect_name\", \"effect_id\";".to_string(), "SELECT \"chain_id\"::int8, \"checkpoint_id\"::int8, \"delivery_index_in_checkpoint\", \"effect_id\", \"is_rollback_boundary\", \"input\", \"attempt_count\", (extract(epoch FROM \"first_attempted_at\") * 1000)::float8, (extract(epoch FROM \"last_attempted_at\") * 1000)::float8\nFROM \"s\".\"envio_deliveries\"\nWHERE \"status\" = 'pending' AND NOT \"is_rollback_boundary\" AND \"effect_id\" = $1::int4 AND \"chain_id\" = $2::int8\n  AND (\"checkpoint_id\", \"delivery_index_in_checkpoint\") > ($3::int8, $4::int4)\nORDER BY \"chain_id\", \"effect_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\"\nLIMIT $5::int8;".to_string(), "SELECT COUNT(*)::int8 FROM \"s\".\"envio_deliveries\"\nWHERE \"status\" = 'pending' AND NOT \"is_rollback_boundary\" AND \"effect_id\" = $1::int4 AND \"chain_id\" = $2::int8\n  AND (\"checkpoint_id\", \"delivery_index_in_checkpoint\") > ($3::int8, $4::int4) AND \"checkpoint_id\" <= $5::int8;".to_string(), "SELECT \"chain_id\"::int8, \"checkpoint_id\"::int8, \"delivery_index_in_checkpoint\", \"effect_id\", \"is_rollback_boundary\", \"input\", \"attempt_count\", (extract(epoch FROM \"first_attempted_at\") * 1000)::float8, (extract(epoch FROM \"last_attempted_at\") * 1000)::float8\nFROM \"s\".\"envio_deliveries\"\nWHERE \"status\" = 'pending' AND \"is_rollback_boundary\" AND \"chain_id\" = ANY($1::int8[])\nORDER BY \"chain_id\", \"checkpoint_id\", \"delivery_index_in_checkpoint\";".to_string(), "SELECT \"effect_id\", \"chain_id\"::int8, COUNT(*)::int8 FROM \"s\".\"envio_deliveries\"\nWHERE \"status\" = 'pending' AND NOT \"is_rollback_boundary\" AND \"chain_id\" = ANY($1::int8[])\nGROUP BY \"effect_id\", \"chain_id\"\nORDER BY \"effect_id\", \"chain_id\";".to_string(), "SELECT \"effect_name\", \"effect_id\", \"mode\"::text FROM \"s\".\"envio_effects\" ORDER BY \"effect_id\";".to_string())
        );
    }
}

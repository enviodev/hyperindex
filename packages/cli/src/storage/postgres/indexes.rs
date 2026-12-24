//! Postgres stays authoritative: nothing counts as present until it has been
//! read back from pg_catalog. Builds a running indexer asks for are serialised
//! per table, so two never fight over the same one, and concurrent requests for
//! one index share its build. A finalization, with indexing paused, builds a
//! few at once on any tables.

use parking_lot::Mutex;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use anyhow::{Result, anyhow, bail};
use futures_util::stream::{self, StreamExt};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_postgres::Row;

use super::client::PgClient;
use super::error::{Explained, message_of, sql_state};
use super::index_definition::{BTREE, IndexColumn, IndexDefinition, drop_query};
use super::index_row;
use super::param::Param;
use crate::js_number::count_to_js;
use crate::logger::{BoundLogger, Level};
use crate::storage::schema::Direction;

/// How much of an existing index has to line up before it counts as coverage.
///
/// A schema-declared `@index` is a promise about the physical schema, so it is
/// matched `Exact`: whether some composite index happens to exist must not
/// change what a fresh database ends up with, or two indexers on the same
/// schema would hold different tables.
///
/// An automatic getWhere index is an optimization nobody declared, so
/// `LeadingColumns` is enough: an existing composite that already starts with
/// the column serves the query, and building a second one would only cost write
/// amplification.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Coverage {
    Exact,
    LeadingColumns,
}

/// What a build is for, which decides how much an existing index has to match.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Purpose {
    /// Serves a getWhere filter.
    Query,
    /// Promised by the schema, on an indexer that is already ready.
    Schema,
}

impl Purpose {
    fn coverage(self) -> Coverage {
        match self {
            Purpose::Query => Coverage::LeadingColumns,
            Purpose::Schema => Coverage::Exact,
        }
    }
}

/// What the indexes are doing, for the logs. A build blocks writes to its
/// table for as long as it runs, so a stalled-looking indexer has to be
/// explainable from these alone.
#[derive(Clone, PartialEq, Debug)]
pub(crate) enum IndexEvent {
    /// Indexes PostgreSQL reports as unusable, found on a reload.
    Invalid { names: Vec<String> },
    /// What a backfill's finalization owes before the indexer is ready.
    Planned {
        declared: u32,
        missing: Vec<String>,
        rebuilt: Vec<String>,
    },
    Building {
        purpose: Purpose,
        name: String,
        table_name: String,
        is_rebuild: bool,
    },
    Built {
        purpose: Purpose,
        name: String,
        seconds: f64,
    },
    /// The build failed, and whatever it was for runs unindexed meanwhile.
    Failed {
        purpose: Purpose,
        name: String,
        table_name: String,
        columns: Vec<String>,
        error: String,
        /// The SQLSTATE, when the server refused it.
        code: Option<String>,
    },
    ResyncFailed {
        name: String,
        error: String,
        code: Option<String>,
    },
    /// A finalization's builds and the ready timestamp are committed.
    Committed { count: u32, seconds: f64 },
}

pub(crate) type Report = Arc<dyn Fn(IndexEvent) + Send + Sync>;

const SLOW_ON_LARGE_DATABASE: &str = "This can take a long time on a large database.";

fn seconds_text(seconds: f64) -> String {
    format!("{}", (seconds * 100.0).round() / 100.0)
}

/// An indexer on many chains owes over a thousand indexes, one per chain each,
/// and the console prints a list one name per line.
const NAMES_LOGGED: usize = 20;

fn first_names(names: &[String]) -> Vec<String> {
    let mut logged = names.iter().take(NAMES_LOGGED).cloned().collect::<Vec<_>>();
    if names.len() > NAMES_LOGGED {
        logged.push(format!("and {} more", names.len() - NAMES_LOGGED));
    }
    logged
}

fn failure(error: &str, code: Option<&str>) -> Value {
    match code {
        Some(code) => json!({"err": error, "code": code}),
        None => json!({"err": error}),
    }
}

fn log_postgres(logger: &BoundLogger, level: Level, msg: &str, mut params: Value) {
    params["storage"] = json!("postgres");
    logger.log(level, msg, &params);
}

impl IndexEvent {
    pub(crate) fn log(&self, logger: &BoundLogger, pg_schema: &str) {
        if let IndexEvent::Planned { rebuilt, .. } = self
            && !rebuilt.is_empty()
        {
            log_postgres(
                logger,
                Level::WARN,
                &format!(
                    "PostgreSQL reports {} of the indexer's own indexes as invalid, so they \
                         can't serve queries. Rebuilding them.",
                    rebuilt.len()
                ),
                json!({"indexes": rebuilt}),
            );
        }
        let (level, msg, params) = match self {
            IndexEvent::Invalid { names } => (
                Level::WARN,
                format!(
                    "Ignoring invalid PostgreSQL indexes in schema \"{pg_schema}\". They can't \
                     serve queries, so the indexer builds its own alongside them."
                ),
                json!({"indexes": names}),
            ),
            // The line that matters next is the indexer reporting itself ready,
            // which finalization logs.
            IndexEvent::Planned {
                declared, missing, ..
            } if missing.is_empty() => (
                Level::INFO,
                format!(
                    "All {declared} schema indexes are already in place. Marking the indexer \
                     ready."
                ),
                json!({}),
            ),
            IndexEvent::Planned { missing, .. } => (
                Level::INFO,
                format!(
                    "Creating the {} remaining schema indexes before the indexer reports ready. \
                     Writes are paused until they are committed. {SLOW_ON_LARGE_DATABASE}",
                    missing.len()
                ),
                json!({"indexes": first_names(missing)}),
            ),
            IndexEvent::Building {
                purpose,
                name,
                table_name,
                is_rebuild,
            } => {
                let (verb, serving) = match purpose {
                    Purpose::Query => (
                        "Creating index",
                        format!("to serve a getWhere query on \"{table_name}\""),
                    ),
                    Purpose::Schema => (
                        "Creating missing index",
                        "the schema promises but the database no longer has".to_string(),
                    ),
                };
                let verb = if *is_rebuild {
                    "Rebuilding unusable index"
                } else {
                    verb
                };
                (
                    Level::INFO,
                    format!(
                        "{verb} \"{name}\" {serving}. Writes to the table are paused until it \
                         completes. {SLOW_ON_LARGE_DATABASE}"
                    ),
                    json!({}),
                )
            }
            IndexEvent::Built {
                purpose,
                name,
                seconds,
            } => (
                Level::INFO,
                format!(
                    "Index \"{name}\" is ready after {}s.{}",
                    seconds_text(*seconds),
                    match purpose {
                        Purpose::Query => " Resuming indexing.",
                        Purpose::Schema => "",
                    },
                ),
                json!({}),
            ),
            IndexEvent::Failed {
                purpose: Purpose::Query,
                table_name,
                columns,
                error,
                code,
                ..
            } => (
                Level::WARN,
                format!(
                    "Failed to create an index on \"{table_name}\"({}) for a getWhere query. \
                     The query runs without it.",
                    columns
                        .iter()
                        .map(|column| format!("\"{column}\""))
                        .collect::<Vec<_>>()
                        .join(", "),
                ),
                failure(error, code.as_deref()),
            ),
            IndexEvent::Failed {
                purpose: Purpose::Schema,
                name,
                error,
                code,
                ..
            } => (
                Level::WARN,
                format!(
                    "Failed to restore the schema index \"{name}\". Queries relying on it run \
                     unindexed until the next restart."
                ),
                failure(error, code.as_deref()),
            ),
            IndexEvent::ResyncFailed { name, error, code } => (
                Level::TRACE,
                format!(
                    "Could not re-read the index \"{name}\" after a failed build. The next \
                     attempt reads it again."
                ),
                failure(error, code.as_deref()),
            ),
            IndexEvent::Committed { count, seconds } => (
                Level::INFO,
                format!(
                    "Committed {count} schema indexes and the ready timestamp in {}s.",
                    seconds_text(*seconds)
                ),
                json!({}),
            ),
        };
        log_postgres(logger, level, &msg, params);
    }
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Entry {
    pub name: String,
    pub table_name: String,
    /// The table this one is a partition of.
    pub partition_of: Option<String>,
    pub method: String,
    pub columns: Vec<IndexColumn>,
    /// The INCLUDE columns, sorted as a definition's are.
    pub include: Vec<String>,
    pub is_valid: bool,
    pub is_unique: bool,
    /// An index with a WHERE clause only covers rows inside its predicate, so
    /// it can't stand in for the unrestricted index a filter needs. It is the
    /// declared partial index it is named after and no other.
    pub is_partial: bool,
    pub is_expression: bool,
    pub predicate: Option<String>,
}

fn columns_text(columns: &[IndexColumn]) -> String {
    columns
        .iter()
        .map(IndexDefinition::column_key)
        .collect::<Vec<_>>()
        .join(", ")
}

impl Entry {
    /// Postgres prints a predicate back rewritten (a list as
    /// `= ANY (ARRAY[...])`, casts added), so its text can't be compared with
    /// the one the index was created with. The name can: it carries a hash of
    /// the whole identity, predicate included, so a partial index under a
    /// definition's name was built for that predicate.
    fn is_restricted_as(&self, definition: &IndexDefinition) -> bool {
        match &definition.predicate {
            None => !self.is_partial,
            Some(_) => self.is_partial && self.name == definition.name(),
        }
    }

    /// A btree's key columns are ordered, so an index leading with the
    /// requested columns can serve them. The reverse isn't true, which is why
    /// order matters.
    fn leads_with(&self, definition: &IndexDefinition) -> bool {
        definition.columns.len() <= self.columns.len()
            && definition
                .columns
                .iter()
                .zip(&self.columns)
                .all(|(wanted, actual)| wanted == actual)
    }

    /// Why the index can't serve a request, in the order the checks are worth
    /// reporting.
    pub(crate) fn reject_reason(
        &self,
        definition: &IndexDefinition,
        coverage: Coverage,
    ) -> Option<String> {
        if self.table_name != definition.table_name {
            Some(format!("it is on table \"{}\"", self.table_name))
        } else if !self.is_valid {
            Some("PostgreSQL reports it as invalid or not ready".to_string())
        } else if self.is_partial && !self.is_restricted_as(definition) {
            Some(format!(
                "it is partial (WHERE {}), {}",
                self.predicate.as_deref().unwrap_or("..."),
                match &definition.predicate {
                    None => "so it only covers part of the table".to_string(),
                    Some(declared) => format!(
                        "and nothing says those are the rows of the declared WHERE {declared}"
                    ),
                }
            ))
        } else if !self.is_restricted_as(definition) {
            Some("it covers the whole table, unlike the declared partial index".to_string())
        } else if self.is_expression {
            Some("it indexes an expression rather than plain columns".to_string())
        } else if self.method != definition.method {
            Some(format!(
                "it uses the {} access method, not {}",
                self.method, definition.method
            ))
        } else if !self.leads_with(definition) {
            Some(format!(
                "it covers ({}) instead of leading with the requested columns",
                columns_text(&self.columns)
            ))
        } else if coverage == Coverage::Exact && self.columns.len() != definition.columns.len() {
            Some(format!(
                "it covers ({}) rather than exactly the declared columns",
                columns_text(&self.columns)
            ))
        // Included columns never change what a filter can use, so only a
        // declared index is held to them.
        } else if coverage == Coverage::Exact && self.include != definition.include {
            Some(if self.include.is_empty() {
                "it includes no columns, unlike the declared index".to_string()
            } else {
                format!(
                    "it includes ({}) rather than exactly the declared columns",
                    self.include.join(", ")
                )
            })
        } else {
            None
        }
    }

    /// Byte-for-byte what `definition` asks for, valid or not. Decides
    /// ownership, where even an exact-coverage match would be too loose: a
    /// unique index covering the same columns still isn't one the indexer
    /// created.
    fn is_exactly(&self, definition: &IndexDefinition) -> bool {
        self.table_name == definition.table_name
            && self.method == definition.method
            && !self.is_unique
            && self.is_restricted_as(definition)
            && !self.is_expression
            && self.columns == definition.columns
            && self.include == definition.include
    }
}

/// A build the catalog doesn't already cover. `is_rebuild` means an unusable
/// index holds the generated name with exactly this identity, so it can only
/// be one of ours, dropped and built again rather than left to block the name.
#[derive(Debug, PartialEq)]
pub(crate) struct Prepared {
    pub definition: IndexDefinition,
    pub name: String,
    pub is_rebuild: bool,
    pub queries: Vec<String>,
}

#[derive(Default)]
pub(crate) struct Catalog {
    by_name: BTreeMap<String, Entry>,
    /// Coverage is asked per filtered column on every batched getWhere load,
    /// and scanning the whole schema there would make the hot path grow with
    /// it. Answers are memoized and thrown away whenever the catalog moves.
    covered: HashMap<(Coverage, String), bool>,
}

impl Catalog {
    pub(crate) fn new(entries: Vec<Entry>) -> Self {
        Self {
            by_name: entries
                .into_iter()
                .map(|entry| (entry.name.clone(), entry))
                .collect(),
            covered: HashMap::new(),
        }
    }

    fn set(&mut self, entry: Entry) {
        self.by_name.insert(entry.name.clone(), entry);
        self.covered.clear();
    }

    /// Puts one index back in step with the database.
    fn resync(&mut self, name: &str, entries: Vec<Entry>) {
        match entries.into_iter().find(|entry| entry.name == name) {
            Some(entry) => self.set(entry),
            None => {
                self.by_name.remove(name);
                self.covered.clear();
            }
        }
    }

    pub(crate) fn covers(&mut self, definition: &IndexDefinition, coverage: Coverage) -> bool {
        let key = (coverage, definition.key());
        if let Some(&covered) = self.covered.get(&key) {
            return covered;
        }
        let covered = self
            .by_name
            .values()
            .any(|entry| entry.reject_reason(definition, coverage).is_none());
        self.covered.insert(key, covered);
        covered
    }

    pub(crate) fn invalid_names(&self) -> Vec<String> {
        self.by_name
            .values()
            .filter(|entry| !entry.is_valid)
            .map(|entry| entry.name.clone())
            .collect()
    }

    /// `None` when the catalog already covers the definition. Resolving this
    /// before any DDL runs means a name held by an unrelated index fails while
    /// nothing is half-built.
    pub(crate) fn prepare(
        &mut self,
        definition: &IndexDefinition,
        coverage: Coverage,
        pg_schema: &str,
    ) -> Result<Option<Prepared>> {
        if self.covers(definition, coverage) {
            return Ok(None);
        }
        let name = definition.name();
        let create = definition.create_query(pg_schema);
        let (is_rebuild, queries) = match self.by_name.get(&name) {
            None => (false, vec![create]),
            Some(entry) if entry.is_exactly(definition) => {
                (true, vec![drop_query(pg_schema, &name), create])
            }
            // The name is derived from a hash of the full identity, so an index
            // holding it was generated for this exact identity. Anything else
            // under that name is someone else's, and guessing which is worse
            // than stopping.
            Some(entry) => bail!(
                "Cannot create the index \"{name}\" in schema \"{pg_schema}\" for {}. A \
                 different index already holds that name and the indexer can't safely replace \
                 it: {}. Drop that index by hand, then restart the indexer.",
                definition.describe(),
                entry
                    .reject_reason(definition, Coverage::Exact)
                    .unwrap_or_else(|| "it is unique".to_string())
            ),
        };
        Ok(Some(Prepared {
            definition: definition.clone(),
            name,
            is_rebuild,
            queries,
        }))
    }
}

/// The DDL succeeding is not proof the index exists in a form the planner will
/// use: a build can leave an index INVALID, and a name assumed free would have
/// made it a no-op. Verified against `Exact` whatever the request asked for:
/// the index was just created from the definition, so anything short of a
/// byte-for-byte match means Postgres built something else.
fn verify(prepared: &Prepared, entry: Option<Entry>, pg_schema: &str) -> Result<Entry> {
    let reason = match &entry {
        None => Some("PostgreSQL has no such index".to_string()),
        Some(entry) => entry.reject_reason(&prepared.definition, Coverage::Exact),
    };
    match (reason, entry) {
        (None, Some(entry)) => Ok(entry),
        (reason, _) => Err(anyhow!(
            "The index \"{}\" in schema \"{pg_schema}\" is not usable after its DDL ran: {}. It \
             was meant to cover {}. Drop it by hand, then restart the indexer.",
            prepared.name,
            reason.unwrap_or_default(),
            prepared.definition.describe()
        )),
    }
}

/// Another process in the same schema builds the same indexes, and when two
/// creates meet only one of them wins. Both of these say the index is there,
/// which is what was wanted: a unique violation on the catalog's own index when
/// the creates overlapped, "already exists" when one merely followed the other.
fn built_by_another(error: &anyhow::Error) -> bool {
    match sql_state(error) {
        Some("42P07") => true,
        Some("23505") => message_of(error).contains("pg_class_relname_nsp_index"),
        _ => false,
    }
}

pub(crate) trait Db: Send + Sync {
    fn run(&self, sql: &str) -> impl Future<Output = Result<()>> + Send;
    /// The schema's indexes, or the one named.
    fn read(
        &self,
        pg_schema: &str,
        name: Option<&str>,
    ) -> impl Future<Output = Result<Vec<Entry>>> + Send;
}

/// One row per index, its key columns in ordinal order and its INCLUDE columns
/// apart from them: `indkey` lists both, key columns first, and only the first
/// `indnkeyatts` are searched by. An expression column comes back as its
/// printed definition, so an expression index can never be mistaken for a
/// plain-column one.
fn catalog_query(by_name: bool) -> String {
    format!(
        "SELECT
  t.relname::text,
  i.relname::text,
  am.amname::text,
  ix.indisvalid AND ix.indisready,
  ix.indisunique,
  ix.indpred IS NOT NULL,
  ix.indexprs IS NOT NULL,
  pg_get_expr(ix.indpred, ix.indrelid, true),
  array_agg(
    CASE WHEN k.attnum = 0
      THEN pg_get_indexdef(ix.indexrelid, k.ord::int, true)
      ELSE a.attname::text
    END ORDER BY k.ord
  ) FILTER (WHERE k.ord <= ix.indnkeyatts),
  array_agg((ix.indoption[k.ord - 1] & 1) = 1 ORDER BY k.ord)
    FILTER (WHERE k.ord <= ix.indnkeyatts),
  coalesce(
    array_agg(a.attname::text ORDER BY a.attname) FILTER (WHERE k.ord > ix.indnkeyatts),
    '{{}}'
  ),
  parent.relname::text
FROM pg_index ix
JOIN pg_class i ON i.oid = ix.indexrelid
JOIN pg_class t ON t.oid = ix.indrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
JOIN pg_am am ON am.oid = i.relam
JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
LEFT JOIN pg_inherits inh ON inh.inhrelid = t.oid
LEFT JOIN pg_class parent ON parent.oid = inh.inhparent
WHERE n.nspname = $1{}
GROUP BY t.relname, i.relname, am.amname, ix.indisvalid, ix.indisready,
         ix.indisunique, ix.indpred, ix.indrelid, ix.indexrelid, (ix.indexprs IS NOT NULL),
         parent.relname;",
        if by_name { " AND i.relname = $2" } else { "" }
    )
}

fn entry_from_row(row: &Row) -> Result<Entry> {
    let names: Vec<String> = row.try_get(8)?;
    let descending: Vec<bool> = row.try_get(9)?;
    Ok(Entry {
        table_name: row.try_get(0)?,
        partition_of: row.try_get(11)?,
        name: row.try_get(1)?,
        method: row.try_get(2)?,
        is_valid: row.try_get(3)?,
        is_unique: row.try_get(4)?,
        is_partial: row.try_get(5)?,
        is_expression: row.try_get(6)?,
        predicate: row.try_get(7)?,
        include: row.try_get(10)?,
        columns: names
            .into_iter()
            .zip(descending)
            .map(|(name, descending)| IndexColumn {
                name,
                direction: if descending {
                    Direction::Desc
                } else {
                    Direction::Asc
                },
            })
            .collect(),
    })
}

impl Db for PgClient {
    async fn run(&self, sql: &str) -> Result<()> {
        self.batch(sql).await
    }

    async fn read(&self, pg_schema: &str, name: Option<&str>) -> Result<Vec<Entry>> {
        let mut params = vec![Param::Text(pg_schema.to_string())];
        params.extend(name.map(|name| Param::Text(name.to_string())));
        let (rows, _) = self.query(&catalog_query(name.is_some()), &params).await?;
        rows.iter().map(entry_from_row).collect()
    }
}

/// How many indexes a finalization builds at once. One build keeps about one
/// core of the server busy, and two is the default connection budget. A budget
/// set higher is sized for short statements: that many builds at once would each
/// add their own sort memory and disk writes.
const BUILDS_AT_ONCE: usize = 2;

pub(crate) struct Indexes<D> {
    db: D,
    pg_schema: String,
    report: Report,
    catalog: Mutex<Catalog>,
    /// Keyed by coverage as well as identity: an `Exact` request joining an
    /// in-flight `LeadingColumns` one would resolve as soon as that build
    /// decided a leading composite already served it, and the declared index
    /// would never be created.
    inflight: Mutex<HashMap<(Coverage, String), watch::Receiver<()>>>,
    tables: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

/// An in-flight build. Requests that joined it wake when it is dropped, built
/// or not: the build reports its own outcome, and a failed one is retried by
/// the next request rather than by every one that waited on it.
struct Flight<'a, D> {
    indexes: &'a Indexes<D>,
    key: (Coverage, String),
    _done: watch::Sender<()>,
}

impl<D> Drop for Flight<'_, D> {
    fn drop(&mut self) {
        self.indexes.inflight.lock().remove(&self.key);
    }
}

impl<D: Db> Indexes<D> {
    pub(crate) fn new(db: D, pg_schema: String, report: Report) -> Self {
        Self {
            db,
            pg_schema,
            report,
            catalog: Mutex::new(Catalog::default()),
            inflight: Mutex::new(HashMap::new()),
            tables: Mutex::new(HashMap::new()),
        }
    }

    /// Replaces the catalog with the database's, so a restart plans against
    /// what is there rather than what an earlier run built.
    pub(crate) async fn reload(&self) -> Result<()> {
        let catalog = Catalog::new(self.db.read(&self.pg_schema, None).await?);
        let invalid = catalog.invalid_names();
        *self.catalog.lock() = catalog;
        if !invalid.is_empty() {
            (self.report)(IndexEvent::Invalid { names: invalid });
        }
        Ok(())
    }

    /// Every column a btree index on the table or one of its partitions stores,
    /// whatever declared it: the schema, a getWhere filter or the primary key.
    /// An included column counts as much as a key one: it sits in the same
    /// index entry, under the same size limit.
    pub(crate) fn btree_columns(&self, table_name: &str) -> HashSet<String> {
        self.catalog
            .lock()
            .by_name
            .values()
            .filter(|entry| {
                entry.method == BTREE
                    && (entry.table_name == table_name
                        || entry.partition_of.as_deref() == Some(table_name))
            })
            .flat_map(|entry| {
                entry
                    .columns
                    .iter()
                    .map(|column| column.name.clone())
                    .chain(entry.include.iter().cloned())
            })
            .collect()
    }

    pub(crate) fn covers_all(&self, definitions: &[IndexDefinition], coverage: Coverage) -> bool {
        let mut catalog = self.catalog.lock();
        definitions
            .iter()
            .all(|definition| catalog.covers(definition, coverage))
    }

    /// Builds whatever the catalog doesn't cover. Never fails: a failed build
    /// is reported and recorded nowhere, so what it was for runs unindexed and
    /// the next request retries.
    pub(crate) async fn ensure(&self, definitions: Vec<IndexDefinition>, purpose: Purpose) {
        futures_util::future::join_all(
            definitions
                .iter()
                .map(|definition| self.ensure_one(definition, purpose)),
        )
        .await;
    }

    async fn ensure_one(&self, definition: &IndexDefinition, purpose: Purpose) {
        let coverage = purpose.coverage();
        let key = (coverage, definition.key());
        let joined = {
            let mut inflight = self.inflight.lock();
            if self.catalog.lock().covers(definition, coverage) {
                return;
            }
            match inflight.get(&key) {
                Some(done) => Err(done.clone()),
                None => {
                    let (sender, receiver) = watch::channel(());
                    inflight.insert(key.clone(), receiver);
                    Ok(sender)
                }
            }
        };
        let _flight = match joined {
            Ok(sender) => Flight {
                indexes: self,
                key,
                _done: sender,
            },
            Err(mut done) => {
                let _ = done.changed().await;
                return;
            }
        };
        let table = self
            .tables
            .lock()
            .entry(definition.table_name.clone())
            .or_default()
            .clone();
        let _turn = table.lock().await;

        // Planned only now: a build queued behind another on the same table may
        // have been covered meanwhile.
        let planned = self
            .catalog
            .lock()
            .prepare(definition, coverage, &self.pg_schema);
        let outcome = match planned {
            Ok(None) => return,
            Ok(Some(prepared)) => {
                (self.report)(IndexEvent::Building {
                    purpose,
                    name: prepared.name.clone(),
                    table_name: definition.table_name.clone(),
                    is_rebuild: prepared.is_rebuild,
                });
                let start = Instant::now();
                self.build(&prepared).await.map(|()| {
                    (self.report)(IndexEvent::Built {
                        purpose,
                        name: prepared.name,
                        seconds: start.elapsed().as_secs_f64(),
                    })
                })
            }
            Err(error) => Err(error),
        };
        if let Err(error) = outcome {
            let name = definition.name();
            if !built_by_another(&error) {
                (self.report)(IndexEvent::Failed {
                    purpose,
                    name: name.clone(),
                    table_name: definition.table_name.clone(),
                    columns: definition
                        .columns
                        .iter()
                        .map(|column| column.name.clone())
                        .collect(),
                    error: message_of(&error),
                    code: sql_state(&error).map(str::to_string),
                });
            }
            self.resync(&name).await;
        }
    }

    /// Builds every declared index the catalog doesn't hold exactly,
    /// `BUILDS_AT_ONCE` at a time and each committed on its own. A failure
    /// starts no further build, and one already running is waited for: whatever
    /// got built stays built and recorded, so the retry owes only the rest.
    /// Returns how many it built.
    ///
    /// Two may be on the same table, unlike in `ensure`: each missing index is
    /// planned up front, and PostgreSQL lets plain creates share a table.
    ///
    /// Not serialised with `ensure`: it runs with processing paused, so no
    /// getWhere can be building alongside it. A sibling process driving other
    /// chains of the same schema can, though: it builds the same indexes at
    /// the same moment, which is why a lost create is re-read rather than taken
    /// as a failure.
    pub(crate) async fn finalize(&self, definitions: Vec<IndexDefinition>) -> Result<usize> {
        // `Exact`, so the set built here is decided by the schema alone.
        let missing = {
            let mut catalog = self.catalog.lock();
            definitions
                .iter()
                .filter_map(|definition| {
                    catalog
                        .prepare(definition, Coverage::Exact, &self.pg_schema)
                        .transpose()
                })
                .collect::<Result<Vec<_>>>()?
        };
        if !definitions.is_empty() {
            (self.report)(IndexEvent::Planned {
                declared: count_to_js(definitions.len()),
                missing: missing
                    .iter()
                    .map(|prepared| prepared.name.clone())
                    .collect(),
                rebuilt: missing
                    .iter()
                    .filter(|prepared| prepared.is_rebuild)
                    .map(|prepared| prepared.name.clone())
                    .collect(),
            });
        }
        let count = missing.len();
        let has_failed = &AtomicBool::new(false);
        stream::iter(missing)
            .map(|prepared| async move {
                if has_failed.load(Ordering::Relaxed) {
                    return Ok(());
                }
                let outcome = self.build_unless_a_sibling_did(&prepared).await;
                has_failed.fetch_or(outcome.is_err(), Ordering::Relaxed);
                outcome
            })
            .buffer_unordered(BUILDS_AT_ONCE)
            // Every outcome rather than stopping at the first failure, which
            // would drop the build beside it before it is recorded.
            .collect::<Vec<_>>()
            .await
            .into_iter()
            .collect::<Result<()>>()?;
        Ok(count)
    }

    /// Whether the re-read left anything to do is what says if a failed build
    /// is a failure at all: a sibling building the same index leaves none, and
    /// stopping the backfill over it would stop an indexer for having been
    /// beaten to its own work.
    async fn build_unless_a_sibling_did(&self, prepared: &Prepared) -> Result<()> {
        let Err(error) = self.build(prepared).await else {
            return Ok(());
        };
        self.resync(&prepared.name).await;
        let still_missing = self
            .catalog
            .lock()
            .prepare(&prepared.definition, Coverage::Exact, &self.pg_schema)?
            .is_some();
        if still_missing { Err(error) } else { Ok(()) }
    }

    /// Runs the DDL and reads the index back before it counts as existing.
    /// Statements go one at a time: a rebuild's DROP has to land before its
    /// CREATE.
    async fn build(&self, prepared: &Prepared) -> Result<()> {
        for query in &prepared.queries {
            self.db.run(query).await.map_err(|error| {
                if sql_state(&error) == Some(index_row::PROGRAM_LIMIT_EXCEEDED) {
                    error.context(Explained(index_row::explain_build(&prepared.definition)))
                } else {
                    error
                }
            })?;
        }
        let entry = self
            .db
            .read(&self.pg_schema, Some(&prepared.name))
            .await?
            .into_iter()
            .find(|entry| entry.name == prepared.name);
        let entry = verify(prepared, entry, &self.pg_schema)?;
        self.catalog.lock().set(entry);
        Ok(())
    }

    /// The DDL runs outside a transaction, so a create can commit and its
    /// read-back still fail. Re-reading the index puts the catalog back in
    /// step, so the next attempt plans against the database instead of
    /// retrying a create that can only raise "already exists". If this read
    /// fails too, the next attempt wastes a create before landing here again.
    async fn resync(&self, name: &str) {
        match self.db.read(&self.pg_schema, Some(name)).await {
            Ok(entries) => self.catalog.lock().resync(name, entries),
            Err(error) => (self.report)(IndexEvent::ResyncFailed {
                name: name.to_string(),
                error: message_of(&error),
                code: sql_state(&error).map(str::to_string),
            }),
        }
    }

    pub(crate) fn report(&self, event: IndexEvent) {
        (self.report)(event)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::sync::atomic::AtomicUsize;

    use futures_util::future::join;

    use super::*;
    use crate::storage::postgres::index_definition::BTREE;

    const SCHEMA: &str = "test_schema";

    fn column(name: &str) -> IndexColumn {
        IndexColumn {
            name: name.to_string(),
            direction: Direction::Asc,
        }
    }

    fn single(table_name: &str, name: &str) -> IndexDefinition {
        IndexDefinition {
            table_name: table_name.to_string(),
            columns: vec![column(name)],
            include: Vec::new(),
            predicate: None,
            method: BTREE.to_string(),
        }
    }

    fn composite(table_name: &str, names: &[&str]) -> IndexDefinition {
        IndexDefinition {
            table_name: table_name.to_string(),
            columns: names.iter().map(|name| column(name)).collect(),
            include: Vec::new(),
            predicate: None,
            method: BTREE.to_string(),
        }
    }

    fn including(definition: IndexDefinition, include: &[&str]) -> IndexDefinition {
        IndexDefinition {
            include: include.iter().map(|column| column.to_string()).collect(),
            ..definition
        }
    }

    /// An index as the indexer itself would have built it.
    fn built(definition: &IndexDefinition, name: &str) -> Entry {
        Entry {
            name: name.to_string(),
            table_name: definition.table_name.clone(),
            partition_of: None,
            method: definition.method.clone(),
            columns: definition.columns.clone(),
            include: definition.include.clone(),
            is_valid: true,
            is_unique: false,
            is_partial: false,
            is_expression: false,
            predicate: None,
        }
    }

    fn owner() -> IndexDefinition {
        single("Token", "owner_id")
    }

    fn minted() -> IndexDefinition {
        single("Token", "minted_at")
    }

    /// A database that builds exactly what each statement asks for, and can be
    /// told to fail one.
    #[derive(Default)]
    struct Fake {
        entries: Mutex<Vec<Entry>>,
        statements: Mutex<Vec<String>>,
        /// Index names whose CREATE fails.
        refused: Mutex<HashSet<String>>,
        /// How many of the next reads of a single index fail.
        failing_reads: AtomicUsize,
        running: AtomicUsize,
        most_running: AtomicUsize,
        known: Vec<IndexDefinition>,
    }

    impl Fake {
        fn knowing(known: Vec<IndexDefinition>, entries: Vec<Entry>) -> Self {
            Self {
                known,
                entries: Mutex::new(entries),
                ..Default::default()
            }
        }

        fn creates(&self) -> usize {
            self.statements
                .lock()
                .iter()
                .filter(|statement| statement.starts_with("CREATE"))
                .count()
        }
    }

    impl Db for Fake {
        async fn run(&self, sql: &str) -> Result<()> {
            self.statements.lock().push(sql.to_string());
            let running = self.running.fetch_add(1, Ordering::SeqCst) + 1;
            self.most_running.fetch_max(running, Ordering::SeqCst);
            // Leaves room for anything that could run alongside to start.
            for _ in 0..8 {
                tokio::task::yield_now().await;
            }
            self.running.fetch_sub(1, Ordering::SeqCst);
            let mut entries = self.entries.lock();
            if let Some(definition) = self
                .known
                .iter()
                .find(|definition| definition.create_query(SCHEMA) == sql)
            {
                let name = definition.name();
                if self.refused.lock().contains(&name) {
                    bail!("permission denied for table {}", definition.table_name);
                }
                entries.push(built(definition, &name));
            } else {
                entries.retain(|entry| drop_query(SCHEMA, &entry.name) != sql);
            }
            Ok(())
        }

        async fn read(&self, _pg_schema: &str, name: Option<&str>) -> Result<Vec<Entry>> {
            if name.is_some()
                && self
                    .failing_reads
                    .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
                    .is_ok()
            {
                bail!("connection terminated unexpectedly");
            }
            Ok(self
                .entries
                .lock()
                .iter()
                .filter(|entry| name.is_none_or(|name| entry.name == name))
                .cloned()
                .collect())
        }
    }

    type Events = Arc<Mutex<Vec<IndexEvent>>>;

    async fn indexes(fake: Fake) -> (Indexes<Fake>, Events) {
        let events: Events = Default::default();
        let sink = events.clone();
        let indexes = Indexes::new(
            fake,
            SCHEMA.to_string(),
            Arc::new(move |event| sink.lock().push(event)),
        );
        indexes.reload().await.unwrap();
        (indexes, events)
    }

    fn names(indexes: &Indexes<impl Db>) -> Vec<String> {
        let mut names = indexes
            .catalog
            .lock()
            .by_name
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        names.sort();
        names
    }

    fn kinds(events: &Events) -> Vec<&'static str> {
        events
            .lock()
            .iter()
            .map(|event| match event {
                IndexEvent::Invalid { .. } => "invalid",
                IndexEvent::Planned { .. } => "planned",
                IndexEvent::Building { .. } => "building",
                IndexEvent::Built { .. } => "built",
                IndexEvent::Failed { .. } => "failed",
                IndexEvent::ResyncFailed { .. } => "resync failed",
                IndexEvent::Committed { .. } => "committed",
            })
            .collect()
    }

    fn reasons(entry: &Entry, definitions: &[IndexDefinition]) -> Vec<Option<String>> {
        definitions
            .iter()
            .map(|definition| entry.reject_reason(definition, Coverage::LeadingColumns))
            .collect()
    }

    #[test]
    fn an_index_serves_a_request_only_when_it_is_usable_for_it() {
        let legacy = built(&owner(), "Token_owner_id");
        let cases = [
            legacy.clone(),
            Entry {
                is_valid: false,
                ..legacy.clone()
            },
            Entry {
                is_partial: true,
                predicate: Some("(owner_id IS NOT NULL)".to_string()),
                ..legacy.clone()
            },
            Entry {
                is_expression: true,
                columns: vec![column("lower(owner_id)")],
                ..legacy.clone()
            },
            Entry {
                method: "hash".to_string(),
                ..legacy.clone()
            },
            Entry {
                table_name: "Transfer".to_string(),
                ..legacy
            },
        ];
        assert_eq!(
            cases
                .iter()
                .map(|entry| entry.reject_reason(&owner(), Coverage::LeadingColumns))
                .collect::<Vec<_>>(),
            vec![
                None,
                Some("PostgreSQL reports it as invalid or not ready".to_string()),
                Some(
                    "it is partial (WHERE (owner_id IS NOT NULL)), so it only covers part of the \
                     table"
                        .to_string()
                ),
                Some("it indexes an expression rather than plain columns".to_string()),
                Some("it uses the hash access method, not btree".to_string()),
                Some("it is on table \"Transfer\"".to_string()),
            ]
        );
    }

    /// A btree on (a, b) is sorted by `a` first, so it serves everything a
    /// btree on (a) does, for a getWhere. Nothing in it is ordered by `b`
    /// alone, and a declared index is held to exactly what it declares.
    #[test]
    fn a_composite_stands_in_for_its_leading_column_only() {
        let entry = built(&composite("Token", &["a", "b"]), "Token_a_b");
        assert_eq!(
            (
                reasons(&entry, &[single("Token", "a"), single("Token", "b")]),
                entry.reject_reason(&single("Token", "a"), Coverage::Exact),
            ),
            (
                vec![
                    None,
                    Some(
                        "it covers (a, b) instead of leading with the requested columns"
                            .to_string()
                    )
                ],
                Some("it covers (a, b) rather than exactly the declared columns".to_string()),
            )
        );
    }

    /// An index is searched by its key alone, so what it includes can't keep
    /// it from serving a getWhere. A declared index is a promise about what
    /// the index carries too: one that includes other columns, or none, would
    /// leave the queries it was declared for reading the table.
    #[test]
    fn included_columns_matter_to_a_declared_index_and_not_to_a_query() {
        let plain = single("Token", "owner_id");
        let covering = including(plain.clone(), &["balance"]);
        let verdicts = |entry: &Entry, definition: &IndexDefinition| {
            (
                entry.reject_reason(definition, Coverage::LeadingColumns),
                entry.reject_reason(definition, Coverage::Exact),
                entry.is_exactly(definition),
            )
        };
        let built_covering = built(&covering, "covering");
        let built_plain = built(&plain, "plain");
        assert_eq!(
            [
                verdicts(&built_covering, &covering),
                verdicts(&built_covering, &plain),
                verdicts(&built_plain, &covering),
                verdicts(&built_covering, &including(plain.clone(), &["tokenId"])),
            ],
            [
                (None, None, true),
                (
                    None,
                    Some(
                        "it includes (balance) rather than exactly the declared columns"
                            .to_string()
                    ),
                    false
                ),
                (
                    None,
                    Some("it includes no columns, unlike the declared index".to_string()),
                    false
                ),
                (
                    None,
                    Some(
                        "it includes (balance) rather than exactly the declared columns"
                            .to_string()
                    ),
                    false
                ),
            ]
        );
    }

    /// A plain index and a covering one over the same key are both declared,
    /// so both are built, on a database holding either or neither.
    #[test]
    fn a_covering_index_is_built_alongside_the_plain_one_over_its_key() {
        let plain = single("Token", "owner_id");
        let covering = including(plain.clone(), &["balance"]);
        let planned = |entries: Vec<Entry>| {
            let mut catalog = Catalog::new(entries);
            [&plain, &covering].map(|definition| {
                catalog
                    .prepare(definition, Coverage::Exact, SCHEMA)
                    .unwrap()
                    .map(|prepared| prepared.queries)
            })
        };
        let create_plain = Some(vec![plain.create_query(SCHEMA)]);
        let create_covering = Some(vec![covering.create_query(SCHEMA)]);
        assert_eq!(
            [
                planned(vec![]),
                planned(vec![built(&plain, &plain.name())]),
                planned(vec![built(&covering, &covering.name())]),
            ],
            [
                [create_plain.clone(), create_covering.clone()],
                [None, create_covering],
                [create_plain, None],
            ]
        );
    }

    /// A declared partial index is the one built under its name: an index over
    /// the whole table, or one restricted to other rows, leaves it to be
    /// built. Neither serves a getWhere, and the whole-table index a schema
    /// declares next to it is built all the same.
    #[test]
    fn a_partial_index_is_only_the_one_built_for_its_predicate() {
        let whole = single("Tx", "safe_id");
        let restricted_to = |predicate: &str| IndexDefinition {
            predicate: Some(predicate.to_string()),
            ..whole.clone()
        };
        let executed = restricted_to("\"isExecuted\" = true");
        let pending = restricted_to("\"isExecuted\" = false");
        let as_postgres_reports = |definition: &IndexDefinition| Entry {
            is_partial: true,
            predicate: Some("(\"isExecuted\" = true)".to_string()),
            ..built(definition, &definition.name())
        };
        let built_executed = as_postgres_reports(&executed);
        let verdicts = |entry: &Entry, definition: &IndexDefinition| {
            (
                entry.reject_reason(definition, Coverage::Exact),
                entry.is_exactly(definition),
            )
        };
        let planned = |entries: Vec<Entry>| {
            let mut catalog = Catalog::new(entries);
            [&whole, &executed, &pending].map(|definition| {
                catalog
                    .prepare(definition, Coverage::Exact, SCHEMA)
                    .unwrap()
                    .is_some()
            })
        };
        assert_eq!(
            (
                [
                    verdicts(&built_executed, &executed),
                    verdicts(&built_executed, &pending),
                    verdicts(&built_executed, &whole),
                    verdicts(&built(&whole, &whole.name()), &executed),
                ],
                built_executed.reject_reason(&whole, Coverage::LeadingColumns),
                planned(vec![]),
                planned(vec![built_executed.clone()]),
                planned(vec![built(&whole, &whole.name())]),
            ),
            (
                [
                    (None, true),
                    (
                        Some(
                            "it is partial (WHERE (\"isExecuted\" = true)), and nothing says those are the \
                             rows of the declared WHERE \"isExecuted\" = false"
                                .to_string()
                        ),
                        false
                    ),
                    (
                        Some(
                            "it is partial (WHERE (\"isExecuted\" = true)), so it only covers part of the \
                             table"
                                .to_string()
                        ),
                        false
                    ),
                    (
                        Some(
                            "it covers the whole table, unlike the declared partial index"
                                .to_string()
                        ),
                        false
                    ),
                ],
                Some(
                    "it is partial (WHERE (\"isExecuted\" = true)), so it only covers part of the table"
                        .to_string()
                ),
                [true, true, true],
                [true, false, true],
                [false, true, true],
            )
        );
    }

    /// An unusable index under a partial definition's name is the indexer's
    /// own, so it is rebuilt rather than refused.
    #[test]
    fn an_invalid_partial_index_is_rebuilt_under_its_name() {
        let definition = IndexDefinition {
            predicate: Some("\"isExecuted\" = true".to_string()),
            ..single("Tx", "safe_id")
        };
        let mut catalog = Catalog::new(vec![Entry {
            is_partial: true,
            is_valid: false,
            predicate: Some("(\"isExecuted\" = true)".to_string()),
            ..built(&definition, &definition.name())
        }]);
        assert_eq!(
            catalog
                .prepare(&definition, Coverage::Exact, SCHEMA)
                .unwrap(),
            Some(Prepared {
                name: definition.name(),
                is_rebuild: true,
                queries: vec![
                    drop_query(SCHEMA, &definition.name()),
                    definition.create_query(SCHEMA)
                ],
                definition,
            })
        );
    }

    #[test]
    fn coverage_is_looked_up_across_the_schema_and_never_answered_stale() {
        let mut catalog = Catalog::new(vec![
            built(&composite("Token", &["a", "b"]), "Token_a_b"),
            built(&single("Transfer", "b"), "Transfer_b"),
        ]);
        let before = catalog.covers(&single("Token", "b"), Coverage::LeadingColumns);
        catalog.set(built(&single("Token", "b"), "Token_b"));
        let after_build = catalog.covers(&single("Token", "b"), Coverage::LeadingColumns);
        catalog.resync("Token_b", vec![]);
        let after_drop = catalog.covers(&single("Token", "b"), Coverage::LeadingColumns);
        assert_eq!((before, after_build, after_drop), (false, true, false));
    }

    #[test]
    fn a_build_is_planned_only_for_what_is_missing() {
        let name = owner().name();
        let plan = |entries: Vec<Entry>| {
            Catalog::new(entries)
                .prepare(&owner(), Coverage::LeadingColumns, SCHEMA)
                .map(|prepared| prepared.map(|prepared| (prepared.is_rebuild, prepared.queries)))
                .map_err(|error| error.to_string())
        };
        let create = owner().create_query(SCHEMA);
        assert_eq!(
            [
                plan(vec![built(&owner(), "Token_owner_id")]),
                plan(vec![]),
                plan(vec![Entry {
                    is_valid: false,
                    ..built(&owner(), &name)
                }]),
                plan(vec![Entry {
                    is_valid: false,
                    is_unique: true,
                    ..built(&owner(), &name)
                }]),
            ],
            [
                Ok(None),
                Ok(Some((false, vec![create.clone()]))),
                // An invalid index holding the generated name with exactly this
                // identity can only be one the indexer built.
                Ok(Some((true, vec![drop_query(SCHEMA, &name), create]))),
                Err(format!(
                    "Cannot create the index \"{name}\" in schema \"{SCHEMA}\" for \
                     Token(owner_id) using btree. A different index already holds that name and \
                     the indexer can't safely replace it: PostgreSQL reports it as invalid or \
                     not ready. Drop that index by hand, then restart the indexer."
                )),
            ]
        );
    }

    /// The composite leads with `a`, so matching declared indexes on leading
    /// columns would skip the single-column one on a database that already has
    /// the composite, while a fresh database built both.
    #[test]
    fn a_declared_schema_reaches_the_same_indexes_on_any_database() {
        let declared = [single("Token", "a"), composite("Token", &["a", "b"])];
        let reconciled = |entries: Vec<Entry>| {
            let mut catalog = Catalog::new(entries.clone());
            let mut names = entries
                .into_iter()
                .map(|entry| entry.name)
                .chain(declared.iter().filter_map(|definition| {
                    catalog
                        .prepare(definition, Coverage::Exact, SCHEMA)
                        .unwrap()
                        .map(|prepared| prepared.name)
                }))
                .collect::<Vec<_>>();
            names.sort();
            names
        };
        let upgraded = vec![built(&declared[1], &declared[1].name())];
        assert_eq!(reconciled(vec![]), reconciled(upgraded));
    }

    #[test]
    fn a_build_counts_only_once_postgres_reports_it_back_usable() {
        let prepared = Catalog::default()
            .prepare(&owner(), Coverage::LeadingColumns, SCHEMA)
            .unwrap()
            .unwrap();
        let reason = |entry| {
            verify(&prepared, entry, SCHEMA)
                .map(|entry| entry.name)
                .map_err(|error| error.to_string())
        };
        assert_eq!(
            [
                reason(Some(built(&owner(), &prepared.name))),
                reason(None),
                reason(Some(Entry {
                    is_valid: false,
                    ..built(&owner(), &prepared.name)
                })),
            ],
            [
                Ok(prepared.name.clone()),
                Err(format!(
                    "The index \"{}\" in schema \"{SCHEMA}\" is not usable after its DDL ran: \
                     PostgreSQL has no such index. It was meant to cover Token(owner_id) using \
                     btree. Drop it by hand, then restart the indexer.",
                    prepared.name
                )),
                Err(format!(
                    "The index \"{}\" in schema \"{SCHEMA}\" is not usable after its DDL ran: \
                     PostgreSQL reports it as invalid or not ready. It was meant to cover \
                     Token(owner_id) using btree. Drop it by hand, then restart the indexer.",
                    prepared.name
                )),
            ]
        );
    }

    #[tokio::test]
    async fn concurrent_requests_for_one_index_share_its_build() {
        let fake = Fake::knowing(vec![owner()], vec![]);
        fake.refused.lock().insert(owner().name());
        let (indexes, events) = indexes(fake).await;
        join(
            indexes.ensure(vec![owner()], Purpose::Query),
            indexes.ensure(vec![owner()], Purpose::Query),
        )
        .await;
        assert_eq!(
            (indexes.db.creates(), kinds(&events)),
            (1, vec!["building", "failed"])
        );
    }

    #[tokio::test]
    async fn builds_on_one_table_run_one_at_a_time() {
        let transfer = single("Transfer", "owner_id");
        let most_running = |definitions: Vec<IndexDefinition>| async {
            let (indexes, _) = indexes(Fake::knowing(definitions.clone(), vec![])).await;
            indexes.ensure(definitions, Purpose::Query).await;
            indexes.db.most_running.load(Ordering::SeqCst)
        };
        assert_eq!(
            (
                most_running(vec![owner(), minted()]).await,
                most_running(vec![owner(), transfer]).await,
            ),
            (1, 2)
        );
    }

    #[tokio::test]
    async fn a_leading_composite_serves_a_query_but_not_a_declared_index() {
        let wide = composite("Token", &["owner_id", "minted_at"]);
        let (indexes, _) = indexes(Fake::knowing(
            vec![owner()],
            vec![built(&wide, "Token_owner_id_minted_at")],
        ))
        .await;
        join(
            indexes.ensure(vec![owner()], Purpose::Query),
            indexes.ensure(vec![owner()], Purpose::Schema),
        )
        .await;
        assert_eq!(
            (indexes.db.creates(), names(&indexes)),
            (
                1,
                vec![owner().name(), "Token_owner_id_minted_at".to_string()]
            )
        );
    }

    /// Both wait behind the composite's build on the same table. The query is
    /// then served by the composite; had the declared request joined its
    /// flight, it would have resolved with it and never been built.
    #[tokio::test]
    async fn a_declared_index_never_joins_a_query_for_the_same_column() {
        let wide = composite("Token", &["owner_id", "minted_at"]);
        let (indexes, _) = indexes(Fake::knowing(vec![owner(), wide.clone()], vec![])).await;
        futures_util::join!(
            indexes.ensure(vec![wide.clone()], Purpose::Schema),
            indexes.ensure(vec![owner()], Purpose::Query),
            indexes.ensure(vec![owner()], Purpose::Schema),
        );
        assert_eq!(names(&indexes), {
            let mut names = vec![owner().name(), wide.name()];
            names.sort();
            names
        });
    }

    #[tokio::test]
    async fn a_failed_build_is_reported_and_retried_on_the_next_request() {
        let fake = Fake::knowing(vec![owner()], vec![]);
        fake.refused.lock().insert(owner().name());
        let (indexes, events) = indexes(fake).await;
        indexes.ensure(vec![owner()], Purpose::Query).await;
        let after_failure = names(&indexes);
        indexes.db.refused.lock().clear();
        indexes.ensure(vec![owner()], Purpose::Query).await;
        assert_eq!(
            (after_failure, names(&indexes), kinds(&events)),
            (
                vec![],
                vec![owner().name()],
                vec!["building", "failed", "building", "built"]
            )
        );
    }

    #[tokio::test]
    async fn an_index_built_before_its_read_back_failed_is_not_built_again() {
        let fake = Fake::knowing(vec![owner()], vec![]);
        fake.failing_reads.store(1, Ordering::SeqCst);
        let (indexes, _) = indexes(fake).await;
        indexes.ensure(vec![owner()], Purpose::Query).await;
        indexes.ensure(vec![owner()], Purpose::Query).await;
        assert_eq!(
            (indexes.db.creates(), names(&indexes)),
            (1, vec![owner().name()])
        );
    }

    #[tokio::test]
    async fn a_finalization_builds_two_at_once_on_one_table() {
        let declared = vec![owner(), minted(), single("Token", "burnt_at")];
        let (indexes, _) = indexes(Fake::knowing(declared.clone(), vec![])).await;
        let built = indexes.finalize(declared).await.unwrap();
        assert_eq!(
            (built, indexes.db.most_running.load(Ordering::SeqCst)),
            (3, 2)
        );
    }

    /// The build beside the failed one is waited for and recorded, and the one
    /// after them never starts.
    #[tokio::test]
    async fn a_finalization_keeps_what_it_built_and_retries_only_the_rest() {
        let declared = vec![minted(), owner(), single("Token", "burnt_at")];
        let fake = Fake::knowing(declared.clone(), vec![]);
        fake.refused.lock().insert(minted().name());
        let (indexes, _) = indexes(fake).await;
        let failed = indexes.finalize(declared.clone()).await.is_err();
        let after_failure = names(&indexes);
        indexes.db.refused.lock().clear();
        let built = indexes.finalize(declared).await.unwrap();
        assert_eq!(
            (failed, after_failure, built, indexes.db.creates()),
            (true, vec![owner().name()], 2, 4)
        );
    }

    #[tokio::test]
    async fn a_reload_replaces_the_catalog_and_reports_unusable_indexes() {
        let (indexes, events) = indexes(Fake::knowing(vec![owner()], vec![])).await;
        indexes.ensure(vec![owner()], Purpose::Query).await;
        *indexes.db.entries.lock() = vec![Entry {
            is_valid: false,
            ..built(&minted(), "Token_minted_at")
        }];
        indexes.reload().await.unwrap();
        assert_eq!(
            (names(&indexes), events.lock().last().cloned()),
            (
                vec!["Token_minted_at".to_string()],
                Some(IndexEvent::Invalid {
                    names: vec!["Token_minted_at".to_string()]
                })
            )
        );
    }

    #[test]
    fn events_log_through_the_run_logger_with_its_bound_fields() {
        let logger = crate::logger::Logger::make_in_memory();
        let bound = logger.bind(vec![r#"{"run":"a"}"#.to_string()]);
        let failed = |purpose, code: Option<&str>| IndexEvent::Failed {
            purpose,
            name: "Token_owner".to_string(),
            table_name: "Token".to_string(),
            columns: vec!["owner".to_string(), "id".to_string()],
            error: "boom".to_string(),
            code: code.map(str::to_string),
        };
        for event in [
            IndexEvent::Invalid {
                names: vec!["A_b".to_string()],
            },
            IndexEvent::Planned {
                declared: 2,
                missing: vec!["A_b".to_string()],
                rebuilt: vec!["A_c".to_string()],
            },
            IndexEvent::Planned {
                declared: 1,
                missing: vec![],
                rebuilt: vec![],
            },
            IndexEvent::Planned {
                declared: 1512,
                missing: vec!["A_b".to_string(); 1512],
                rebuilt: vec![],
            },
            IndexEvent::Building {
                purpose: Purpose::Query,
                name: "A_b".to_string(),
                table_name: "A".to_string(),
                is_rebuild: false,
            },
            IndexEvent::Building {
                purpose: Purpose::Schema,
                name: "A_b".to_string(),
                table_name: "A".to_string(),
                is_rebuild: true,
            },
            IndexEvent::Built {
                purpose: Purpose::Query,
                name: "A_b".to_string(),
                seconds: 1.234,
            },
            IndexEvent::Built {
                purpose: Purpose::Schema,
                name: "A_b".to_string(),
                seconds: 2.0,
            },
            failed(Purpose::Query, Some("42703")),
            failed(Purpose::Schema, None),
            IndexEvent::ResyncFailed {
                name: "A_b".to_string(),
                error: "gone".to_string(),
                code: None,
            },
            IndexEvent::Committed {
                count: 3,
                seconds: 0.5,
            },
        ] {
            event.log(&bound, SCHEMA);
        }
        let slow = "This can take a long time on a large database.";
        let mut first_of_many = vec!["A_b"; 20];
        first_of_many.push("and 1492 more");
        assert_eq!(
            logger.in_memory_lines(),
            vec![
                serde_json::json!({"level": "warn", "msg": "Ignoring invalid PostgreSQL indexes in schema \"test_schema\". They can't serve queries, so the indexer builds its own alongside them.", "run": "a", "storage": "postgres", "indexes": ["A_b"]}),
                serde_json::json!({"level": "warn", "msg": "PostgreSQL reports 1 of the indexer's own indexes as invalid, so they can't serve queries. Rebuilding them.", "run": "a", "storage": "postgres", "indexes": ["A_c"]}),
                serde_json::json!({"level": "info", "msg": format!("Creating the 1 remaining schema indexes before the indexer reports ready. Writes are paused until they are committed. {slow}"), "run": "a", "storage": "postgres", "indexes": ["A_b"]}),
                serde_json::json!({"level": "info", "msg": "All 1 schema indexes are already in place. Marking the indexer ready.", "run": "a", "storage": "postgres"}),
                serde_json::json!({"level": "info", "msg": format!("Creating the 1512 remaining schema indexes before the indexer reports ready. Writes are paused until they are committed. {slow}"), "run": "a", "storage": "postgres", "indexes": first_of_many}),
                serde_json::json!({"level": "info", "msg": format!("Creating index \"A_b\" to serve a getWhere query on \"A\". Writes to the table are paused until it completes. {slow}"), "run": "a", "storage": "postgres"}),
                serde_json::json!({"level": "info", "msg": format!("Rebuilding unusable index \"A_b\" the schema promises but the database no longer has. Writes to the table are paused until it completes. {slow}"), "run": "a", "storage": "postgres"}),
                serde_json::json!({"level": "info", "msg": "Index \"A_b\" is ready after 1.23s. Resuming indexing.", "run": "a", "storage": "postgres"}),
                serde_json::json!({"level": "info", "msg": "Index \"A_b\" is ready after 2s.", "run": "a", "storage": "postgres"}),
                serde_json::json!({"level": "warn", "msg": "Failed to create an index on \"Token\"(\"owner\", \"id\") for a getWhere query. The query runs without it.", "run": "a", "storage": "postgres", "err": "boom", "code": "42703"}),
                serde_json::json!({"level": "warn", "msg": "Failed to restore the schema index \"Token_owner\". Queries relying on it run unindexed until the next restart.", "run": "a", "storage": "postgres", "err": "boom"}),
                serde_json::json!({"level": "trace", "msg": "Could not re-read the index \"A_b\" after a failed build. The next attempt reads it again.", "run": "a", "storage": "postgres", "err": "gone"}),
                serde_json::json!({"level": "info", "msg": "Committed 3 schema indexes and the ready timestamp in 0.5s.", "run": "a", "storage": "postgres"}),
            ]
        );
    }
}

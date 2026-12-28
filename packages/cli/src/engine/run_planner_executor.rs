//! Hands the planner what JavaScript did and what storage answered, off the JavaScript
//! thread, and does what it plans.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use anyhow::{Context, Result};

use super::entities::filter::Filter;
use super::entities::value::Key;
use super::entities::{Found, Table};
use super::entity_reads::describe;
use super::entity_rows::StagedChanges;
use super::host::{FilterKind, HandedOver, HostRequest, Refusal, RowTable, WrittenRows};
use super::run_filters::{FiltersWanted, NamedFilter};
use super::run_planner::{
    Named, Plan, PlannerInput, RowsWanted, RunPlanner, RunsHandedOver, StoredRows, WrittenRow,
};
use super::tasks::{Failure, Outcome};
use super::{Engine, TaskError, failing_on_panic};
use crate::entity_filter::Condition;
use crate::js_number::{chain_id_from_js, count_to_js};
use crate::storage::postgres::error::message_of;

/// JavaScript numbers its events from here.
const FIRST_POSITION: u64 = 1;

struct RowsOfEngine<'a>(&'a Engine);

impl StoredRows for RowsOfEngine<'_> {
    fn find(&mut self, table: Table, key: &Key, until: u64) -> Found<StagedChanges> {
        let mut state = self.0.state();
        match state.planning.rows_stored.get(table, &key.as_ref()) {
            Some(row) => Found::Known(row),
            None => state.entities.want(table, &key.as_ref(), until),
        }
    }

    fn store(&mut self, rows: &mut dyn Iterator<Item = (Table, &Key, &WrittenRow)>) {
        let mut state = self.0.state();
        for (table, key, row) in rows {
            let stored = &mut state.planning.rows_stored;
            stored.insert(table, &key.as_ref(), row.clone());
        }
    }
}

/// What a hand-over names, as it came.
pub(super) struct NamesHandedOver {
    tables: Vec<u32>,
    ids: String,
    filters: Vec<u32>,
    values: String,
}

/// Those of one condition of a filter, each its elements.
type ValuesOfCondition = Vec<Vec<Option<String>>>;

/// How many values the queries name.
fn values_of(queries: &[Vec<Condition>]) -> usize {
    let conditions = queries.iter().flatten();
    conditions
        .filter(|condition| !condition.is_chain_id)
        .map(|condition| condition.values.len())
        .sum()
}

impl Engine {
    /// Takes over what JavaScript's runs of handlers did. What is to run next comes as
    /// `RunHandlers`.
    pub(crate) fn hand_over(self: &Arc<Self>, handed: HandedOver) -> Result<()> {
        // Memory has what the last batch changed by the time another starts.
        let forgets_stored = handed.is_rolled_back || handed.batch_end.is_some();
        let starts_over = handed.starts_over_at.is_some();
        let (mut handed, names) = self.runs_handed_over(handed)?;
        {
            let planning = &mut self.state().planning;
            planning.is_used = true;
            let found = std::mem::take(&mut planning.rows_found);
            if !starts_over {
                handed.found = found;
            }
            if forgets_stored {
                planning.rows_stored.clear();
            }
        }
        self.plan_on(PlannerInput::HandedOver(Box::new(handed)), Some(names));
        Ok(())
    }

    /// Tells the planner of its reads among those that are over, and leaves none where it
    /// does the reading.
    pub(super) fn reads_landed(self: &Arc<Self>, reads: &mut Vec<u32>, refusal: Option<Refusal>) {
        if reads.is_empty() || !self.state().planning.is_used {
            return;
        }
        let reads = std::mem::take(reads);
        self.plan_on(
            match refusal {
                None => PlannerInput::RowsLanded(reads),
                Some(refusal) => PlannerInput::RowsRefused(reads, refusal),
            },
            None,
        );
    }

    fn plan_on(self: &Arc<Self>, input: PlannerInput, names: Option<NamesHandedOver>) {
        let starts = {
            let mut state = self.state();
            let planning = &mut state.planning;
            planning.inputs.push((input, names));
            !std::mem::replace(&mut planning.is_working, true)
        };
        if starts {
            let engine = self.clone();
            // Off the JavaScript thread, which goes on running handlers.
            self.clock.spawn(failing_on_panic(
                Arc::downgrade(self),
                Box::pin(async move { engine.work_through_inputs() }),
            ));
        }
    }

    fn work_through_inputs(self: &Arc<Self>) {
        loop {
            let (inputs, mut planner, blocks, events_ahead) = {
                let mut state = self.state();
                let has_room = state.entities.has_room(state.row_loader.rows_owed());
                let events_ahead = if has_room {
                    state.row_loader.events_ahead()
                } else {
                    0
                };
                let is_stopped = state.stopped;
                let planning = &mut state.planning;
                if is_stopped || planning.inputs.is_empty() {
                    planning.is_working = false;
                    return;
                }
                let planner = planning.planner.take().unwrap_or_else(|| {
                    Box::new(RunPlanner::new(
                        FIRST_POSITION,
                        self.commit.in_memory_objects_target,
                        planning.hashers.clone(),
                        (0..).zip(
                            self.entities
                                .iter()
                                .map(|(_, shape)| Arc::new(shape.clone())),
                        ),
                    ))
                });
                (
                    std::mem::take(&mut planning.inputs),
                    planner,
                    planning.blocks.clone(),
                    events_ahead,
                )
            };
            let inputs = inputs.into_iter().map(|(mut input, names)| {
                if let (PlannerInput::HandedOver(handed), Some(names)) = (&mut input, &names) {
                    handed.named = self.read_names(names)?;
                }
                Ok(input)
            });
            let plan = inputs.collect::<Result<_>>().and_then(|inputs| {
                planner.plan(
                    inputs,
                    events_ahead,
                    self.commit.stores.schema(),
                    &blocks,
                    &mut RowsOfEngine(self),
                )
            });
            self.state().planning.planner = Some(planner);
            match plan {
                Ok(plan) => self.carry_out(plan),
                Err(error) => {
                    self.drive(Outcome::Failed(Failure::unexpected(format!("{error:#}"))));
                    return;
                }
            }
        }
    }

    fn carry_out(self: &Arc<Self>, plan: Plan) {
        let Plan {
            request,
            wanted,
            filters_wanted,
            runs_ahead,
            last_stored,
            is_front_late,
            batch,
        } = plan;
        let reaches_further = {
            let mut state = self.state();
            // Before JavaScript hears that the batch is over.
            if let Some(batch) = batch {
                state.planning.batch = batch;
            }
            if is_front_late {
                state.row_loader.front_waits();
            }
            state.entities.front_reached(last_stored);
            state.row_loader.front_reached(last_stored, runs_ahead);
            for wanted in wanted {
                let RowsWanted {
                    table,
                    conditions,
                    rows,
                    first,
                    last,
                    read,
                } = wanted;
                state.row_templates.entry(table).or_insert(conditions);
                state.row_loader.want(table, rows, first, last, read);
            }
            let events = state.row_loader.events_ahead();
            let before = std::mem::replace(&mut state.events_ahead, events);
            events > before
        };
        if let Some(request) = request {
            self.host.tell(request);
        }
        self.start_wanted();
        for wanted in filters_wanted {
            self.read_by_filters(wanted);
        }
        if reaches_further {
            self.drive(Outcome::ReachedFurther);
        }
    }

    fn read_by_filters(self: &Arc<Self>, wanted: FiltersWanted) {
        let engine = self.clone();
        self.clock.spawn(Box::pin(async move {
            let FiltersWanted {
                read,
                table,
                operation,
                conditions,
            } = wanted;
            let started_ms = engine.clock.now_ms();
            let input = match engine.read_where_any(table, &conditions).await {
                Ok(rows) => {
                    engine.host.tell(HostRequest::FiltersRead {
                        entity: table.entity,
                        operation,
                        time: engine.read_since(started_ms),
                        queries: count_to_js(conditions.len()),
                        values: count_to_js(values_of(&conditions)),
                        rows: count_to_js(rows.len()),
                    });
                    PlannerInput::FiltersLanded(read, rows)
                }
                Err(TaskError::Stopped) => return,
                Err(TaskError::Failed(error)) => {
                    let refusal = Refusal {
                        message: error.to_string(),
                        reason: message_of(&error),
                    };
                    PlannerInput::FiltersRefused(read, refusal)
                }
            };
            engine.plan_on(input, None);
        }));
    }

    fn runs_handed_over(&self, handed: HandedOver) -> Result<(RunsHandedOver, NamesHandedOver)> {
        let HandedOver {
            epoch,
            starts_over_at,
            is_rolled_back: _,
            added_events,
            batch_end,
            added_tables,
            named_tables,
            named_ids,
            named_filters,
            filter_values,
            added_kinds,
            first_position,
            log,
            written,
        } = handed;
        let chain_id = |chain_id: i64| {
            chain_id_from_js(chain_id).map_err(|error| anyhow::anyhow!("{}", error.reason))
        };
        let schema = self.commit.stores.schema();
        let mut state = self.state();
        let tables = &mut state.planning.tables;
        for RowTable {
            entity,
            chain_id: of_chain,
            ..
        } in &added_tables
        {
            tables.push(Table {
                entity: *entity,
                chain_id: of_chain.map(chain_id).transpose()?,
            });
        }
        state.planning.filter_kinds.extend(added_kinds);
        drop(state);
        let names = NamesHandedOver {
            tables: named_tables.to_vec(),
            ids: named_ids,
            filters: named_filters.to_vec(),
            values: filter_values,
        };
        let handed = RunsHandedOver {
            epoch,
            starts_over_at: starts_over_at.map(i64::cast_unsigned),
            added_events: added_events
                .into_iter()
                .map(|added| Ok((chain_id(added.chain_id)?, added.block_numbers.to_vec())))
                .collect::<Result<_>>()?,
            batch_end: batch_end.map(i64::cast_unsigned),
            added_tables: added_tables
                .into_iter()
                .map(|table| {
                    let RowTable {
                        entity,
                        chain_id: of_chain,
                        conditions,
                    } = table;
                    let table = Table {
                        entity,
                        chain_id: of_chain.map(chain_id).transpose()?,
                    };
                    Ok((table, conditions))
                })
                .collect::<Result<_>>()?,
            named: Vec::new(),
            first_position: first_position.cast_unsigned(),
            log: log.to_vec(),
            found: VecDeque::new(),
            written: written
                .into_iter()
                .map(|WrittenRows { entity, handle }| {
                    let arena = self
                        .commit
                        .staging
                        .take(handle)
                        .map_err(|error| anyhow::anyhow!("{}", error.reason))?;
                    let rows =
                        StagedChanges::new(schema.entity(entity)?, arena, schema.chain_id_mode)?;
                    Ok((entity, Arc::new(rows)))
                })
                .collect::<Result<BTreeMap<_, _>>>()?,
        };
        Ok((handed, names))
    }

    /// Reads what a hand-over names, off the JavaScript thread.
    fn read_names(&self, names: &NamesHandedOver) -> Result<Vec<(u32, Named)>> {
        let NamesHandedOver {
            tables,
            ids,
            filters,
            values,
        } = names;
        let (all_tables, kinds) = {
            let state = self.state();
            let planning = &state.planning;
            let kinds = if filters.is_empty() {
                Vec::new()
            } else {
                planning.filter_kinds.clone()
            };
            (planning.tables.clone(), kinds)
        };
        let values: Vec<Vec<ValuesOfCondition>> = if filters.is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(values).context("The values of filters are no JSON")?
        };
        let mut filters = filters.as_chunks::<2>().0.iter().zip(values).peekable();
        (0..)
            .zip(tables.iter().zip(ids.split('\0')))
            .map(|(place, (&table, id))| {
                let of_table = *all_tables
                    .get(table as usize)
                    .context("JavaScript named a row of a table it never told of")?;
                let (_, shape) = self.entity_of(of_table.entity)?;
                if let Some((&[_, kind], values)) =
                    filters.next_if(|&(&[filter, _], _)| filter == place)
                {
                    let FilterKind {
                        mut conditions,
                        operation,
                    } = kinds
                        .get(kind as usize)
                        .context("JavaScript named a filter of a kind it never told of")?
                        .clone();
                    for (condition, values) in conditions.iter_mut().zip(values) {
                        condition.values = values;
                    }
                    let filter = Filter::compile(shape, &conditions).map_err(|error| Refusal {
                        message: self.refused(of_table, &describe(&conditions)),
                        reason: message_of(&error),
                    });
                    let filter = filter.map(|filter| NamedFilter {
                        conditions,
                        filter,
                        operation,
                    });
                    return Ok((table, Named::Filter(id.to_owned(), filter)));
                }
                let key = shape
                    .key_of_text(id)
                    .with_context(|| format!("`{id}` is no id"))?;
                Ok((table, Named::Row(key.into_owned(), id.to_owned())))
            })
            .collect()
    }
}

//! Hands the planner what JavaScript did and what storage answered, off the JavaScript
//! thread, and does what it plans.

use std::borrow::Cow;
use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use anyhow::{Context, Result, bail};

use super::entities::filter::Filter;
use super::entities::value::Key;
use super::entities::{Found, Table};
use super::entity_reads::describe;
use super::entity_rows::StagedChanges;
use super::host::{
    EffectBackoff, EffectRateLimit, EffectToCall, FilterKind, HandedOver, HostRequest, Refusal,
    RowTable, WrittenRows,
};
use super::run_effects::{Backoff, EffectSettings, RateLimit};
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

/// An id as it was before JavaScript put `\0` for a NUL and `\\` for a backslash.
fn unescaped(id: &str) -> Cow<'_, str> {
    if !id.contains('\\') {
        return Cow::Borrowed(id);
    }
    let mut chars = id.chars();
    let mut text = String::with_capacity(id.len());
    while let Some(char) = chars.next() {
        text.push(match char {
            '\\' if chars.next() == Some('0') => '\0',
            char => char,
        });
    }
    Cow::Owned(text)
}

/// How many values the queries name.
fn values_of(queries: &[Vec<Condition>]) -> usize {
    let conditions = queries.iter().flatten();
    conditions
        .filter(|condition| !condition.is_chain_id)
        .map(|condition| condition.values.len())
        .sum()
}

fn settings_of(effect: EffectToCall) -> EffectSettings {
    let EffectToCall {
        timeout_ms,
        backoff,
        rate_limit,
        has_stored_outputs,
    } = effect;
    EffectSettings {
        timeout_ms: timeout_ms.map(u64::from),
        backoff: backoff.map(|backoff| {
            let EffectBackoff {
                initial_ms,
                factor,
                max_ms,
            } = backoff;
            Backoff {
                initial_ms,
                factor,
                max_ms,
            }
        }),
        rate_limit: rate_limit.map(|EffectRateLimit { calls, per_ms }| RateLimit {
            calls,
            per_ms: u64::from(per_ms),
        }),
        has_stored_outputs,
    }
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

    /// Tells the planner of its reads that are over.
    pub(super) fn reads_landed(self: &Arc<Self>, reads: Vec<u32>, refusal: Option<Refusal>) {
        if reads.is_empty() {
            return;
        }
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
                    self.now_in_ms(),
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

    fn now_in_ms(&self) -> u64 {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a clock starts at 0 and runs for years at most"
        )]
        let now_ms = self.clock.now_ms() as u64;
        now_ms
    }

    /// Has the planner go on at that time.
    fn wake_at(self: &Arc<Self>, at_ms: u64) {
        {
            let planning = &mut self.state().planning;
            if planning.wakes_at_ms.is_some_and(|wakes| wakes <= at_ms) {
                return;
            }
            planning.wakes_at_ms = Some(at_ms);
        }
        let engine = self.clone();
        let millis = at_ms.saturating_sub(self.now_in_ms());
        self.clock.spawn(Box::pin(async move {
            engine.clock.sleep("calls of effects", millis).await;
            let is_next = {
                let planning = &mut engine.state().planning;
                planning
                    .wakes_at_ms
                    .take_if(|wakes| *wakes == at_ms)
                    .is_some()
            };
            if is_next {
                engine.plan_on(PlannerInput::TimeCame, None);
            }
        }));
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
            wake_at_ms,
        } = plan;
        if let Some(at_ms) = wake_at_ms {
            self.wake_at(at_ms);
        }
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
                    engine.host.tell(HostRequest::StorageRead {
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
            is_rolled_back,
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
            added_effects,
            first_added_call,
            added_calls,
            awaited_outputs,
            calls_over,
            outputs_let_go_of,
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
            is_rolled_back,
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
            added_effects: added_effects.into_iter().map(settings_of).collect(),
            first_added_call,
            added_calls: added_calls.to_vec(),
            awaited_outputs: awaited_outputs.to_vec(),
            calls_over: calls_over.to_vec(),
            outputs_let_go_of: outputs_let_go_of.to_vec(),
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
        let ids: Vec<&str> = match tables.as_slice() {
            [] => Vec::new(),
            _ => ids.split('\0').collect(),
        };
        if ids.len() != tables.len() {
            bail!(
                "JavaScript named {} rows in {} tables",
                ids.len(),
                tables.len()
            );
        }
        (0..)
            .zip(tables.iter().zip(ids))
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
                    let filter = Filter::compile(shape, &conditions).map_err(|error| {
                        let message = self.refused(of_table, &describe(&conditions));
                        Refusal {
                            reason: format!("{message}: {}", message_of(&error)),
                            message,
                        }
                    });
                    let filter = filter.map(|filter| NamedFilter {
                        conditions,
                        filter: Arc::new(filter),
                        operation,
                    });
                    return Ok((table, Named::Filter(id.to_owned(), filter)));
                }
                let id = unescaped(id);
                let key = shape
                    .key_of_text(&id)
                    .with_context(|| format!("`{id}` is no id"))?
                    .into_owned();
                Ok((table, Named::Row(key, id.into_owned())))
            })
            .collect()
    }
}

//! Gives the planner what JavaScript handed over and what storage answered, and carries out its
//! plans. This runs off the JavaScript thread.

use std::borrow::Cow;
use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use anyhow::{Context, Result, bail};

use super::entities::filter::Filter;
use super::entities::value::Key;
use super::entities::{Found, Table};
use super::entity_rows::StagedChanges;
use super::host::{FilterKind, HandedOver, HostRequest, RowTable, WrittenRows};
use super::run_filters::{FiltersWanted, NamedFilter};
use super::run_planner::{
    Named, NumberedByHost, Plan, PlannerInput, RowsWanted, RunPlanner, RunsHandedOver, StoredRows,
    WrittenRow,
};
use super::tasks::{Failure, Outcome};
use super::{Engine, TaskError};
use crate::entity_filter::Condition;
use crate::js_number::{chain_id_from_js, count_to_js};

/// The position of the first event of a run of the indexer, as in `RunLoop.make` in JavaScript.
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

/// The names in a hand-over, as they came: see `HandedOver`.
pub(super) struct NamesHandedOver {
    added_tables: Vec<Table>,
    added_kinds: Vec<FilterKind>,
    tables: Vec<u32>,
    ids: String,
    filters: Vec<u32>,
    values: String,
}

/// The values of one condition of a filter. Each is a list of elements, which is one long for a
/// value that is no list.
type ValuesOfCondition = Vec<Vec<Option<String>>>;

/// Undoes `escapeNul` of JavaScript, which writes `\0` for a NUL and `\\` for a backslash.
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

fn values_of(queries: &[Vec<Condition>]) -> usize {
    let conditions = queries.iter().flatten();
    conditions
        .filter(|condition| !condition.is_chain_id)
        .map(|condition| condition.values.len())
        .sum()
}

impl Engine {
    /// Takes in what JavaScript did. The answer comes as `HostRequest::RunHandlers`.
    pub(crate) fn hand_over(self: &Arc<Self>, handed: HandedOver) -> Result<()> {
        // By the time another batch starts, `entities` has what the last one changed.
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

    pub(super) fn plan_on(self: &Arc<Self>, input: PlannerInput, names: Option<NamesHandedOver>) {
        let starts = {
            let mut state = self.state();
            let planning = &mut state.planning;
            planning.inputs.push((input, names));
            !std::mem::replace(&mut planning.is_working, true)
        };
        if starts {
            let engine = self.clone();
            self.spawn_beside_handlers(async move { engine.work_through_inputs() });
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
                if let (PlannerInput::HandedOver(handed), Some(names)) = (&mut input, names) {
                    handed.named = self.read_names(names, &mut planner.numbered)?;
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

    /// Has the planner go on at that time without any input.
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
        self.spawn_beside_handlers(async move {
            engine.clock.sleep("calls of effects", millis).await;
            let is_next = {
                let planning = &mut engine.state().planning;
                planning
                    .wakes_at_ms
                    .take_if(|wakes| *wakes == at_ms)
                    .is_some()
            };
            if is_next {
                engine.plan_on(PlannerInput::PlanOn, None);
            }
        });
    }

    fn carry_out(self: &Arc<Self>, plan: Plan) {
        let Plan {
            request,
            wanted,
            filters_wanted,
            runs_ahead,
            hand_overs,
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
            // This comes before JavaScript hears that the batch is over, and asks to write it.
            if let Some(batch) = batch {
                state.planning.batch = batch;
            }
            if is_front_late {
                state.row_loader.front_waits();
            }
            state.entities.front_reached(last_stored);
            let events_ahead = state.row_loader.events_ahead();
            state
                .row_loader
                .front_reached(last_stored, runs_ahead, hand_overs);
            for wanted in wanted {
                let RowsWanted { table, rows } = wanted;
                for (row, position) in rows {
                    state.row_loader.want(table, row, position);
                }
            }
            state.row_loader.events_ahead() > events_ahead
        };
        if let Some(request) = request {
            self.host.tell(request);
        }
        self.start_wanted();
        for wanted in filters_wanted {
            self.read_by_filters(wanted);
        }
        if reaches_further {
            self.drive(Outcome::ItemsAheadWanted);
            self.plan_on(PlannerInput::PlanOn, None);
        }
    }

    fn read_by_filters(self: &Arc<Self>, wanted: FiltersWanted) {
        let engine = self.clone();
        self.spawn_beside_handlers(async move {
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
                    let conditions = conditions.first().map_or(&[][..], Vec::as_slice);
                    let refusal = engine.refusal(table, conditions, &error);
                    PlannerInput::FiltersRefused(read, refusal)
                }
            };
            engine.plan_on(input, None);
        });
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
        let mut tables = Vec::with_capacity(added_tables.len());
        for RowTable {
            entity,
            chain_id: of_chain,
            conditions,
        } in added_tables
        {
            let table = Table {
                entity,
                chain_id: of_chain.map(chain_id).transpose()?,
            };
            self.entity_of(entity)?;
            self.state().row_templates.insert(table, conditions);
            tables.push(table);
        }
        let names = NamesHandedOver {
            added_tables: tables,
            added_kinds,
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
            added_effects,
            first_added_call,
            added_calls: added_calls.to_vec(),
            awaited_outputs: awaited_outputs.to_vec(),
            calls_over: calls_over.to_vec(),
            outputs_let_go_of: outputs_let_go_of.to_vec(),
        };
        Ok((handed, names))
    }

    /// Reads the ids and filters a hand-over names.
    fn read_names(
        &self,
        names: NamesHandedOver,
        numbered: &mut NumberedByHost,
    ) -> Result<Vec<(u32, Named)>> {
        let NamesHandedOver {
            added_tables,
            added_kinds,
            tables,
            ids,
            filters,
            values,
        } = names;
        numbered.tables.extend(added_tables);
        numbered.filter_kinds.extend(added_kinds);
        let values: Vec<Vec<ValuesOfCondition>> = if filters.is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(&values).context("The values of filters are no JSON")?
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
                let of_table = *numbered
                    .tables
                    .get(table as usize)
                    .context("JavaScript named a row of a table it never told of")?;
                let (_, shape) = self.entity_of_table(of_table);
                if let Some((&[_, kind], values)) =
                    filters.next_if(|&(&[filter, _], _)| filter == place)
                {
                    let FilterKind {
                        mut conditions,
                        operation,
                    } = numbered
                        .filter_kinds
                        .get(kind as usize)
                        .context("JavaScript named a filter of a kind it never told of")?
                        .clone();
                    for (condition, values) in conditions.iter_mut().zip(values) {
                        condition.values = values;
                    }
                    let filter = Filter::compile(shape, &conditions)
                        .map_err(|error| self.refusal(of_table, &conditions, &error));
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
                Ok((table, Named::Row(key)))
            })
            .collect()
    }
}

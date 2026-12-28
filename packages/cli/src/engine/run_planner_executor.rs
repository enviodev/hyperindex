//! Hands the planner what JavaScript did and what storage answered, off the JavaScript
//! thread, and does what it plans.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use anyhow::{Context, Result};

use super::entities::value::Key;
use super::entities::{Found, Table};
use super::entity_rows::StagedChanges;
use super::host::{HandedOver, Refusal, RowTable, WrittenRows};
use super::run_planner::{
    Plan, PlannerInput, RowsWanted, RunPlanner, RunsHandedOver, StoredRows, WrittenRow,
};
use super::tasks::{Failure, Outcome};
use super::{Engine, failing_on_panic};
use crate::js_number::chain_id_from_js;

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

impl Engine {
    /// Takes over what JavaScript's runs of handlers did. What is to run next comes as
    /// `RunHandlers`.
    pub(crate) fn hand_over(self: &Arc<Self>, handed: HandedOver) -> Result<()> {
        // Memory has what the last batch changed by the time another starts.
        let forgets_stored = handed.is_rolled_back || handed.batch_end.is_some();
        let starts_over = handed.starts_over_at.is_some();
        let mut handed = self.runs_handed_over(handed)?;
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
        self.plan_on(PlannerInput::HandedOver(Box::new(handed)));
        Ok(())
    }

    /// Tells the planner of its reads among those that are over, and leaves none where it
    /// does the reading.
    pub(super) fn reads_landed(self: &Arc<Self>, reads: &mut Vec<u32>, refusal: Option<Refusal>) {
        if reads.is_empty() || !self.state().planning.is_used {
            return;
        }
        let reads = std::mem::take(reads);
        self.plan_on(match refusal {
            None => PlannerInput::RowsLanded(reads),
            Some(refusal) => PlannerInput::RowsRefused(reads, refusal),
        });
    }

    fn plan_on(self: &Arc<Self>, input: PlannerInput) {
        let starts = {
            let mut state = self.state();
            let planning = &mut state.planning;
            planning.inputs.push(input);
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
                    ))
                });
                (
                    std::mem::take(&mut planning.inputs),
                    planner,
                    planning.blocks.clone(),
                    events_ahead,
                )
            };
            let plan = planner.plan(
                inputs,
                events_ahead,
                self.commit.stores.schema(),
                &blocks,
                &mut RowsOfEngine(self),
            );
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
        if reaches_further {
            self.drive(Outcome::ReachedFurther);
        }
    }

    fn runs_handed_over(&self, handed: HandedOver) -> Result<RunsHandedOver> {
        let HandedOver {
            epoch,
            starts_over_at,
            is_rolled_back: _,
            added_events,
            batch_end,
            added_tables,
            named_tables,
            named_ids,
            first_position,
            log,
            written,
        } = handed;
        let chain_id = |chain_id: i64| {
            chain_id_from_js(chain_id).map_err(|error| anyhow::anyhow!("{}", error.reason))
        };
        let schema = self.commit.stores.schema();
        let mut state = self.state();
        let tables = &mut state.planning.table_entities;
        tables.extend(added_tables.iter().map(|table| table.entity));
        let named = named_tables
            .iter()
            .zip(named_ids.split('\0'))
            .map(|(&table, id)| {
                let entity = *tables
                    .get(table as usize)
                    .context("JavaScript named a row of a table it never told of")?;
                let (_, shape) = self.entity_of(entity)?;
                let key = shape
                    .key_of_text(id)
                    .with_context(|| format!("`{id}` is no id"))?;
                Ok((table, key.into_owned(), id.to_owned()))
            })
            .collect::<Result<_>>()?;
        drop(state);
        Ok(RunsHandedOver {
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
            named,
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
        })
    }
}

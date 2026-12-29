//! Tells JavaScript what to run next, with the rows that needs.

use super::*;

/// Builds a `host::FiltersToRuns`.
#[derive(Default)]
struct FiltersTold {
    run_ends: Vec<u32>,
    numbers: Vec<u32>,
    row_ends: Vec<u32>,
    rows: Vec<u32>,
    introduced: Vec<(u32, u32, String)>,
}

impl FiltersTold {
    fn push(&mut self, answer: FilterAnswer) -> Result<()> {
        let CellId(number) = answer.filter;
        self.numbers.push(number);
        for rows in [answer.matching, answer.left_later] {
            self.rows.extend(rows.into_iter().map(|CellId(row)| row));
            self.row_ends.push(u32::try_from(self.rows.len())?);
        }
        Ok(())
    }
}

impl From<FiltersTold> for FiltersToRuns {
    fn from(told: FiltersTold) -> FiltersToRuns {
        let introduced = || told.introduced.iter();
        FiltersToRuns {
            run_ends: told.run_ends.into(),
            numbers: told.numbers.into(),
            row_ends: told.row_ends.into(),
            rows: told.rows.into(),
            introduced_numbers: introduced()
                .map(|&(number, ..)| number)
                .collect::<Vec<_>>()
                .into(),
            introduced_tables: introduced()
                .map(|&(_, table, _)| table)
                .collect::<Vec<_>>()
                .into(),
            introduced_texts: introduced().map(|(.., text)| text.clone()).collect(),
        }
    }
}

impl From<EffectsToDo> for host::EffectsToDo {
    fn from(to_do: EffectsToDo) -> host::EffectsToDo {
        let numbers = |calls: Vec<CallId>| -> Vec<u32> {
            let calls = calls.into_iter();
            calls.map(|CallId(number)| number).collect()
        };
        let attempts = |calls: Vec<(CallId, u32)>| -> Vec<u32> {
            let calls = calls.into_iter();
            calls
                .flat_map(|(CallId(number), attempt)| [number, attempt])
                .collect()
        };
        let retried = to_do.retried.into_iter().map(|retried| {
            let RetriedCall {
                call: CallId(call),
                failures,
                failing_for_ms,
                wait_ms,
            } = retried;
            host::RetriedCall {
                call,
                failures,
                failing_for_ms: u64_to_js(failing_for_ms),
                wait_ms: u64_to_js(wait_ms),
            }
        });
        let failed_for_callers = to_do.failed_for_callers.into_iter().flat_map(|failed| {
            let FailedForCaller {
                call: CallId(call),
                caller: CallId(caller),
                is_abort,
            } = failed;
            [call, caller, u32::from(is_abort)]
        });
        let waiting = to_do.waiting_for_limits.into_iter().map(|waiting| {
            let WaitingForLimit {
                effect,
                calls,
                waited_ms,
            } = waiting;
            host::WaitingForLimit {
                effect,
                calls,
                waited_ms: u64_to_js(waited_ms),
            }
        });
        host::EffectsToDo {
            reads: numbers(to_do.reads).into(),
            calls: attempts(to_do.calls).into(),
            timed_out: attempts(to_do.timed_out).into(),
            retried: retried.collect(),
            failed_for_callers: failed_for_callers.collect::<Vec<_>>().into(),
            failed_for_front: numbers(to_do.failed_for_front).into(),
            failed_for_stored: numbers(to_do.failed_for_stored).into(),
            to_store: numbers(to_do.to_store).into(),
            to_let_go_of: numbers(to_do.to_let_go_of).into(),
            waiting_for_limits: waiting.collect(),
        }
    }
}

impl RunPlanner {
    /// The event from which JavaScript can run all in order, with the rows it has to let go of
    /// first. See `EventRuns::wrong_rows_at_hand`.
    pub(super) fn in_order_from(&self) -> Option<(u64, Vec<CellId>)> {
        if self.is_told_every_run_counts {
            // JavaScript is at it.
            return Some((self.runs.fresh_from(), Vec::new()));
        }
        let at_hand = |CellId(number): CellId| self.at_hand[number as usize];
        let (from, wrong) = self.runs.wrong_rows_at_hand(self.front_heard, at_hand)?;
        // What JavaScript knows of filters is of the rows it has at hand.
        let is_back = from < self.runs.fresh_from();
        (!is_back || self.filters.is_empty()).then_some((from, wrong))
    }

    /// Tells JavaScript that once.
    pub(super) fn every_run_counts(
        &mut self,
        in_order_from: Option<(u64, Vec<CellId>)>,
    ) -> Result<Option<EveryRunCounts>> {
        let Some((from, wrong)) = in_order_from else {
            return Ok(None);
        };
        if self.is_told_every_run_counts || from == self.runs.end() {
            return Ok(None);
        }
        self.is_told_every_run_counts = true;
        let goes_back = from < self.runs.fresh_from();
        for position in self.runs.drop_runs_from(from) {
            // Otherwise a filter asked for later would find what the event didn't leave.
            let event = self.event(position)?;
            event.written.clear();
            event.outputs.clear();
        }
        let wrong: Vec<u32> = wrong.iter().map(|&CellId(number)| number).collect();
        Ok(Some(EveryRunCounts {
            position: u64_to_js(from),
            goes_back,
            wrong_rows: wrong.into(),
        }))
    }

    /// None if there is nothing new for JavaScript.
    pub(super) fn tell(
        &mut self,
        started: Vec<RunToStart<FoundRow>>,
        answers: Answers,
        effects: EffectsToDo,
        every_run_counts: Option<EveryRunCounts>,
        reaches_further: bool,
        has_failed: bool,
        refusal: Option<Refusal>,
    ) -> Result<Option<HostRequest>> {
        let front = self.runs.front();
        let goes_on = |run: &RunUnderWay| run.awaits_own_work;
        let is_front_waiting = front < self.batch_end
            && (self.runs.is_front_waiting() || self.under_way.get(&front).is_some_and(goes_on));
        let forgets_rows = self.cells_since_forgotten > self.most_cells;
        let is_answer_due = std::mem::take(&mut self.is_answer_due);
        let is_news = !started.is_empty()
            || !answers.filters.is_empty()
            || !answers.rows.is_empty()
            || !answers.refused.is_empty()
            || !self.numbers.is_empty()
            || front != self.told_front
            || is_front_waiting != self.told_waiting
            || forgets_rows
            || every_run_counts.is_some()
            || effects != EffectsToDo::default()
            || reaches_further
            || has_failed
            || refusal.is_some()
            || is_answer_due;
        if !is_news {
            return Ok(None);
        }
        self.told_front = front;
        self.told_waiting = is_front_waiting;
        let positions = started.iter().map(|run| run.position);
        let first_position = positions.min().unwrap_or(front);
        let on_own_rows = started.iter().find(|run| run.sees != RowsSeen::AtHand);
        let awaits_answers = on_own_rows.is_some_and(|run| run.sees == RowsSeen::ItsOwnAndAnswers);
        let on_own_rows = on_own_rows.map(|run| u64_to_js(run.position));
        let mut positions = Vec::with_capacity(started.len());
        let mut row_ends = Vec::with_capacity(started.len());
        let mut rows = Vec::new();
        let mut filters = FiltersTold::default();
        for run in started {
            positions.push(u32::try_from(run.position - first_position)?);
            rows.extend(run.rows.into_iter().map(|(cell, _, row)| (cell, row)));
            row_ends.push(u32::try_from(rows.len())?);
            for answer in run.answers {
                filters.push(answer)?;
            }
            filters.run_ends.push(u32::try_from(filters.numbers.len())?);
        }
        rows.extend(answers.rows);
        for answer in answers.filters {
            filters.push(answer)?;
        }
        let mut introduced_numbers = Vec::new();
        let mut introduced_tables = Vec::new();
        let mut introduced_ids = Vec::new();
        let numbers = rows.iter().map(|&(CellId(number), _)| number);
        let named = numbers
            .chain(filters.rows.iter().copied())
            .chain(filters.numbers.iter().copied());
        for number in named {
            let cell = &mut self.cells[number as usize];
            if cell.known_since >= Some(self.forgets_told) {
                continue;
            }
            cell.known_since = Some(self.forgets_told);
            if cell.is_filter {
                let text = cell.key.text();
                filters.introduced.push((number, cell.table, text));
            } else {
                introduced_numbers.push(number);
                introduced_tables.push(cell.table);
                introduced_ids.push(cell.key.clone());
            }
        }
        let mut tape = JsTape::new();
        tape.arr(rows.len());
        for (_, row) in &rows {
            match row {
                Some(row) => write_row(&mut tape, row)?,
                None => tape.null(),
            }
        }
        let mut ids = JsTape::new();
        ids.arr(introduced_ids.len());
        for key in &introduced_ids {
            write_key(&mut ids, key);
        }
        if forgets_rows {
            // JavaScript does this after the runs told here, so they still know all numbers.
            self.forgets_told += 1;
            self.cells_since_forgotten = 0;
            self.runs.javascript_forgets_rows();
        }
        Ok(Some(HostRequest::RunHandlers {
            epoch: self.epoch,
            answers: std::mem::take(&mut self.answers),
            numbers: std::mem::take(&mut self.numbers).into(),
            introduced_numbers: introduced_numbers.into(),
            introduced_tables: introduced_tables.into(),
            introduced_ids: ids,
            positions: positions.into(),
            row_ends: row_ends.into(),
            row_numbers: rows
                .iter()
                .map(|&(CellId(number), _)| number)
                .collect::<Vec<u32>>()
                .into(),
            rows: tape,
            filters: filters.into(),
            effects: (effects != EffectsToDo::default()).then(|| effects.into()),
            hand_overs: self.hand_overs,
            first_position: u64_to_js(first_position),
            on_own_rows,
            awaits_answers,
            forgets_rows,
            may_start_until: u64_to_js(self.may_start_until),
            events_per_probe: u64_to_js(self.runs.events_per_probe()),
            every_run_counts,
            front: u64_to_js(front),
            is_front_waiting,
            has_failed,
            refusal,
            refused_lookups: answers.refused,
        }))
    }
}

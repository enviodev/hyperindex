//! Tells JavaScript what to run next, with the rows that needs.

use super::*;

/// Which rows match the filters, for each run up to its place in `run_ends`, and then for lookups.
fn filters_to_runs(
    answers: &[FilterAnswer],
    run_ends: Vec<u32>,
    introduced: Vec<(u32, u32, String)>,
) -> Result<FiltersToRuns> {
    let numbers = |cells: &[CellId]| {
        cells
            .iter()
            .map(|&CellId(number)| number)
            .collect::<Vec<_>>()
    };
    let mut rows = Vec::new();
    let mut row_ends = Vec::new();
    for answer in answers {
        for matching in [&answer.matching, &answer.left_later] {
            rows.extend(numbers(matching));
            row_ends.push(u32::try_from(rows.len())?);
        }
    }
    let named = answers
        .iter()
        .map(|answer| answer.filter)
        .collect::<Vec<_>>();
    let (introduced, introduced_texts): (Vec<(u32, u32)>, _) = introduced
        .into_iter()
        .map(|(number, table, text)| ((number, table), text))
        .unzip();
    let (introduced_numbers, introduced_tables): (Vec<u32>, Vec<u32>) =
        introduced.into_iter().unzip();
    Ok(FiltersToRuns {
        run_ends: run_ends.into(),
        numbers: numbers(&named).into(),
        row_ends: row_ends.into(),
        rows: rows.into(),
        introduced_numbers: introduced_numbers.into(),
        introduced_tables: introduced_tables.into(),
        introduced_texts,
    })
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
        let failed_for_callers = to_do.failed_for_callers.into_iter().flat_map(|failed| {
            let FailedForCaller {
                call: CallId(call),
                caller: CallId(caller),
                is_abort,
            } = failed;
            [call, caller, u32::from(is_abort)]
        });
        host::EffectsToDo {
            reads: numbers(to_do.reads).into(),
            calls: attempts(to_do.calls).into(),
            timed_out: attempts(to_do.timed_out).into(),
            retried: to_do.retried,
            failed_for_callers: failed_for_callers.collect::<Vec<_>>().into(),
            failed_for_front: numbers(to_do.failed_for_front).into(),
            failed_for_stored: numbers(to_do.failed_for_stored).into(),
            to_store: numbers(to_do.to_store).into(),
            to_let_go_of: numbers(to_do.to_let_go_of).into(),
            waiting_for_limits: to_do.waiting_for_limits,
        }
    }
}

impl RunPlanner {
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
            && (matches!(
                self.runs.state_of_front(),
                Some(EventState::WaitingForRows { .. } | EventState::WaitingForOutputs { .. })
            ) || self.under_way.get(&front).is_some_and(goes_on));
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
        let mut filters: Vec<FilterAnswer> = Vec::new();
        let mut filters_of_run_end = Vec::with_capacity(started.len());
        let mut introduced_filters = Vec::new();
        for run in started {
            positions.push(u32::try_from(run.position - first_position)?);
            rows.extend(run.rows.into_iter().map(|(cell, _, row)| (cell, row)));
            row_ends.push(u32::try_from(rows.len())?);
            filters.extend(run.answers);
            filters_of_run_end.push(u32::try_from(filters.len())?);
        }
        rows.extend(answers.rows);
        filters.extend(answers.filters);
        let mut introduced_numbers = Vec::new();
        let mut introduced_tables = Vec::new();
        let mut introduced_ids = Vec::new();
        let of_filters = filters.iter().flat_map(|answer| {
            let rows = answer.matching.iter().chain(&answer.left_later);
            rows.chain([&answer.filter])
        });
        let named = rows.iter().map(|(cell, _)| cell).chain(of_filters);
        for &CellId(number) in named {
            let cell = &mut self.cells[number as usize];
            if cell.known_since >= Some(self.forgets_told) {
                continue;
            }
            cell.known_since = Some(self.forgets_told);
            if cell.is_filter {
                let text = cell.key.text();
                introduced_filters.push((number, cell.table, text));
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
            filters: filters_to_runs(&filters, filters_of_run_end, introduced_filters)?,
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

// What `context` answers reads of rows with.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RunLoop

// More than handlers read. The rows at hand may never have been together, and lead a run in a
// circle.
let maxReads = 10_000

// Asking Rust for a row takes about as long as a short handler. Runs do where it had so large
// a share lately of those not at hand here, and otherwise one time in so many, to tell when
// that changes.
let foundShareWorthAsking = 0.1

let readsPerTrial = 16

// How much one row counts in that share.
let foundShareWeight = 0.02

// Puts the row at hand if it is in memory, as the last event stored left it.
let findInRust = (loop: t, run: run, cell: cell) => {
  let {table} = cell
  let {entityConfig, scope, toEntity} = table
  let row = switch loop.runtime.hostState
  ->HostState.runtime
  ->Runtime.findRow(
    ~entity=entityConfig.index,
    ~chainId=scope->Internal.chainScopeChainId,
    ~id=cell->idText,
  ) {
  | Undefined => None
  | Null => Some(Null.null)
  | Value(values) => Some(toEntity(values)->Null.make)
  }
  table.foundShare =
    table.foundShare +. ((row === None ? 0. : 1.) -. table.foundShare) *. foundShareWeight
  switch row {
  | Some(row) =>
    if !run.isInOrder && !run.isPreload {
      loop->goOnTellingOf(run)
    }
    loop->pushCell(Finds, cell)
    cell->putRow(row, ~leftAt=0.)
  | None => ()
  }
  row
}

// The row the run has without a wait.
let find = (loop: t, run: run, cell: cell) =>
  switch run.ownRows->Null.toOption {
  | Some(ownRows) =>
    switch ownRows->Map.get(cell) {
    // Every event before it is stored, and none after it.
    | None =>
      let row = loop->findInRust(run, cell)
      row->Option.forEach(row => ownRows->Map.set(cell, row))
      row
    | found => found
    }
  | None if cell.isAtHand => Some(cell.row)
  | None if run.isPreload || run.awaitsAnswers =>
    loop.front >= loop.forgottenUntil ? loop->findInRust(run, cell) : None
  // Without the row its stretch is over.
  | None if run.isInOrder => loop->findInRust(run, cell)
  | None =>
    let {table} = cell
    table.readsNotAtHand = table.readsNotAtHand + 1
    if table.foundShare >= foundShareWorthAsking || mod(table.readsNotAtHand, readsPerTrial) === 0 {
      loop->findInRust(run, cell)
    } else {
      None
    }
  }

let miss = (loop: t, run: run, cell) => {
  loop->leaveOrder(run)
  loop->goOnTellingOf(run)
  loop->pushCell(AsksFor, cell)
  loop->missed(run)
}

// A run in order sees rows that were together.
let hasReadTooMuch = (run: run) =>
  run.readsCount > maxReads && run.ownRows === Null.null && !run.isInOrder

// The row as the run finds it. `answer` makes it what the handler asked for.
let rec ask = (loop: t, run: run, cell: cell, ~answer: (run, row) => result<unknown, exn>): promise<
  unknown,
> => {
  let written = switch run->writtenIn(cell) {
  | None => loop->expectedBy(run, cell)
  | written => written
  }
  switch written === None ? loop->find(run, cell) : written {
  | exception exn => toPromise(Error(exn))
  | _ if run.status !== Running => loop->makeAbort(run)
  // What other branches of it wait for comes first.
  | Some(row) if !(run->isHeldUp(~byOutputs=run.holdsForOutputs)) =>
    if written === None {
      loop->read(run, cell)
    }
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      loop->makeAbort(run)
    } else {
      toPromise(run->answer(row))
    }
  | found =>
    switch cell.number === None ? cell->idText : "" {
    | exception exn => toPromise(Error(exn))
    | _ if run.awaitsAnswers =>
      if found === None {
        run->noteWait
        run.hasWaitedForRows = true
        loop->tellWhoAsks(run)
        loop->pushCell(AsksFor, cell)
        loop->wake(~turn)
      }
      let row = Promise.make((resolve, reject) =>
        loop->waitFor(
          run,
          Cell(cell),
          ~isOwnWrite=written !== None,
          ~answered=found->Option.map(row => Row(row)),
          ~answer=found =>
            switch found {
            | Row(row) =>
              switch run->answer(row) {
              | Ok(value) => resolve(value)
              | Error(exn) => reject(exn->Utils.prettifyExn)
              }
            | Outcome(Error(exn)) => reject(exn)
            | Matching(_) | Outcome(Ok(_)) => ()
            },
        )
      )
      LazyPromise.make(~ask=run, ~answer=(run, _) =>
        switch RunScope.currentHandlerRun() {
        | Some({status: Running} as asker) if asker !== run =>
          loop->ask(asker, cell.table->cellOf(cell.id), ~answer)
        | _ => row
        }
      )
    | _ =>
      loop->miss(run, cell)
      // One kept outside the handler: a run that awaits what another was given asks for
      // itself.
      LazyPromise.make(~ask=run, ~answer=(run, _) =>
        switch RunScope.currentHandlerRun() {
        | Some({status: Running} as asker) if asker !== run =>
          loop->ask(asker, cell.table->cellOf(cell.id), ~answer)
        | _ => loop->makeAbort(run)
        }
      )
    }
  }
}

// --- By filters. ---

// The rows a run finds that match, and those of them that aren't at hand. None where nobody
// told which match.
let findWhere = (loop: t, run: run, cell: cell, {isKnown, matching}: filter) =>
  switch run.ownFilters->Null.toOption->Option.flatMap(own => own->Map.get(cell)) {
  | Some(cells) => Some((cells, cells->Array.filter(cell => loop->find(run, cell) === None)))
  | None if isKnown && run.ownRows === Null.null => Some((matching->Set.toArray, []))
  | None => None
  }

// What the handler gets: those rows as the run finds them, but for what it wrote itself before
// it asked.
let rowsWhere = (run: run, {matches}: filter, cells: array<cell>, ~table, ~written) => {
  let rows = []
  let take = (row: row) =>
    switch row->Null.toOption {
    // Rust goes by the values as storage takes them, and leaves out what text can't hold.
    | Some(entity) if matches(entity) => rows->Array.push(entity)->ignore
    | _ => ()
    }
  let written = written->Null.toOption
  cells->Array.forEach(cell =>
    if !(written->Option.mapOr(false, written => written->Map.has(cell))) {
      take(
        switch run.ownRows->Null.toOption->Option.flatMap(rows => rows->Map.get(cell)) {
        | Some(row) => row
        | None => cell.row
        },
      )
    }
  )
  written->Option.forEach(written =>
    written->Map.forEachWithKey((row, cell) =>
      if cell.table === table {
        take(row)
      }
    )
  )
  rows
}

let rec askWhere = (loop: t, run: run, cell: cell, filter: filter): promise<
  array<Internal.entity>,
> => {
  let {table} = cell
  switch loop->findWhere(run, cell, filter) {
  | _ if run.status !== Running => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  | Some((matching, [])) if !(run->isHeldUp(~byOutputs=run.holdsForOutputs)) =>
    loop->read(run, cell, ~matching)
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
    } else {
      Promise.resolve(run->rowsWhere(filter, matching, ~table, ~written=run.writes))
    }
  | found if run.awaitsAnswers =>
    if found === None {
      run->noteWait
      run.hasWaitedForRows = true
      loop->tellWhoAsks(run)
      loop->pushCell(AsksFor, cell)
      loop->wake(~turn)
    }
    let written =
      run.writes
      ->Null.toOption
      ->Option.map(written => written->Map.entries->Map.fromIterator)
      ->Null.fromOption
    let rows = Promise.make((resolve, reject) =>
      loop->waitFor(
        run,
        Cell(cell),
        ~isOwnWrite=false,
        ~answered=found->Option.map(((matching, _)) => Matching(matching)),
        ~answer=found =>
          switch found {
          | Matching(matching) => resolve(run->rowsWhere(filter, matching, ~table, ~written))
          | Outcome(Error(exn)) => reject(exn)
          | Row(_) | Outcome(Ok(_)) => ()
          },
      )
    )
    LazyPromise.make(~ask=run, ~answer=(run, _) =>
      switch RunScope.currentHandlerRun() {
      | Some({status: Running} as asker) if asker !== run =>
        let cell = loop->filterOf(table, filter.parsed)
        loop->askWhere(asker, cell, cell.filter->Null.getUnsafe)
      | _ => rows
      }
    )
  | found =>
    switch found {
    | Some((_, missing)) if missing->Utils.Array.notEmpty =>
      missing->Array.forEach(cell => loop->miss(run, cell))
    | Some(_) | None => loop->miss(run, cell)
    }
    LazyPromise.make(~ask=run, ~answer=(run, _) =>
      switch RunScope.currentHandlerRun() {
      | Some({status: Running} as asker) if asker !== run =>
        let cell = loop->filterOf(table, filter.parsed)
        loop->askWhere(asker, cell, cell.filter->Null.getUnsafe)
      | _ => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
      }
    )
  }
}

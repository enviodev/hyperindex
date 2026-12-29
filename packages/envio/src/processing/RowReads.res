// Answers the reads of rows that a handler makes through `context`.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults
open RunLoop

// More than any handler reads. The rows at hand may be of different times, and lead a run that
// follows them in a circle.
let maxReads = 10_000

// Asking Rust for a row takes about as long as a short handler. So early runs only do if Rust had
// at least this share of the rows that weren't at hand lately. If not, they try once in
// `readsPerTrial` times, to notice when that changes.
let foundShareWorthAsking = 0.1

let readsPerTrial = 16

// How much one read counts in that share.
let foundShareWeight = 0.02

// Puts the row at hand if it is in memory, as the last event stored left it.
let findInRust = (loop: t, run: run, cell: cell) => {
  let {table} = cell
  let {entityConfig, scope, toEntity} = table
  let found =
    loop.runtime.hostState
    ->HostState.runtime
    ->Runtime.findRow(
      ~entity=entityConfig.index,
      ~chainId=scope->Internal.chainScopeChainId,
      ~id=cell->idText,
    )
  table.foundShare =
    table.foundShare +. ((found === Undefined ? 0. : 1.) -. table.foundShare) *. foundShareWeight
  if found === Undefined {
    None
  } else {
    // This comes before anything that can throw. Rust pairs each row it gave with the next entry
    // `Finds`, so a missing one would shift all others.
    if !(run->isInOrder) && run.kind !== Preload {
      loop->goOnTellingOf(run)
    }
    loop->pushCell(Finds, cell)
    let row = switch found {
    | Undefined | Null => Null.null
    | Value(values) => toEntity(values)->Null.make
    }
    cell->putRow(row, ~leftAt=0.)
    Some(row)
  }
}

// The row as the run gets it without waiting. None if it isn't at hand or in memory.
let find = (loop: t, run: run, cell: cell) =>
  switch run.kind {
  // Rust may have stored its event, so nothing more is told of it.
  | _ if run.status !== Running => None
  | OnOwnRows({rows}) =>
    switch rows->Map.get(cell) {
    // Every event before its own is stored, so memory has the right row.
    | None =>
      let row = loop->findInRust(run, cell)
      row->Option.forEach(row => rows->Map.set(cell, row))
      row
    | found => found
    }
  | _ if cell.isAtHand => Some(cell.row)
  | Preload | OnceInOrder =>
    loop.front >= loop.frontFromWhichMemoryIsRight ? loop->findInRust(run, cell) : None
  // Always worth asking, because without the row the stretch ends.
  | InOrder => loop->findInRust(run, cell)
  | Early =>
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

// Runs that see the right rows may read as much as they like.
let hasReadTooMuch = (run: run) =>
  run.readsCount > maxReads && run->ownRows === None && !(run->isInOrder)

// A promise for the run. If another run awaits it, that one asks for itself with `askFor`.
let askedAgainByOthers = (run: run, ~askFor: run => promise<'a>, ~own: unit => promise<'a>) =>
  LazyPromise.make(~ask=run, ~answer=(run, _) =>
    switch run->otherRunAwaiting {
    | Some(asker) => askFor(asker)
    | None => own()
    }
  )

// A promise of the row as the run finds it. `answer` turns the row into what the handler asked for.
let rec ask = (loop: t, run: run, cell: cell, ~answer: (run, row) => result<unknown, exn>): promise<
  unknown,
> => {
  // The cell is looked up by the id, because the number of this one may stand for another row by
  // then.
  let askFor = asker => loop->ask(asker, cell.table->cellOf(cell.id), ~answer)
  let written = switch run->writtenIn(cell) {
  | None => loop->rowPreloadLeft(run, cell)
  | written => written
  }
  switch written === None ? loop->find(run, cell) : written {
  | exception exn => toPromise(Error(exn))
  | _ if run.status !== Running => loop->makeAbort(run)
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
    | _ if run->awaitsAnswers =>
      if found === None {
        loop->noteWait(run)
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
      run->askedAgainByOthers(~askFor, ~own=() => row)
    | _ =>
      loop->miss(run, cell)
      run->askedAgainByOthers(~askFor, ~own=() => loop->makeAbort(run))
    }
  }
}

// --- By filters. ---

// The rows that match the filter as the run finds them, and those of them that aren't at hand. None
// if it isn't known which rows match.
let findWhere = (loop: t, run: run, cell: cell, {isKnown, matching}: filter) =>
  switch run.ownFilters->Null.toOption->Option.flatMap(own => own->Map.get(cell)) {
  | Some(cells) => Some((cells, cells->Array.filter(cell => loop->find(run, cell) === None)))
  | None if isKnown && run->ownRows === None => Some((matching->Set.toArray, []))
  | None => None
  }

// What the handler gets for the filter. For rows the run wrote before it asked, that is what it
// wrote.
let rowsWhere = (run: run, {matches}: filter, cells: array<cell>, ~table, ~written) => {
  let rows = []
  let take = (row: row) =>
    switch row->Null.toOption {
    // Rust compares values as storage has them, where text lacks NUL characters. So they are
    // compared once more as handlers know them.
    | Some(entity) if matches(entity) => rows->Array.push(entity)->ignore
    | _ => ()
    }
  let written = written->Null.toOption
  cells->Array.forEach(cell =>
    if !(written->Option.mapOr(false, written => written->Map.has(cell))) {
      take(
        switch run->ownRows->Option.flatMap(rows => rows->Map.get(cell)) {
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
  let askFor = asker => {
    let cell = loop->filterOf(table, filter.parsed)
    loop->askWhere(asker, cell, cell.filter->Null.getUnsafe)
  }
  let abort = () => loop->makeAbort(run)->(Utils.magic: promise<unknown> => _)
  switch loop->findWhere(run, cell, filter) {
  | _ if run.status !== Running => abort()
  | Some((matching, [])) if !(run->isHeldUp(~byOutputs=run.holdsForOutputs)) =>
    loop->read(run, cell, ~matching)
    if run->hasReadTooMuch {
      run.hasReadTooMuch = true
      abort()
    } else {
      Promise.resolve(run->rowsWhere(filter, matching, ~table, ~written=run.writes))
    }
  | found if run->awaitsAnswers =>
    if found === None {
      loop->noteWait(run)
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
    run->askedAgainByOthers(~askFor, ~own=() => rows)
  | found =>
    switch found {
    | Some((_, missing)) if missing->Utils.Array.notEmpty =>
      missing->Array.forEach(cell => loop->miss(run, cell))
    | Some(_) | None => loop->miss(run, cell)
    }
    run->askedAgainByOthers(~askFor, ~own=abort)
  }
}

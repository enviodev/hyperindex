// Takes in the rows, the matches of filters and the refused reads that Rust tells of, and answers
// the runs that wait for them.

open HandlerRun
open RunState
open RowsAtHand
open RunLog
open RunAsks
open RunResults

// Asks once more for all that runs wait for, after Rust forgot it.
let askAgain = (loop: t) =>
  loop
  ->awaitingRuns
  ->Array.forEach(run =>
    run.asked->Array.forEach(asked =>
      switch asked {
      | {askedFor: Cell(cell), answered: None} =>
        loop->tellWhoAsks(run)
        loop->pushCell(AsksFor, cell)
        asked.toldInHandOver = loop.handOvers
      | {askedFor: OutputOf(call), answered: None} =>
        loop->tellWhoAsks(run)
        loop->pushCall(AsksForOutput, call)
      | _ => ()
      }
    )
  )

let introduceCells = (
  loop: t,
  {introducedNumbers, introducedTables, introducedIds, filters}: Runtime.runHandlers,
) => {
  let introduce = (numbers, tables, at, cellIn) => {
    let table = loop.tables->Array.getUnsafe(tables->TypedArray.get(at)->Option.getUnsafe)
    let number = numbers->TypedArray.get(at)->Option.getUnsafe
    table
    ->cellIn
    ->Option.forEach((cell: cell) => {
      cell.number = Some(number)
      loop.cellsByNumber->Map.set(number, cell)
    })
  }
  introducedIds->Array.forEachWithIndex((id, at) =>
    introduce(introducedNumbers, introducedTables, at, table => Some(
      table->cellOf(id->S.parseOrThrow(table.entityConfig.table->Table.getIdSchema)),
    ))
  )
  // A filter that nothing here uses any more is gone.
  filters.introducedTexts->Array.forEachWithIndex((text, at) =>
    introduce(filters.introducedNumbers, filters.introducedTables, at, table =>
      table.filters->Map.get(text)
    )
  )
}

// Calls `take` with the cell and the row at that place in the message.
let takeRow = (loop: t, {rowNumbers, rows}: Runtime.runHandlers, at, take) => {
  let cell =
    loop.cellsByNumber
    ->Map.get(rowNumbers->TypedArray.get(at)->Option.getUnsafe)
    ->Option.getOrThrow(~message="Internal error: Rust sent a row under a number it never told.")
  take(
    cell,
    switch rows->Array.getUnsafe(at)->Null.toOption {
    | Some(values) => cell.table.toEntity(values)->Null.make
    | None => Null.null
    },
  )
}

// The cells of the rows that match filters, from one place in the message to another.
let cellsTold = (loop: t, {filters: {rows}}: Runtime.runHandlers, ~from, ~end) => {
  let cells = []
  for at in from to end - 1 {
    loop.cellsByNumber
    ->Map.get(rows->TypedArray.get(at)->Option.getUnsafe)
    ->Option.forEach(cell => cells->Array.push(cell)->ignore)
  }
  cells
}

// The rows that match the filter at that place in the message.
let matchingTold = (loop: t, {filters: {rowEnds}} as message: Runtime.runHandlers, ~at) => {
  let endAt = place => place < 0 ? 0 : rowEnds->TypedArray.get(place)->Option.getUnsafe
  loop->cellsTold(message, ~from=endAt(2 * at - 1), ~end=endAt(2 * at))
}

// Has the matches of the filter known from now on, if that is of use. `at` is the place of the
// filter in the message, and `position` that of the event it was told for.
let learnFrom = (
  loop: t,
  {handOvers, filters: {rowEnds}} as message: Runtime.runHandlers,
  cell: cell,
  filter: filter,
  ~at,
  ~position,
  ~matching,
) => {
  let isShared = filter.toldTo !== 0. && filter.toldTo !== position
  filter.toldTo = position

  // Each row at hand is compared with every known filter that names no values. A handler may read
  // by another range for each event, so such a filter is only kept once two events asked for it.
  if !filter.isKnown && (isShared || filter.parsed->KnownFilters.valuesNamed !== None) {
    let since = loop.leftSince->Array.filter(({leftIn}) => leftIn >= handOvers)
    let endAt = place => rowEnds->TypedArray.get(place)->Option.getUnsafe
    let later = loop->cellsTold(message, ~from=endAt(2 * at), ~end=endAt(2 * at + 1))
    if !(since->Array.some(({isAnyLost}) => isAnyLost)) {
      let left =
        since->Array.flatMap(left => left->KnownFilters.mayMatch(cell.table, filter.parsed))
      cell->learnFilter(filter, ~mayMatch=[matching, later, left]->Array.flat)
    }
  }
}

// Tells the run which rows match the filters at those places in the message.
let takeFilters = (
  loop: t,
  run: run,
  {filters: {numbers}} as message: Runtime.runHandlers,
  ~from,
  ~end,
) =>
  for at in from to end - 1 {
    let matching = loop->matchingTold(message, ~at)
    switch loop.cellsByNumber->Map.get(numbers->TypedArray.get(at)->Option.getUnsafe) {
    | Some({filter} as cell) =>
      let ownFilters = switch run.ownFilters->Null.toOption {
      | Some(ownFilters) => ownFilters
      | None =>
        let ownFilters = Map.make()
        run.ownFilters = ownFilters->Null.make
        ownFilters
      }
      ownFilters->Map.set(cell, matching)
      filter
      ->Null.toOption
      ->Option.forEach(filter =>
        loop->learnFrom(message, cell, filter, ~at, ~position=run.event.position, ~matching)
      )
    // The filter was let go of since, and the run asks again.
    | None => ()
    }
  }

let earlyRefusalMessage = "Storage couldn't read what the handler asked for."

// Storage refused a read that the run waits for. That only fails the batch if the run counts. An
// early one may have read by a value that a row had by mistake.
let refuse = (loop: t, run, cell, {message, reason}: Runtime.refusal) => {
  let {position} = run.event
  let isForGood = switch loop.batch {
  | _ if run.kind !== Preload => true
  | Some({end}) =>
    position < end && position === loop.nextEventInOrder && loop->ranUntil === position
  | None => false
  }
  let reason = Utils.Error.make(isForGood ? reason : earlyRefusalMessage)
  run.asked->Array.forEach(asked =>
    switch asked {
    | {askedFor: Cell(other), answered: None} if other === cell =>
      asked.answered = Some(Outcome(Error(reason)))
      if isForGood {
        run.refusedRead = Some(Persistence.StorageError({message, reason}))
      }
    | _ => ()
    }
  )
}

// Takes in what runs of handlers that read `context.isPreload` wait for. Rows that an event left
// since are at hand already, in a newer version.
let takeLookups = (
  loop: t,
  {handOvers, rowNumbers, filters: {numbers}, refusedLookups} as message: Runtime.runHandlers,
) =>
  if handOvers > loop.lastHandOverThatForgotRows {
    for at in 0 to rowNumbers->TypedArray.length - 1 {
      loop->takeRow(message, at, (cell, row) =>
        if !cell.isAtHand {
          cell->putRow(row, ~leftAt=0.)
          loop->noteRowPutAtHand(cell)
        }
      )
    }
    if numbers->TypedArray.length > 0 {
      // Rust hears of the rows left so far, so what it tells of filters later covers them.
      loop->tellOfStretch(~end=loop->ranUntil)
    }
    let runs = loop->awaitingRuns
    for at in 0 to numbers->TypedArray.length - 1 {
      let matching = loop->matchingTold(message, ~at)
      switch loop.cellsByNumber->Map.get(numbers->TypedArray.get(at)->Option.getUnsafe) {
      | Some({filter} as cell) =>
        runs->Array.forEach(({event: {position}} as run) =>
          run.asked->Array.forEach(asked =>
            if (
              asked.answered === None &&
              asked.toldInHandOver < handOvers &&
              switch asked.askedFor {
              | Cell(other) => other === cell
              | OutputOf(_) => false
              }
            ) {
              asked.answered = Some(Matching(matching))
              filter
              ->Null.toOption
              ->Option.forEach(
                filter => loop->learnFrom(message, cell, filter, ~at, ~position, ~matching),
              )
            }
          )
        )
      | None => ()
      }
    }
    refusedLookups->Array.forEach(({number, refusal}) =>
      loop.cellsByNumber
      ->Map.get(number)
      ->Option.forEach(cell => runs->Array.forEach(run => loop->refuse(run, cell, refusal)))
    )
    runs->Array.forEach(run => {
      run.asked->Array.forEach(asked =>
        switch asked {
        | {askedFor: Cell({filter, isAtHand: true, row}), answered: None} if filter === Null.null =>
          asked.answered = Some(Row(row))
        | _ => ()
        }
      )
      loop->answerRound(run)
    })
  }

let takeAnswers = (
  loop: t,
  {positions, rowEnds, rowNumbers, filters: {numbers, runEnds}} as message: Runtime.runHandlers,
) => {
  let endOf = ends =>
    switch positions->TypedArray.length {
    | 0 => 0
    | runs => ends->TypedArray.get(runs - 1)->Option.getUnsafe
    }
  let from = endOf(rowEnds)
  let filtersFrom = endOf(runEnds)
  switch loop->awaitingRuns->Array.get(0) {
  | _ if loop->readsIsPreload => loop->takeLookups(message)
  | Some(run) if from < rowNumbers->TypedArray.length || filtersFrom < numbers->TypedArray.length =>
    for at in from to rowNumbers->TypedArray.length - 1 {
      loop->takeRow(message, at, (cell, row) => {
        run->ownRows->Option.forEach(ownRows => ownRows->Map.set(cell, row))
        run.asked
        ->Array.find(({askedFor, answered}) =>
          answered === None &&
            switch askedFor {
            | Cell(asked) => asked === cell
            | OutputOf(_) => false
            }
        )
        ->Option.forEach(asked => asked.answered = Some(Row(row)))
      })
    }
    loop->takeFilters(run, message, ~from=filtersFrom, ~end=numbers->TypedArray.length)
    run.asked->Array.forEach(asked =>
      if asked.answered === None {
        asked.answered = switch (asked.askedFor, run.ownFilters->Null.toOption) {
        | (Cell(cell), Some(ownFilters)) =>
          ownFilters->Map.get(cell)->Option.map(cells => Matching(cells))
        | _ => None
        }
      }
    )
    loop->answerRound(run)
  | _ => ()
  }
}

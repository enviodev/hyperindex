// What a handler reads by id, learned from the rows its runs missed, so a
// batch can have those rows before running any of its events.
//
// An id is learned as a template: literal text and values of the event (a
// param, as it is or lowercased, its source address, its chain id) or of a
// row an earlier recipe reads (a pool's token). `1_0xabc#-887270` is the chain
// id, `_`, a lowercased param, `#` and another param. An id with no value in
// it is a constant. A row is read once the rows its
// template takes fields of are there: in stages. Anything is learned once it
// explained two ids, or one id twice.
//
// Learning wrong costs a read nothing asked for, never a wrong row.

type value =
  | Param(string)
  | SrcAddress
  | ChainId
  // The field `field` of the row recipe `from` reads.
  | Field({from: int, field: string})

type part =
  | Literal(string)
  | Value({value: value, lowercase: bool})

type shape =
  | Template(array<part>)
  // Every element of the list field `field` of the row recipe `from` reads.
  | Elements({from: int, field: string})

type recipe = {
  entityConfig: Internal.entityConfig,
  shape: shape,
  // How many rows have to be read one after another before this one's id is
  // known.
  stage: int,
}

type t = {
  recipes: array<recipe>,
  mutable stages: int,
  // What explained one id so far, by its spelling: that id, and the event it
  // was read for.
  candidates: Utils.Map.t<string, (string, Internal.event)>,
  // Misses it may still learn from in the running batch: learning looks at
  // every recipe's row, and a batch's first misses teach what the rest would.
  mutable budget: int,
}

// Past this many recipes the ids are not templates.
let maxRecipes = 32
let budgetPerBatch = 256
let maxCandidates = 1024
// A longer list names rows a handler reads only some of.
let maxElements = 16
// Longer literal text is one event's data, not part of a template.
let maxConstantLength = 24
// A shorter value is found in an id by chance.
let minValueLength = 3

let make = (): t => {recipes: [], stages: 0, candidates: Utils.Map.make(), budget: 0}

let startBatch = (learned: t) => learned.budget = budgetPerBatch

type eventFields = {params: Nullable.t<dict<unknown>>, srcAddress: Nullable.t<string>}

external fieldsOf: Internal.event => eventFields = "%identity"

let textOf = (value: unknown) =>
  switch typeof(value) {
  | #string => value->(Utils.magic: unknown => string)->Null.make
  | #number | #bigint => String.make(value)->Null.make
  | _ => Null.null
  }

// The row the batch's tables hold of `entityConfig` by `id`, if they do.
let heldRow = (~hostState, ~entityConfig: Internal.entityConfig, ~chainId, ~id: string) => {
  let table =
    hostState->InMemoryStore.getInMemTable(
      ~entityConfig,
      ~scope=entityConfig->InMemoryStore.entityScope(~chainId),
    )
  // Its id is text: only such entities have recipes.
  switch table.latestEntityChangeById->Utils.Map.get(id) {
  | Some(Set({entity})) => Some(entity->(Utils.magic: Internal.entity => dict<unknown>))
  | Some(Delete(_)) | None => None
  }
}

// The id each recipe names for one event, by recipe. A Field takes its row's
// from here.
type ids = array<Null.t<string>>

let valueOf = (learned: t, value, ~ids: ids, ~event, ~hostState, ~chainId): Null.t<string> =>
  switch value {
  | Param(param) =>
    switch (event->fieldsOf).params->Nullable.toOption {
    | Some(params) => params->Dict.getUnsafe(param)->textOf
    | None => Null.null
    }
  | SrcAddress => (event->fieldsOf).srcAddress->Nullable.toOption->Null.fromOption
  | ChainId => chainId->ChainId.toString->Null.make
  | Field({from, field}) =>
    switch ids->Array.getUnsafe(from)->Null.toOption {
    | None => Null.null
    | Some(id) =>
      let {entityConfig} = learned.recipes->Array.getUnsafe(from)
      switch heldRow(~hostState, ~entityConfig, ~chainId, ~id) {
      | Some(row) => row->Dict.getUnsafe(field)->textOf
      | None => Null.null
      }
    }
  }

let idOf = (learned: t, parts, ~ids, ~event, ~hostState, ~chainId): Null.t<string> => {
  let id = ref("")
  let isKnown = ref(true)
  let index = ref(0)
  while isKnown.contents && index.contents < parts->Array.length {
    switch parts->Array.getUnsafe(index.contents) {
    | Literal(text) => id := id.contents ++ text
    | Value({value, lowercase}) =>
      switch learned->valueOf(value, ~ids, ~event, ~hostState, ~chainId)->Null.toOption {
      | Some(text) => id := id.contents ++ (lowercase ? text->String.toLowerCase : text)
      | None => isKnown := false
      }
    }
    index := index.contents + 1
  }
  isKnown.contents ? id.contents->Null.make : Null.null
}

// Adds the row `id` names to `misses`, unless the batch holds it.
let addMiss = (misses, entityConfig: Internal.entityConfig, id, ~hostState, ~chainId) => {
  let scope = entityConfig->InMemoryStore.entityScope(~chainId)
  let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
  if (
    !(table.latestEntityChangeById->Utils.Map.has(id)) &&
    // Postgres holds no text with a NUL, and refuses to look for one: a read
    // nothing asked for must not fail the run.
    !(id->String.includes("\x00"))
  ) {
    misses
    ->Array.push(HandlerAttempt.ById({entityConfig, scope, entityId: id->EntityId.unsafeOfString}))
    ->ignore
  }
}

// Adds the rows the recipes of `stage` name for `event`, and its batch doesn't
// hold yet, to `misses`. The rows of the stages before it are in the batch's
// tables, and `ids` is what those named.
let predict = (learned: t, ~stage, ~ids: ids, ~event, ~hostState, ~chainId, ~misses) =>
  for index in 0 to learned.recipes->Array.length - 1 {
    let recipe = learned.recipes->Array.getUnsafe(index)
    if recipe.stage === stage {
      switch recipe.shape {
      | Template(parts) =>
        let id = learned->idOf(parts, ~ids, ~event, ~hostState, ~chainId)
        ids->Array.setUnsafe(index, id)
        switch id->Null.toOption {
        | Some(id) => misses->addMiss(recipe.entityConfig, id, ~hostState, ~chainId)
        | None => ()
        }
      | Elements({from, field}) =>
        ids->Array.setUnsafe(index, Null.null)
        switch ids->Array.getUnsafe(from)->Null.toOption {
        | None => ()
        | Some(id) =>
          let {entityConfig} = learned.recipes->Array.getUnsafe(from)
          switch heldRow(~hostState, ~entityConfig, ~chainId, ~id) {
          | Some(row) =>
            let elements = row->Dict.getUnsafe(field)
            if Array.isArray(elements) {
              let elements = elements->(Utils.magic: unknown => array<unknown>)
              if elements->Array.length <= maxElements {
                elements->Array.forEach(element =>
                  if typeof(element) === #string {
                    misses->addMiss(
                      recipe.entityConfig,
                      element->(Utils.magic: unknown => string),
                      ~hostState,
                      ~chainId,
                    )
                  }
                )
              }
            }
          | None => ()
          }
        }
      }
    }
  }

let isWordChar = (text: string, index) =>
  switch text->String.charCodeAt(index) {
  | Some(code) =>
    (code >= 48 && code <= 57) || code >= 65 && code <= 90 || (code >= 97 && code <= 122)
  | None => false
  }

// `id` as literal text and the values it holds, each whole between
// characters that are not letters or digits. None when it holds none.
let templateOf = (id: string, ~values: array<(value, string)>) => {
  let parts = []
  let hasValue = ref(false)
  let literalFrom = ref(0)
  let at = ref(0)
  let length = id->String.length
  let endLiteral = () =>
    if literalFrom.contents < at.contents {
      parts
      ->Array.push(Literal(id->String.slice(~start=literalFrom.contents, ~end=at.contents)))
      ->ignore
    }
  while at.contents < length {
    let start = at.contents
    let longest = ref(None)
    let longestLength = ref(0)
    if start === 0 || !(id->isWordChar(start - 1)) {
      values->Array.forEach(((value, text)) => {
        let end = start + text->String.length
        if (
          text->String.length > longestLength.contents &&
          end <= length &&
          !(end < length && id->isWordChar(end))
        ) {
          let slice = id->String.slice(~start, ~end)

          // As it is whenever that reads the same: a sample with no letter
          // can't tell, and the next one with letters teaches the other.
          if slice === text {
            longest := Some(Value({value, lowercase: false}))
            longestLength := text->String.length
          } else if slice === text->String.toLowerCase {
            longest := Some(Value({value, lowercase: true}))
            longestLength := text->String.length
          }
        }
      })
    }
    switch longest.contents {
    | Some(part) =>
      endLiteral()
      parts->Array.push(part)->ignore
      hasValue := true
      at := start + longestLength.contents
      literalFrom := at.contents
    | None => at := start + 1
    }
  }
  endLiteral()
  hasValue.contents ? Some(parts) : None
}

// Literal text this long is one event's data.
let isData = parts =>
  parts->Array.some(part =>
    switch part {
    | Literal(text) => text->String.length > maxConstantLength
    | Value(_) => false
    }
  )

// Learns from a row a run of the handler missed.
let learn = (
  learned: t,
  ~event: Internal.event,
  ~miss: HandlerAttempt.miss,
  ~hostState,
  ~chainId,
) =>
  switch miss {
  | ById({entityConfig, entityId})
    if learned.budget > 0 &&
    learned.recipes->Array.length < maxRecipes &&
    entityConfig.table.entityIdToKey === Table.stringEntityIdToKey &&
    typeof(entityId) === #string =>
    learned.budget = learned.budget - 1
    let id = entityId->(Utils.magic: EntityId.t => string)
    let stageAfter = from => (learned.recipes->Array.getUnsafe(from)).stage + 1
    let add = shape => {
      let spelling = entityConfig.name ++ shape->JSON.stringifyAny->Option.getOr("")
      switch learned.candidates->Utils.Map.get(spelling) {
      | None =>
        if learned.candidates->Map.size < maxCandidates {
          learned.candidates->Utils.Map.set(spelling, (id, event))->ignore
        }
      | Some((seenId, seenFor)) if seenId === id && seenFor === event => ()
      | Some(_) =>
        let stage = switch shape {
        | Elements({from}) => stageAfter(from)
        | Template(parts) =>
          parts->Array.reduce(0, (stage, part) =>
            switch part {
            | Value({value: Field({from})}) => Math.Int.max(stage, stageAfter(from))
            | _ => stage
            }
          )
        }
        if (
          !(
            learned.recipes->Array.some(known =>
              known.entityConfig === entityConfig &&
                known.shape->JSON.stringifyAny == shape->JSON.stringifyAny
            )
          )
        ) {
          learned.recipes->Array.push({entityConfig, shape, stage})->ignore
          learned.stages = Math.Int.max(learned.stages, stage + 1)
        }
      }
    }

    let values = [(ChainId, chainId->ChainId.toString)]
    let addValue = (value, text: Null.t<string>) =>
      switch text->Null.toOption {
      | Some(text) if text->String.length >= minValueLength =>
        values->Array.push((value, text))->ignore
      | _ => ()
      }
    let {params, srcAddress} = event->fieldsOf
    addValue(SrcAddress, srcAddress->Nullable.toOption->Null.fromOption)
    switch params->Nullable.toOption {
    | Some(params) =>
      params->Utils.Dict.forEachWithKey((value, param) => addValue(Param(param), value->textOf))
    | None => ()
    }

    // The fields of the rows the known recipes read for this event.
    let elements = ref(None)
    let ids = []
    for stage in 0 to learned.stages - 1 {
      learned->predict(~stage, ~ids, ~event, ~hostState, ~chainId, ~misses=[])
    }
    learned.recipes->Array.forEachWithIndex(({entityConfig: fromConfig}, from) =>
      switch ids->Array.getUnsafe(from)->Null.toOption {
      | None => ()
      | Some(fromId) =>
        switch heldRow(~hostState, ~entityConfig=fromConfig, ~chainId, ~id=fromId) {
        | None => ()
        | Some(row) =>
          row->Utils.Dict.forEachWithKey((value, field) =>
            if Array.isArray(value) {
              if value->(Utils.magic: unknown => array<string>)->Array.includes(id) {
                elements := Some(Elements({from, field}))
              }
            } else {
              addValue(Field({from, field}), value->textOf)
            }
          )
        }
      }
    )

    switch (elements.contents, templateOf(id, ~values)) {
    // A list naming the id names it whole.
    | (Some(shape), _) => add(shape)
    | (None, Some(parts)) =>
      if !(parts->isData) {
        add(Template(parts))
      }
    | (None, None) =>
      if id->String.length <= maxConstantLength {
        add(Template([Literal(id)]))
      }
    }
  | _ => ()
  }

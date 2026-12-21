// What a handler reads by id, learned from the rows its runs missed. A batch
// reads those rows for every event of the handler before running any, so
// most runs find what they read and run once, in event order.
//
// An id is learned as a template: literal text and values of the event (a
// param, as it is or lowercased, its source address, its chain id) or of a
// row an earlier recipe reads (a pool's token), as `1_0xabc#-887270` is the
// chain id, `_`, a lowercased param, `#` and another param. One with no value
// is a constant, learned once seen twice. The rows are read in stages: those
// a stage names point at the next stage's.

type value =
  | Param(string)
  | SrcAddress
  | ChainId
  // The field `field` of the row recipe `from` reads.
  | Field({from: int, field: string})
  // Every element of the list field `field` of the row recipe `from` reads:
  // a recipe with one names as many ids as the list holds.
  | Element({from: int, field: string})

type part =
  | Literal(string)
  | Value({value: value, lowercase: bool})

type recipe = {entityConfig: Internal.entityConfig, parts: array<part>}

type learned = {
  recipes: array<recipe>,
  // Ids no template explained, by entity name and id, counted: one seen
  // twice is a constant.
  candidates: dict<int>,
  // Of the runs whose rows were predicted, how many ran and how many missed
  // a row, in the batch counted and the one before: a handler whose
  // predicted runs rarely miss reads little else, so its events need no
  // run to find their rows.
  mutable countedBatch: int,
  mutable predictedRuns: int,
  mutable predictedMisses: int,
  mutable lastPredictedRuns: int,
  mutable lastPredictedMisses: int,
  // Misses it may still learn from in the batch counted: learning costs a
  // look at every recipe's rows, and the first misses of a batch teach what
  // the rest would.
  mutable learnBudget: int,
}

let learnBudgetPerBatch = 256

// A longer list field names rows a handler reads only some of.
let maxElements = 16

// Counts the batches, for `learned`'s counts.
let batch = ref(0)
let startBatch = () => batch := batch.contents + 1

let roll = (learned: learned) =>
  if learned.countedBatch !== batch.contents {
    if learned.predictedRuns > 0 {
      learned.lastPredictedRuns = learned.predictedRuns
      learned.lastPredictedMisses = learned.predictedMisses
    }
    learned.countedBatch = batch.contents
    learned.predictedRuns = 0
    learned.predictedMisses = 0
    learned.learnBudget = learnBudgetPerBatch
  }

// Its events need no run to find their rows: a predicted run of it missed
// at most one row in twenty in the last batch that had one.
let isPredicted = (learned: learned) => {
  learned->roll
  learned.recipes->Utils.Array.notEmpty &&
    learned.lastPredictedMisses * 20 <= learned.lastPredictedRuns
}

let countPredictedRun = (learned: learned) => {
  learned->roll
  learned.predictedRuns = learned.predictedRuns + 1
}

// Past this many recipes a handler learns no more: its ids are not
// templates.
let maxRecipes = 32

// By the handler's event config, which every item of it shares.
let learnedByEvent: WeakMap.t<Internal.eventConfig, learned> = WeakMap.make()

let learnedOf = (eventConfig: Internal.eventConfig) => learnedByEvent->WeakMap.get(eventConfig)

type eventFields = {params: Nullable.t<dict<unknown>>, srcAddress: Nullable.t<string>}

let fieldsOf = (event: Internal.event) => event->(Utils.magic: Internal.event => eventFields)

let toArray = option =>
  switch option {
  | Some(value) => [value]
  | None => []
  }

let textOf = (value: unknown) =>
  switch typeof(value) {
  | #string => Some(value->(Utils.magic: unknown => string))
  | #number | #bigint => Some(value->(Utils.magic: unknown => {..})->String.make)
  | _ => None
  }

// The row the batch's tables hold of `entityConfig` by `id`, if they do.
let heldRow = (~hostState, ~entityConfig: Internal.entityConfig, ~chainId, ~id: string) => {
  let table =
    hostState->InMemoryStore.getInMemTable(
      ~entityConfig,
      ~scope=entityConfig->InMemoryStore.entityScope(~chainId),
    )
  switch table.latestEntityChangeById->Utils.Map.get(
    table.entityIdToKey(id->(Utils.magic: string => EntityId.t)),
  ) {
  | Some(Set({entity})) => Some(entity->(Utils.magic: Internal.entity => dict<unknown>))
  | Some(Delete(_)) | None => None
  }
}

// The ids recipe `index` reads for an event, made of what is at hand: a
// Field's row must be in the batch's tables already. One unless an Element
// names a list.
let rec idsOf = (learned: learned, index, ~event, ~hostState, ~chainId): array<string> => {
  let recipe = learned.recipes->Array.getUnsafe(index)
  recipe.parts->Array.reduce([""], (prefixes, part) =>
    switch part {
    | Literal(text) => prefixes->Array.map(prefix => prefix ++ text)
    | Value({value, lowercase}) =>
      let texts =
        learned
        ->valuesOf(value, ~event, ~hostState, ~chainId)
        ->Array.map(text => lowercase ? text->String.toLowerCase : text)
      prefixes->Array.flatMap(prefix => texts->Array.map(text => prefix ++ text))
    }
  )
}
and valuesOf = (learned: learned, value, ~event, ~hostState, ~chainId): array<string> => {
  let ofRow = (~from, ~field, ~asList) =>
    learned
    ->idsOf(from, ~event, ~hostState, ~chainId)
    ->Array.flatMap(fromId =>
      switch heldRow(
        ~hostState,
        ~entityConfig=(learned.recipes->Array.getUnsafe(from)).entityConfig,
        ~chainId,
        ~id=fromId,
      )->Option.flatMap(row => row->Utils.Dict.dangerouslyGetNonOption(field)) {
      | Some(value) if asList && Array.isArray(value) =>
        let elements = value->(Utils.magic: unknown => array<unknown>)
        elements->Array.length <= maxElements ? elements->Array.filterMap(textOf) : []
      | Some(value) if !asList => value->textOf->toArray
      | _ => []
      }
    )
  switch value {
  | Param(param) =>
    (event->fieldsOf).params
    ->Nullable.toOption
    ->Option.flatMap(params => params->Utils.Dict.dangerouslyGetNonOption(param))
    ->Option.flatMap(textOf)
    ->toArray
  | SrcAddress => (event->fieldsOf).srcAddress->Nullable.toOption->toArray
  | ChainId => [chainId->ChainId.toString]
  | Field({from, field}) => ofRow(~from, ~field, ~asList=false)
  | Element({from, field}) => ofRow(~from, ~field, ~asList=true)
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
  let literal = ref("")
  let index = ref(0)
  let length = id->String.length
  let hasValue = ref(false)
  while index.contents < length {
    let at = index.contents
    let isStart = at === 0 || !(id->isWordChar(at - 1))
    let matched = if isStart {
      values->Array.reduce(None, (best, (value, text)) => {
        let textLength = text->String.length
        let end = at + textLength
        let bestLength = switch best {
        | Some((_, _, bestLength)) => bestLength
        | None => 0
        }
        if textLength > bestLength && end <= length && (end === length || !(id->isWordChar(end))) {
          let slice = id->String.slice(~start=at, ~end)

          // As it is whenever that reads the same: a sample with no letter
          // can't tell, and the next one with letters learns the other.
          if slice === text {
            Some((value, false, textLength))
          } else if slice === text->String.toLowerCase {
            Some((value, true, textLength))
          } else {
            best
          }
        } else {
          best
        }
      })
    } else {
      None
    }
    switch matched {
    | Some((value, lowercase, textLength)) =>
      if literal.contents !== "" {
        parts->Array.push(Literal(literal.contents))->ignore
        literal := ""
      }
      parts->Array.push(Value({value, lowercase}))->ignore
      hasValue := true
      index := at + textLength
    | None =>
      literal := literal.contents ++ id->String.charAt(at)
      index := at + 1
    }
  }
  if literal.contents !== "" {
    parts->Array.push(Literal(literal.contents))->ignore
  }
  hasValue.contents ? Some(parts) : None
}

let samePart = (a, b) =>
  switch (a, b) {
  | (Literal(a), Literal(b)) => a === b
  | (Value(a), Value(b)) =>
    a.lowercase === b.lowercase &&
      switch (a.value, b.value) {
      | (Param(a), Param(b)) => a === b
      | (SrcAddress, SrcAddress) | (ChainId, ChainId) => true
      | (Field(a), Field(b)) => a.from === b.from && a.field === b.field
      | (Element(a), Element(b)) => a.from === b.from && a.field === b.field
      | _ => false
      }
  | _ => false
  }

let add = (learned: learned, recipe: recipe) => {
  let isKnown =
    learned.recipes->Array.some(known =>
      known.entityConfig === recipe.entityConfig &&
      known.parts->Array.length === recipe.parts->Array.length &&
      known.parts->Array.everyWithIndex((part, index) =>
        samePart(part, recipe.parts->Array.getUnsafe(index))
      )
    )
  if !isKnown {
    learned.recipes->Array.push(recipe)->ignore
  }
}

// Learns from a row a run of the handler missed: the template its id is. A
// miss of a run whose rows were predicted shows the handler reads more than
// its recipes.
let learn = (
  ~event: Internal.event,
  ~eventConfig: Internal.eventConfig,
  ~miss: HandlerAttempt.miss,
  ~predicted,
  ~hostState,
  ~chainId,
) => {
  let learned = switch learnedOf(eventConfig) {
  | Some(learned) => learned
  | None =>
    let learned = {
      recipes: [],
      candidates: Dict.make(),
      countedBatch: batch.contents,
      predictedRuns: 0,
      predictedMisses: 0,
      lastPredictedRuns: 0,
      lastPredictedMisses: 0,
      learnBudget: learnBudgetPerBatch,
    }
    learnedByEvent->WeakMap.set(eventConfig, learned)->ignore
    learned
  }
  learned->roll
  if predicted {
    learned.predictedMisses = learned.predictedMisses + 1
  }
  learned.learnBudget = learned.learnBudget - 1
  switch miss {
  | ById({entityConfig, entityId})
    if learned.recipes->Array.length < maxRecipes && learned.learnBudget >= 0 =>
    switch entityId->(Utils.magic: EntityId.t => unknown)->textOf {
    | Some(id) =>
      let values = [(ChainId, chainId->ChainId.toString)]
      switch (event->fieldsOf).srcAddress->Nullable.toOption {
      | Some(address) => values->Array.push((SrcAddress, address))->ignore
      | None => ()
      }
      switch (event->fieldsOf).params->Nullable.toOption {
      | Some(params) =>
        params->Utils.Dict.forEachWithKey((value, param) =>
          switch value->textOf {
          | Some(text) => values->Array.push((Param(param), text))->ignore
          | None => ()
          }
        )
      | None => ()
      }
      // A list field holding the id names it whole: an Element.
      let element = ref(None)
      learned.recipes->Array.forEachWithIndex(({entityConfig: fromConfig}, from) =>
        learned
        ->idsOf(from, ~event, ~hostState, ~chainId)
        ->Array.forEach(fromId =>
          switch heldRow(~hostState, ~entityConfig=fromConfig, ~chainId, ~id=fromId) {
          | Some(row) =>
            row->Utils.Dict.forEachWithKey(
              (value, field) =>
                if Array.isArray(value) {
                  if (
                    value
                    ->(Utils.magic: unknown => array<unknown>)
                    ->Array.some(element => element->textOf === Some(id))
                  ) {
                    element := Some(Element({from, field}))
                  }
                } else {
                  switch value->textOf {
                  | Some(text) => values->Array.push((Field({from, field}), text))->ignore
                  | None => ()
                  }
                },
            )
          | None => ()
          }
        )
      )
      // A short value matches by chance: a fee of 500 in an id.
      let values = values->Array.filter(((value, text)) =>
        text->String.length >= 3 ||
          switch value {
          | ChainId => true
          | _ => false
          }
      )
      switch (element.contents, templateOf(id, ~values)) {
      | (Some(value), _) => learned->add({entityConfig, parts: [Value({value, lowercase: false})]})
      | (None, Some(parts)) => learned->add({entityConfig, parts})
      // A long id read for one event is data, not a constant.
      | (None, None) if id->String.length > 24 => ()
      | (None, None) =>
        let candidate = (entityConfig.name :> string) ++ ":" ++ id
        let seen =
          learned.candidates->Utils.Dict.dangerouslyGetNonOption(candidate)->Option.getOr(0)
        if seen >= 1 {
          learned->add({entityConfig, parts: [Literal(id)]})
        } else {
          learned.candidates->Dict.set(candidate, seen + 1)
        }
      }
    | None => ()
    }
  | _ => ()
  }
}

// The ids the learned recipes name for `event` that its batch's tables don't
// hold yet, as misses: those made of what the tables hold now. Called again
// once those land, for the next stage.
let predict = (~event: Internal.event, ~learned: learned, ~hostState, ~chainId, ~misses) =>
  learned.recipes->Array.forEachWithIndex(({entityConfig}, index) =>
    learned
    ->idsOf(index, ~event, ~hostState, ~chainId)
    ->Array.forEach(id => {
      let scope = entityConfig->InMemoryStore.entityScope(~chainId)
      let table = hostState->InMemoryStore.getInMemTable(~entityConfig, ~scope)
      let entityId = id->(Utils.magic: string => EntityId.t)
      if !(table.latestEntityChangeById->Utils.Map.has(table.entityIdToKey(entityId))) {
        misses->Array.push(HandlerAttempt.ById({entityConfig, scope, entityId}))->ignore
      }
    })
  )

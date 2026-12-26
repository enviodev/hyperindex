module Call = {
  type input
  type output
  type t = {
    input: input,
    resolve: output => unit,
    reject: exn => unit,
    mutable promise: promise<output>,
  }
}

module Group = {
  type t = {
    // Unique calls by input as a key, in the order asked: the order those in memory
    // end in. A dict would put keys that look like numbers first.
    calls: Map.t<string, Call.t>,
    // The keys of those the next load takes.
    mutable collected: array<string>,
    load: (
      array<Call.input>,
      ~onOutput: (~inputKey: string, ~output: Call.output) => unit,
      ~onError: (~inputKey: string, ~exn: exn) => unit,
    ) => promise<unit>,
    getUnsafeInMemory: string => Call.output,
    hasInMemory: string => bool,
  }
}

type t = {
  // Batches of effect calls by the effect and its scope
  groups: dict<Group.t>,
  // Loads what is collected once the caller asked for all it asks for in one go.
  mutable isLoadAsked: bool,
  // Loads what is collected once the event loop turns.
  mutable isGroupedLoadAsked: bool,
}

let make = () => {
  groups: Dict.make(),
  isLoadAsked: false,
  isGroupedLoadAsked: false,
}

let loadCollected = ({groups}) =>
  groups
  ->Dict.keysToArray
  ->Utils.Array.forEachAsync(async key => {
    let group = groups->Dict.getUnsafe(key)
    let {calls, collected} = group
    group.collected = []

    let inputsToLoad = []
    // Those of this load that are not over. A later call for the same input is another's.
    let current: Map.t<string, Call.t> = Map.make()

    // Each call ends as its output comes: one may take far longer than another.
    let end = (inputKey, settle) =>
      switch current->Map.get(inputKey) {
      | Some(call) =>
        current->Map.delete(inputKey)->ignore
        calls->Map.delete(inputKey)->ignore
        settle(call)
      | None => ()
      }
    let endWithOutput = (~inputKey, ~output) =>
      end(inputKey, (call: Call.t) => call.resolve(output))
    let endWithError = (~inputKey, ~exn) =>
      end(inputKey, (call: Call.t) => call.reject(exn->Utils.prettifyExn))

    collected->Array.forEach(inputKey => {
      let call = calls->Map.get(inputKey)->Option.getUnsafe
      current->Map.set(inputKey, call)
      if group.hasInMemory(inputKey) {
        endWithOutput(~inputKey, ~output=group.getUnsafeInMemory(inputKey))
      } else {
        inputsToLoad->Array.push(call.input)->ignore
      }
    })

    if inputsToLoad->Utils.Array.notEmpty {
      try {
        await group.load(inputsToLoad, ~onOutput=endWithOutput, ~onError=endWithError)
      } catch {
      | exn =>
        current
        ->Map.keys
        ->Array.fromIterator
        ->Array.forEach(inputKey => endWithError(~inputKey, ~exn))
      }
    }

    // Clean up executed batch to reset
    // provided load function which
    // might have an outdated function context
    if calls->Map.size === 0 && groups->Utils.Dict.dangerouslyGetNonOption(key) === Some(group) {
      groups->Utils.Dict.deleteInPlace(key)
    }
  })

let askLoad = (loadManager, ~shouldGroup) =>
  if shouldGroup {
    if !loadManager.isGroupedLoadAsked {
      loadManager.isGroupedLoadAsked = true
      NodeJs.setImmediate(() => {
        loadManager.isGroupedLoadAsked = false
        loadManager->loadCollected
      })
    }
  } else if !loadManager.isLoadAsked {
    loadManager.isLoadAsked = true
    Promise.resolve()
    ->Promise.thenResolve(() => {
      loadManager.isLoadAsked = false
      loadManager->loadCollected
    })
    ->Promise.ignore
  }

let call = (
  loadManager,
  ~input,
  ~key,
  ~load,
  ~hasher,
  // Whether the call can wait for those other runs make until the event loop turns.
  ~shouldGroup,
  ~hasInMemory,
  ~getUnsafeInMemory,
) => {
  let inputKey = hasher(input)

  // We group external calls by operation to:
  // 1. Reduce the IO by allowing batch requests
  // 2. By allowing parallel processing of events
  //    and make awaits run at the same time
  //
  // The run of the event being handled waits alone, so an output in memory is given to
  // it at once.
  if !shouldGroup && hasInMemory(inputKey) {
    getUnsafeInMemory(inputKey)->Promise.resolve
  } else {
    let group = switch loadManager.groups->Utils.Dict.dangerouslyGetNonOption(key) {
    | Some(group) => group
    | None => {
        let g: Group.t = {
          calls: Map.make(),
          collected: [],
          load: load->(
            Utils.magic: (
              (
                array<'input>,
                ~onOutput: (~inputKey: string, ~output: 'output) => unit,
                ~onError: (~inputKey: string, ~exn: exn) => unit,
              ) => promise<unit>
            ) => (
              array<Call.input>,
              ~onOutput: (~inputKey: string, ~output: Call.output) => unit,
              ~onError: (~inputKey: string, ~exn: exn) => unit,
            ) => promise<unit>
          ),
          getUnsafeInMemory: getUnsafeInMemory->(
            Utils.magic: (string => 'output) => string => Call.output
          ),
          hasInMemory: hasInMemory->(Utils.magic: (string => bool) => string => bool),
        }
        loadManager.groups->Dict.set(key, g)
        g
      }
    }

    let promise = switch group.calls->Map.get(inputKey) {
    | Some(c) => c.promise
    | None => {
        let promise = Promise.make((resolve, reject) => {
          let call: Call.t = {
            input: input->(Utils.magic: 'input => Call.input),
            resolve,
            reject,
            promise: %raw(`null`),
          }
          group.calls->Map.set(inputKey, call)
          group.collected->Array.push(inputKey)->ignore
        })

        // Don't use ref since it'll allocate an object to store .contents
        (group.calls->Map.get(inputKey)->Option.getUnsafe).promise = promise
        promise
      }
    }
    if group.collected->Utils.Array.notEmpty {
      loadManager->askLoad(~shouldGroup)
    }
    promise->(Utils.magic: promise<Call.output> => promise<'output>)
  }
}

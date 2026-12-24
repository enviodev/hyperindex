module Call = {
  type input
  type output
  type t = {
    input: input,
    resolve: output => unit,
    reject: exn => unit,
    mutable promise: promise<output>,
    mutable isLoading: bool,
  }
}

module Group = {
  type t = {
    // Unique calls by input as a key, in the order asked: the order those in memory
    // end in. A dict would put keys that look like numbers first.
    calls: Map.t<string, Call.t>,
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
  mutable isCollecting: bool,
}

let make = () => {
  groups: Dict.make(),
  isCollecting: false,
}

let schedule = async loadManager => {
  // For the first schedule, wait for a microtask first
  // to collect all calls before the next await
  // If the loadManager is already collecting,
  // then we do nothing. The call will be automatically
  // handled when the promise below resolves
  loadManager.isCollecting = true
  await Promise.resolve()
  loadManager.isCollecting = false

  let groups = loadManager.groups
  groups
  ->Dict.keysToArray
  ->Utils.Array.forEachAsync(async key => {
    let group = groups->Dict.getUnsafe(key)
    let calls = group.calls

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

    calls->Map.forEachWithKey((call, inputKey) => {
      if !call.isLoading {
        call.isLoading = true
        current->Map.set(inputKey, call)
        if !group.hasInMemory(inputKey) {
          inputsToLoad->Array.push(call.input)->ignore
        }
      }
    })
    current
    ->Map.keys
    ->Array.fromIterator
    ->Array.forEach(inputKey =>
      if group.hasInMemory(inputKey) {
        endWithOutput(~inputKey, ~output=group.getUnsafeInMemory(inputKey))
      }
    )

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
}

let call = (
  loadManager,
  ~input,
  ~key,
  ~load,
  ~hasher,
  /*
   Whether the call should be grouped
   with the same calls until the next microtask
   or executed immediately
 */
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
  // The run at the front is alone, so an output in memory is given to it at once.
  if !shouldGroup && hasInMemory(inputKey) {
    getUnsafeInMemory(inputKey)->Promise.resolve
  } else {
    let group = switch loadManager.groups->Utils.Dict.dangerouslyGetNonOption(key) {
    | Some(group) => group
    | None => {
        let g: Group.t = {
          calls: Map.make(),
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

    switch group.calls->Map.get(inputKey) {
    | Some(c) => c.promise
    | None => {
        let promise = Promise.make((resolve, reject) => {
          let call: Call.t = {
            input: input->(Utils.magic: 'input => Call.input),
            resolve,
            reject,
            promise: %raw(`null`),
            isLoading: false,
          }
          group.calls->Map.set(inputKey, call)
        })

        // Don't use ref since it'll allocate an object to store .contents
        (group.calls->Map.get(inputKey)->Option.getUnsafe).promise = promise

        if !loadManager.isCollecting {
          let _: promise<unit> = loadManager->schedule
        }

        promise
      }
    }->(Utils.magic: promise<Call.output> => promise<'output>)
  }
}

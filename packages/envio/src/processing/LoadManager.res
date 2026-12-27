// Makes one call of all those for one input of an effect, and groups calls, for what
// storage has of them to be read at once.

type call = {
  args: Internal.effectArgs,
  promise: promise<Internal.effectOutput>,
  resolve: Internal.effectOutput => unit,
  reject: exn => unit,
}

type load = (
  array<Internal.effectArgs>,
  ~onOutput: (~inputKey: string, ~output: Internal.effectOutput) => unit,
  ~onError: (~inputKey: string, ~exn: exn) => unit,
) => promise<unit>

type group = {
  // Those that aren't over, by input.
  calls: Map.t<string, call>,
  // Those of them the next load takes.
  mutable collected: array<call>,
  load: load,
}

// By the effect and its scope.
type t = dict<group>

let make = (): t => Dict.make()

let loadCollected = async (groups: t, key, {calls, collected, load} as group: group) => {
  group.collected = []

  // Those of this load that are not over. A later call for the same input is another's.
  let current = collected->Array.map(call => (call.args.cacheKey, call))->Map.fromArray

  // Each call ends as its output comes: one may take far longer than another.
  let end = (inputKey, settle) =>
    switch current->Map.get(inputKey) {
    | Some(call) =>
      current->Map.delete(inputKey)->ignore
      calls->Map.delete(inputKey)->ignore
      settle(call)
    | None => ()
    }
  let onError = (~inputKey, ~exn) => end(inputKey, ({reject}) => reject(exn->Utils.prettifyExn))

  try await load(
    collected->Array.map(({args}) => args),
    ~onOutput=(~inputKey, ~output) => end(inputKey, ({resolve}) => resolve(output)),
    ~onError,
  ) catch {
  | exn =>
    current->Map.keys->Array.fromIterator->Array.forEach(inputKey => onError(~inputKey, ~exn))
  }

  // The next call may be of another effect of this name.
  if calls->Map.size === 0 && groups->Utils.Dict.dangerouslyGetNonOption(key) === Some(group) {
    groups->Utils.Dict.deleteInPlace(key)
  }
}

// `onNew` hears of a call no other run made. `canWait` is whether other runs may ask for more until the event loop turns. The run of
// the event being handled waits alone.
let call = (groups: t, args: Internal.effectArgs, ~key, ~load, ~canWait, ~onNew) => {
  let group = switch groups->Utils.Dict.dangerouslyGetNonOption(key) {
  | Some(group) => group
  | None =>
    let group = {calls: Map.make(), collected: [], load}
    groups->Dict.set(key, group)
    group
  }
  switch group.calls->Map.get(args.cacheKey) {
  | Some({promise}) => promise
  | None =>
    onNew()
    let {promise, resolve, reject} = Utils.Promise.withResolvers()
    let call = {args, promise, resolve, reject}
    group.calls->Map.set(args.cacheKey, call)
    group.collected->Array.push(call)->ignore
    let loadOnceAsked = () =>
      if group.collected->Utils.Array.notEmpty {
        groups->loadCollected(key, group)->Promise.ignore
      }
    if !canWait {
      Promise.resolve()->Promise.thenResolve(loadOnceAsked)->Promise.ignore
    } else if group.collected->Array.length === 1 {
      NodeJs.setImmediate(loadOnceAsked)
    }
    promise
  }
}

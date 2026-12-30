// Waiting until no microtask is left, and handling promises without making new ones.

@send
external onSettled: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"
let ignoreRejection = promise => promise->onSettled(ignore, ignore)->ignore
// Passes the error on as it is, so that a handler gets the one the effect threw.
let settle = (promise, onValue, onError) => promise->onSettled(onValue, onError)->ignore

@module("node:process")
external onceOver: (unit => unit) => unit = "nextTick"
let resolved = Promise.resolve()

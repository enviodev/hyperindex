// What goes on once the event loop has no microtask left, and promises nobody else handles.

@send
external onSettled: (promise<'a>, 'a => unit, exn => unit) => promise<unit> = "then"
let ignoreRejection = promise => promise->onSettled(ignore, ignore)->ignore
// Hands over an error as it is, for a handler to get the effect's own.
let settle = (promise, onValue, onError) => promise->onSettled(onValue, onError)->ignore

@module("node:process")
external onceOver: (unit => unit) => unit = "nextTick"
let resolved = Promise.resolve()

// The frames of a stack that are user code: outside envio, Node and
// dependencies. An error a user reads names these and nothing else.

@module("node:url") external fileURLToPath: string => string = "fileURLToPath"

let envioDirectory = fileURLToPath(%raw(`new URL("../..", import.meta.url).href`))

let current: unit => string = %raw(`() => new Error().stack ?? ""`)

let frames = stack =>
  stack->String.split("\n")->Array.filter(line => line->String.trimStart->String.startsWith("at "))

// The file and line a stack frame names, for a frame in a file.
let fileAndLine: string => option<(string, string)> = frame =>
  switch frame->String.match(/^\s*at (?:.*? \()?((?:file:\/\/|\/|[A-Za-z]:\\).*):(\d+):\d+\)?$/) {
  | Some([_, Some(location), Some(line)]) =>
    Some((location->String.startsWith("file://") ? fileURLToPath(location) : location, line))
  | _ => None
  }

let isEnvioFile = file => file->String.startsWith(envioDirectory)

// The file and line of a stack frame in user code.
let location = frame =>
  frame
  ->fileAndLine
  ->Option.filter(((file, _)) =>
    !(/[\\/]node_modules[\\/]/->RegExp.test(file)) && !(file->isEnvioFile)
  )

let userFrames = stack => stack->frames->Array.filter(frame => frame->location->Option.isSome)

let setStack: (JsExn.t, string) => unit = %raw(`(error, stack) => {
  if (error !== null && typeof error === "object") error.stack = stack;
}`)

let thrownByUserCode: WeakSet.t<JsExn.t> = WeakSet.make()

// Runs a user callback, marking what it throws as the user's, whatever the
// error's first frame: a built-in such as JSON.parse names no file.
let runUserCode = fn =>
  try fn() catch {
  | JsExn(error) =>
    let value = error->(Utils.magic: JsExn.t => unknown)
    if typeof(value) === #object && value !== %raw(`null`) {
      thrownByUserCode->WeakSet.add(error)->ignore
    }
    JsExn.throw(error)
  }

// An error envio raised: outside user code, or from envio's own code that
// user code called, such as the `chain.<Contract>.addresses` guard.
let isRaisedByEnvio = error =>
  !(thrownByUserCode->WeakSet.has(error)) ||
  error
  ->JsExn.stack
  ->Option.flatMap(stack => stack->frames->Array.get(0))
  ->Option.flatMap(fileAndLine)
  ->Option.mapOr(false, ((file, _)) => file->isEnvioFile)

// The error's message, then the user frames of its stack: what to fix and
// where. None for a thrown value that isn't an error.
let summarize = (error: JsExn.t) =>
  error
  ->JsExn.message
  ->Option.map(message =>
    switch error->JsExn.stack->Option.mapOr([], userFrames) {
    | [] => message
    | frames => `${message}\n${frames->Array.join("\n")}`
    }
  )

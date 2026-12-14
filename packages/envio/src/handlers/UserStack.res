// The frames of a stack that are user code: outside envio, Node and
// dependencies. An error a user reads names these and nothing else.

@module("node:url") external fileURLToPath: string => string = "fileURLToPath"

let envioDirectory = fileURLToPath(%raw(`new URL("../..", import.meta.url).href`))

let current: unit => string = %raw(`() => new Error().stack ?? ""`)

let frames = stack =>
  stack->String.split("\n")->Array.filter(line => line->String.trimStart->String.startsWith("at "))

// The file and line of a stack frame in user code.
let location: string => option<(string, string)> = frame =>
  switch frame->String.match(/(?:\(|at )((?:file:\/\/|\/|[A-Za-z]:\\)[^()]*?):(\d+):\d+\)?$/) {
  | Some([_, Some(location), Some(line)]) =>
    let file = location->String.startsWith("file://") ? fileURLToPath(location) : location
    if /[\\/]node_modules[\\/]/->RegExp.test(file) || file->String.startsWith(envioDirectory) {
      None
    } else {
      Some((file, line))
    }
  | _ => None
  }

let userFrames = stack => stack->frames->Array.filter(frame => frame->location->Option.isSome)

let setStack: (JsExn.t, string) => unit = %raw(`(error, stack) => { error.stack = stack }`)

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

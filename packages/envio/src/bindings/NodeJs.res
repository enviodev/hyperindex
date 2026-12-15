type t
@module external process: t = "process"
@send external exit: (t, unit) => unit = "exit"
type exitCode = | @as(0) Success | @as(1) Failure
@send external exitWithCode: (t, exitCode) => unit = "exit"
// Use @val to access the global `process` object for EventEmitter methods like `on`.
// The @module binding above compiles to `import * as Process from "process"` (a namespace import),
// which exposes named exports (exit, cwd) but not EventEmitter prototype methods (on, off, emit).
@val external globalProcess: t = "process"
@send external onUnhandledRejection: (t, @as("unhandledRejection") _, exn => unit) => unit = "on"
@val external setImmediate: (unit => unit) => unit = "setImmediate"

module Util = {
  @unboxed
  type depth = Int(int) | @as(null) Null
  @unboxed
  type compact = Bool(bool) | Int(int)
  @unboxed
  type sorted = Bool(bool) | Fn((string, string) => int)
  @unboxed
  type getters = | @as(true) True | @as(false) False | @as("get") Get | @as("set") Set

  @unbox
  type inspectOptions = {
    showHidden?: bool,
    depth?: depth,
    colors?: bool,
    customInspect?: bool,
    showProxy?: bool,
    maxArrayLength?: int,
    maxStringLength?: int,
    breakLength?: int,
    @as("compact") compact?: compact,
    sorted?: sorted,
    getters?: string,
    numericSeparator?: bool,
  }

  @module("util") external inspect: ('a, inspectOptions) => string = "inspect"

  @module("util") external stripVTControlCharacters: string => string = "stripVTControlCharacters"
}

module Module = {
  type require

  @module("module") external createRequire: string => require = "createRequire"
  @send external resolve: (require, string) => string = "resolve"
}

module Process = {
  type t = {env: dict<string>, execArgv: array<string>}
  @module external process: t = "process"
  @module("process") external cwd: unit => string = "cwd"
  @get external execPath: t => string = "execPath"

  type memoryUsage = {
    rss: float,
    heapTotal: float,
    heapUsed: float,
    @as("external") external_: float,
    arrayBuffers: float,
  }
  @module("process") external memoryUsage: unit => memoryUsage = "memoryUsage"

  // Microseconds since process start.
  type cpuUsage = {user: float, system: float}
  @module("process") external cpuUsage: unit => cpuUsage = "cpuUsage"

  @module("process") external uptime: unit => float = "uptime"
  @module("process") external version: string = "version"
  @module("process")
  external getActiveResourcesInfo: unit => array<string> = "getActiveResourcesInfo"

  @val @scope("process") external onSignal: (string, unit => unit) => unit = "on"
  @val @scope("process") external offSignal: (string, unit => unit) => unit = "removeListener"
  @val @scope("process") external listenerCount: string => int = "listenerCount"
  @val @scope("process") external pid: int = "pid"
  @val @scope("process") external kill: (int, string) => bool = "kill"
  @val @scope("process")
  external onExit: (@as("exit") _, unit => unit) => unit = "on"
  @val @scope("process") external argv: array<string> = "argv"
}

module Buffer = {
  type t
  @val @scope("Buffer") external concat: array<t> => t = "concat"
  @val @scope("Buffer") external alloc: int => t = "alloc"
  @get external length: t => int = "length"
  @send external toBase64: (t, @as("base64") _) => string = "toString"
  @val @scope("Buffer") external fromUint8Array: Uint8Array.t => t = "from"
  // A view over the bytes rather than a copy.
  @val @scope("Buffer")
  external fromArrayBuffer: (ArrayBuffer.t, ~byteOffset: int, ~length: int) => t = "from"
  @val @scope("Buffer") external fromHex: (string, @as("hex") _) => t = "from"
  @send external toHex: (t, @as("hex") _) => string = "toString"
}

module V8 = {
  type heapSpaceStatistics = {
    @as("space_name") spaceName: string,
    @as("space_size") spaceSize: float,
    @as("space_used_size") spaceUsedSize: float,
    @as("space_available_size") spaceAvailableSize: float,
  }
  @module("v8")
  external getHeapSpaceStatistics: unit => array<heapSpaceStatistics> = "getHeapSpaceStatistics"
}

module PerfHooks = {
  type eventLoopUtilization = {idle: float, active: float, utilization: float}
  type performance
  @module("perf_hooks") external performance: performance = "performance"
  @send external eventLoopUtilization: performance => eventLoopUtilization = "eventLoopUtilization"

  // Sampled event-loop delay histogram; values are nanoseconds.
  type intervalHistogram = {
    mean: float,
    min: float,
    max: float,
    stddev: float,
  }
  type monitorOptions = {resolution?: int}
  @module("perf_hooks")
  external monitorEventLoopDelay: (~options: monitorOptions=?) => intervalHistogram =
    "monitorEventLoopDelay"
  @send external enable: intervalHistogram => bool = "enable"
  @send external reset: intervalHistogram => unit = "reset"
  @send external percentile: (intervalHistogram, int) => float = "percentile"

  type performanceEntry = {
    duration: float, // milliseconds
    detail: {"kind": int},
  }
  type observerList
  @send external getEntries: observerList => array<performanceEntry> = "getEntries"
  type performanceObserver
  type observeOptions = {entryTypes: array<string>}
  @new @module("perf_hooks")
  external makePerformanceObserver: (observerList => unit) => performanceObserver =
    "PerformanceObserver"
  @send external observe: (performanceObserver, observeOptions) => unit = "observe"
}

module ChildProcess = {
  type callback = (~error: Null.t<exn>, ~stdout: string, ~stderr: string) => unit

  @module("child_process")
  external exec: (string, callback) => unit = "exec"

  type execFileOptions = {
    cwd?: string,
    timeout?: int,
    maxBuffer?: float,
  }

  // `killed` is set when the timeout stopped the child.
  type execFileError = {killed: bool}

  @module("child_process")
  external execFile: (
    string,
    array<string>,
    execFileOptions,
    (Null.t<execFileError>, string, string) => unit,
  ) => unit = "execFile"
}

module Url = {
  type t
  // Convert a file path to a file:// URL string (for dynamic imports)
  @module("url") external pathToFileURL: string => t = "pathToFileURL"
  @send external toString: t => string = "toString"
}

module Path = {
  type t

  @module("path") @variadic
  external resolve: array<string> => t = "resolve"

  @module("path") external join: (t, string) => t = "join"
  @module("path") external dirname: string => t = "dirname"
  @module("path") external relative: (string, string) => string = "relative"
  @module("path") external isAbsolute: string => bool = "isAbsolute"

  external toString: t => string = "%identity"
}

module Fs = {
  type writeFileOptions = {
    mode?: int,
    // flag?: Flag.t,
    encoding?: string,
  }

  @module("fs") external existsSync: string => bool = "existsSync"
  @module("fs") external readFileSync: (string, @as("utf8") _) => string = "readFileSync"

  module Promises = {
    @module("fs") @scope("promises")
    external writeFile: (
      ~filepath: Path.t,
      ~content: string,
      ~options: writeFileOptions=?,
    ) => promise<unit> = "writeFile"

    type encoding = | @as("utf8") Utf8

    @module("fs") @scope("promises")
    external readFile: (~filepath: Path.t, ~encoding: encoding) => promise<string> = "readFile"
  }
}

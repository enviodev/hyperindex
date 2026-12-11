// Reads the mode-specific options a user passed to `createEffect` into the
// effect's mode, refusing a wrong option with a message that names the option,
// what is wrong and what to write instead. The options come from TypeScript,
// so every field is checked as an unknown value.

let readMode = "readWithSpeculativeInput"
let readGiveUpAfter = "neverSoUnhandledErrorsBlockIndexing"
let deliveryMode = "durableDeliveryAfterCommit"
let deliveryNever = "never"

let backoffExample = "backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } }"
let policyExample = `retry: { ${backoffExample}, giveUpAfter: "${readGiveUpAfter}" }`

let longestDurationMs = 86400000.
// A delivery can wait out a long outage of what it is sent to.
let longestGiveUpAfterMs = 365. *. longestDurationMs

// The units are Temporal's, so a Temporal.Duration works too: its units are
// getters, not own keys, so each unit is read as a property.
let units = [
  ("days", 86400000.),
  ("hours", 3600000.),
  ("minutes", 60000.),
  ("seconds", 1000.),
  ("milliseconds", 1.),
]
let unitNames = "days, hours, minutes, seconds, milliseconds"
// Temporal units that a Temporal.Duration always has, and that are refused
// unless they are 0.
let unsupportedUnits = ["years", "months", "weeks", "microseconds", "nanoseconds"]

let isObject: unknown => bool = %raw(`(value) => typeof value === "object" && value !== null && !Array.isArray(value)`)
let isNumber: unknown => bool = %raw(`(value) => typeof value === "number" && !Number.isNaN(value)`)
let isBoolean: unknown => bool = %raw(`(value) => typeof value === "boolean"`)
let isWholeNumber: unknown => bool = %raw(`(value) => Number.isSafeInteger(value)`)
let toText: unknown => string = %raw(`(value) => {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}`)

let fail = (~name, message) => JsError.throwWithMessage(`Effect "${name}": ${message}`)

let field = (raw: dict<unknown>, key) =>
  switch raw->Dict.get(key) {
  | Some(value) if value !== %raw(`undefined`) => Some(value)
  | _ => None
  }

let durationMsFloatOrThrow = (
  ~name,
  ~path,
  ~longestMs=longestDurationMs,
  ~longest="1 day",
  value: unknown,
) => {
  let failNoUnit = received =>
    fail(
      ~name,
      `"${path}" must state at least one unit, for example { seconds: 10 } or { minutes: 1, seconds: 30 }. Units: ${unitNames}. Received: ${received}`,
    )
  if !(value->isObject) {
    failNoUnit(value->toText)
  }
  let raw = value->(Utils.magic: unknown => dict<unknown>)
  raw
  ->Dict.keysToArray
  ->Array.forEach(key =>
    if !(units->Array.some(((unit, _)) => unit === key)) {
      fail(~name, `"${path}" has the unknown unit "${key}". Units: ${unitNames}.`)
    }
  )
  unsupportedUnits->Array.forEach(unit =>
    switch raw->field(unit) {
    | Some(amount) if amount !== 0.->(Utils.magic: float => unknown) =>
      fail(~name, `"${path}" has the unknown unit "${unit}". Units: ${unitNames}.`)
    | _ => ()
    }
  )
  let ms = units->Array.reduce(None, (total, (unit, unitMs)) =>
    switch raw->field(unit) {
    | None => total
    | Some(amount) =>
      if !(amount->isWholeNumber) || amount->(Utils.magic: unknown => float) < 0. {
        fail(
          ~name,
          `"${path}.${unit}" must be a whole number of at least 0. For part of a unit, use a smaller unit, for example { milliseconds: 1500 }. Received: ${amount->toText}`,
        )
      }
      Some(total->Option.getOr(0.) +. amount->(Utils.magic: unknown => float) *. unitMs)
    }
  )
  switch ms {
  | None => failNoUnit(value->toText)
  | Some(ms) if ms <= 0. => fail(~name, `"${path}" adds up to 0 ms. It must be longer than that.`)
  | Some(ms) if ms > longestMs =>
    fail(
      ~name,
      `"${path}" adds up to ${ms->Float.toString} ms. The longest supported is ${longest}.`,
    )
  | Some(ms) => ms
  }
}

let durationMsOrThrow = (~name, ~path, value) =>
  durationMsFloatOrThrow(~name, ~path, value)->Float.toInt

let crossChainHint = "false gives each chain its own cache and rate limit and makes context.chain.id available."

let missingHint = option =>
  switch option {
  | "timeout" => "It limits one attempt of the effect's function. Example: timeout: { seconds: 10 }"
  | "retry" => `It sets how a failed attempt is retried. Example: ${policyExample}`
  | "crossChain" => `${crossChainHint} Example: crossChain: false`
  | "output" => "It is the schema of the value the effect returns to the handler. Example: output: S.string"
  | _ => ""
  }

let failMissing = (~name, ~mode, option) =>
  fail(~name, `the option "${option}" is required with mode "${mode}". ${missingHint(option)}`)

let requireOrThrow = (raw, ~name, ~mode, option) =>
  switch raw->field(option) {
  | Some(value) => value
  | None => failMissing(~name, ~mode, option)
  }

// The policy of `retry`, and what was given for `giveUpAfter`.
let retryOrThrow = (raw, ~name, ~mode) => {
  let retry = raw->requireOrThrow(~name, ~mode, "retry")
  if !(retry->isObject) {
    fail(~name, `"retry" cannot be turned off. State the policy, for example: ${policyExample}`)
  }
  let retry = retry->(Utils.magic: unknown => dict<unknown>)
  let backoff = switch retry->field("backoff") {
  | Some(backoff) if backoff->isObject => backoff->(Utils.magic: unknown => dict<unknown>)
  | _ =>
    fail(
      ~name,
      `"retry.backoff" is required with mode "${mode}". It sets the wait between attempts. Example: ${backoffExample}`,
    )
  }
  let durationOf = key =>
    switch backoff->field(key) {
    | Some(value) => durationMsOrThrow(~name, ~path=`retry.backoff.${key}`, value)
    | None =>
      fail(
        ~name,
        `"retry.backoff.${key}" is required with mode "${mode}". Example: ${backoffExample}`,
      )
    }
  let initialMs = durationOf("initial")
  let factor = switch backoff->field("factor") {
  | Some(factor) if factor->isNumber && factor->(Utils.magic: unknown => float) >= 1. =>
    factor->(Utils.magic: unknown => float)
  | factor =>
    fail(
      ~name,
      `"retry.backoff.factor" must be a number of at least 1. Use 1 for a fixed wait, 2 to double it after every failure. Received: ${factor->Option.mapOr(
          "nothing",
          toText,
        )}`,
    )
  }
  let maxMs = durationOf("max")
  if maxMs < initialMs {
    fail(
      ~name,
      `"retry.backoff.max" (${maxMs->Int.toString} ms) must not be shorter than "retry.backoff.initial" (${initialMs->Int.toString} ms).`,
    )
  }
  ({Internal.initialMs, factor, maxMs}, retry->field("giveUpAfter"))
}

let deprecatedOptionsWithMode = ["timeout", "retry"]

let failNotAllowed = (~name, option, reason) =>
  fail(
    ~name,
    `the option "${option}" is not allowed with mode "${deliveryMode}". ${reason} Remove "${option}".`,
  )

let parseDeliveryOrThrow = (~name, raw: dict<unknown>): Internal.effectMode => {
  let mode = deliveryMode
  if raw->Dict.has("output") {
    failNotAllowed(~name, "output", "A delivery returns nothing to the handler.")
  }
  if raw->Dict.has("cache") {
    failNotAllowed(~name, "cache", "A delivery is never cached: every call is sent.")
  }
  if raw->field("crossChain") !== Some(false->(Utils.magic: bool => unknown)) {
    fail(
      ~name,
      `"crossChain" must be false with mode "${mode}". Each chain saves and sends its own deliveries.`,
    )
  }
  if raw->field("ordering") !== Some("unordered"->(Utils.magic: string => unknown)) {
    fail(
      ~name,
      `the option "ordering" is required with mode "${mode}". Deliveries are sent in parallel and can arrive in any order. Write ordering: "unordered"`,
    )
  }
  let timeout = raw->requireOrThrow(~name, ~mode, "timeout")
  let (backoff, giveUpAfter) = raw->retryOrThrow(~name, ~mode)
  let failGiveUpAfter = () =>
    fail(
      ~name,
      `"retry.giveUpAfter" must be "${deliveryNever}" or a duration with mode "${mode}". "${deliveryNever}" retries a delivery until it succeeds. A duration, for example { hours: 1 }, drops the delivery once that long has passed since its first attempt.`,
    )
  let giveUpAfterMs = switch giveUpAfter {
  | Some(never) if never === deliveryNever->(Utils.magic: string => unknown) => None
  | Some(duration) if duration->isObject =>
    Some(
      durationMsFloatOrThrow(
        ~name,
        ~path="retry.giveUpAfter",
        ~longestMs=longestGiveUpAfterMs,
        ~longest="365 days",
        duration,
      ),
    )
  | _ => failGiveUpAfter()
  }
  DurableDeliveryAfterCommit({
    timeoutMs: durationMsOrThrow(~name, ~path="timeout", timeout),
    backoff,
    giveUpAfterMs,
  })
}

let parseOrThrow = (~name, raw: dict<unknown>): Internal.effectMode =>
  switch raw->field("mode") {
  | None =>
    deprecatedOptionsWithMode->Array.forEach(option =>
      if raw->field(option)->Option.isSome {
        fail(
          ~name,
          `the option "${option}" needs a mode. Add mode: "${readMode}" and state "crossChain", "timeout" and "retry". A throw is then retried without end, so return a failure that will not pass through "output".`,
        )
      }
    )
    DeprecatedReadWithSpeculativeInput
  | Some(mode) if mode === readMode->(Utils.magic: string => unknown) =>
    let mode = readMode

    // `output: undefined` is a schema: the effect returns nothing.
    if !(raw->Dict.has("output")) {
      failMissing(~name, ~mode, "output")
    }
    switch raw->requireOrThrow(~name, ~mode, "crossChain") {
    | crossChain if crossChain->isBoolean => ()
    | crossChain =>
      fail(
        ~name,
        `"crossChain" must be true or false. ${crossChainHint} Received: ${crossChain->toText}`,
      )
    }
    let timeout = raw->requireOrThrow(~name, ~mode, "timeout")
    let (backoff, giveUpAfter) = raw->retryOrThrow(~name, ~mode)
    if giveUpAfter !== Some(readGiveUpAfter->(Utils.magic: string => unknown)) {
      fail(
        ~name,
        `"retry.giveUpAfter" must be "${readGiveUpAfter}" with mode "${mode}". A read is retried until its function returns, and indexing waits for it. To give up on an input, catch the error in the effect's function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.`,
      )
    }
    ReadWithSpeculativeInput({
      timeoutMs: durationMsOrThrow(~name, ~path="timeout", timeout),
      backoff,
    })
  | Some(mode) if mode === deliveryMode->(Utils.magic: string => unknown) =>
    parseDeliveryOrThrow(~name, raw)
  | Some(mode) =>
    fail(
      ~name,
      `unknown mode ${mode->toText}. Use mode: "${readMode}" for a call whose result the handler needs, or mode: "${deliveryMode}" for a message sent after the data is saved.`,
    )
  }

// "30 seconds", "1 minute 30 seconds", "50 milliseconds": how a duration reads
// in a message.
let formatDuration = (ms: float) => {
  let remaining = ref(ms)
  let parts = []
  units->Array.forEach(((unit, unitMs)) => {
    let count = Math.floor(remaining.contents /. unitMs)
    if count > 0. {
      remaining := remaining.contents -. count *. unitMs
      let singular = unit->String.slice(~start=0, ~end=unit->String.length - 1)
      parts
      ->Array.push(`${count->Float.toString} ${count === 1. ? singular : unit}`)
      ->ignore
    }
  })
  parts->Array.join(" ")
}

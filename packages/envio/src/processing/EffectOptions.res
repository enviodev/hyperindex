// Reads the mode-specific options a user passed to `createEffect` into the
// effect's mode, validating a delivery's options before refusing the mode, refusing a wrong option with a message that names the option,
// what is wrong and what to write instead. The options come from TypeScript,
// so every field is checked as an unknown value.

let readMode = "readWithSpeculativeInput"
let deliveryMode = "durableDeliveryAfterCommit"
let readGiveUpAfter = "neverSoUnhandledErrorsBlockIndexing"

let policyExample = (~giveUpAfter) =>
  `retry: { backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }, giveUpAfter: ${giveUpAfter} }`

// setTimeout fires at once for a longer wait.
let maxDurationMs = 2147483647.

let units = [
  ("days", 86400000.),
  ("hours", 3600000.),
  ("minutes", 60000.),
  ("seconds", 1000.),
  ("milliseconds", 1.),
]
let unitNames = "days, hours, minutes, seconds, milliseconds"

let isObject: unknown => bool = %raw(`(value) => typeof value === "object" && value !== null && !Array.isArray(value)`)
let isNumber: unknown => bool = %raw(`(value) => typeof value === "number" && !Number.isNaN(value)`)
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

let durationMsOrThrow = (~name, ~path, value: unknown) => {
  if !(value->isObject) {
    fail(
      ~name,
      `"${path}" must state at least one unit, for example { seconds: 30 } or { minutes: 1, seconds: 30 }. Units: ${unitNames}. Received: ${value->toText}`,
    )
  }
  let raw = value->(Utils.magic: unknown => dict<unknown>)
  let keys = raw->Dict.keysToArray
  if keys->Utils.Array.isEmpty {
    fail(
      ~name,
      `"${path}" must state at least one unit, for example { seconds: 30 } or { minutes: 1, seconds: 30 }. Units: ${unitNames}. Received: {}`,
    )
  }
  keys->Array.forEach(key =>
    if !(units->Array.some(((unit, _)) => unit === key)) {
      fail(~name, `"${path}" has the unknown unit "${key}". Units: ${unitNames}.`)
    }
  )
  let ms = units->Array.reduce(0., (total, (unit, unitMs)) =>
    switch raw->field(unit) {
    | None => total
    | Some(amount) =>
      if !(amount->isNumber) || amount->(Utils.magic: unknown => float) < 0. {
        fail(~name, `"${path}.${unit}" must be a number of at least 0. Received: ${amount->toText}`)
      }
      total +. amount->(Utils.magic: unknown => float) *. unitMs
    }
  )
  let ms = ms->Math.round
  if ms <= 0. {
    fail(~name, `"${path}" adds up to 0 ms. It must be longer than that.`)
  }
  if ms > maxDurationMs {
    fail(
      ~name,
      `"${path}" adds up to ${ms->Float.toString} ms. The longest supported is 2147483647 ms, about 24 days.`,
    )
  }
  ms->Float.toInt
}

let missingHint = (~option, ~mode) =>
  switch option {
  | "timeout" => "It limits one attempt of the effect's function. Example: timeout: { seconds: 30 }"
  | "retry" =>
    `It sets how a failed attempt is retried. Example: ${policyExample(
        ~giveUpAfter=mode === readMode ? `"${readGiveUpAfter}"` : `"never"`,
      )}`
  | "crossChain" => "false gives each chain its own cache and rate limit and makes context.chain.id available. Example: crossChain: false"
  | "output" => "It is the schema of the value the effect returns to the handler. Example: output: S.string"
  | _ => ""
  }

let requireOrThrow = (raw, ~name, ~mode, option) =>
  switch raw->field(option) {
  | Some(value) => value
  | None =>
    fail(
      ~name,
      `the option "${option}" is required with mode "${mode}". ${missingHint(~option, ~mode)}`,
    )
  }

let refuseOrThrow = (raw, ~name, ~mode, ~because, option) =>
  if raw->field(option)->Option.isSome {
    fail(
      ~name,
      `the option "${option}" is not accepted with mode "${mode}", because ${because}. Remove "${option}".`,
    )
  }

// The policy of `retry`, and what was given for `giveUpAfter`.
let retryOrThrow = (raw, ~name, ~mode) => {
  let retry = raw->requireOrThrow(~name, ~mode, "retry")
  if !(retry->isObject) {
    fail(
      ~name,
      `"retry" cannot be turned off. State the policy, for example: ${policyExample(
          ~giveUpAfter=mode === readMode ? `"${readGiveUpAfter}"` : `"never"`,
        )}`,
    )
  }
  let retry = retry->(Utils.magic: unknown => dict<unknown>)
  let backoff = switch retry->field("backoff") {
  | Some(backoff) if backoff->isObject => backoff->(Utils.magic: unknown => dict<unknown>)
  | _ =>
    fail(
      ~name,
      `"retry.backoff" is required with mode "${mode}". It sets the wait between attempts. Example: backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }`,
    )
  }
  let durationOf = key =>
    switch backoff->field(key) {
    | Some(value) => durationMsOrThrow(~name, ~path=`retry.backoff.${key}`, value)
    | None =>
      fail(
        ~name,
        `"retry.backoff.${key}" is required with mode "${mode}". Example: backoff: { initial: { seconds: 1 }, factor: 2, max: { minutes: 1 } }`,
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

let deprecatedOptionsWithMode = ["timeout", "retry", "ordering"]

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
    raw->refuseOrThrow(
      ~name,
      ~mode,
      ~because="a read returns its value to the handler that waits for it",
      "ordering",
    )
    let _ = raw->requireOrThrow(~name, ~mode, "output")
    let _ = raw->requireOrThrow(~name, ~mode, "crossChain")
    let timeout = raw->requireOrThrow(~name, ~mode, "timeout")
    let _ = raw->requireOrThrow(~name, ~mode, "retry")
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
    let mode = deliveryMode
    let because = "a delivery returns nothing to the handler"
    raw->refuseOrThrow(~name, ~mode, ~because, "output")
    raw->refuseOrThrow(~name, ~mode, ~because, "cache")
    switch raw->field("ordering") {
    | None => ()
    | Some(ordering) if ordering === "unordered"->(Utils.magic: string => unknown) => ()
    | Some(ordering) =>
      fail(
        ~name,
        `"ordering" must be "unordered" with mode "${mode}". Received: ${ordering->toText}`,
      )
    }
    let _ = raw->requireOrThrow(~name, ~mode, "crossChain")
    let timeout = raw->requireOrThrow(~name, ~mode, "timeout")
    let _ = raw->requireOrThrow(~name, ~mode, "retry")
    let (_, giveUpAfter) = raw->retryOrThrow(~name, ~mode)
    switch giveUpAfter {
    | Some(never) if never === "never"->(Utils.magic: string => unknown) => ()
    | Some(duration) if duration->isObject =>
      let _ = durationMsOrThrow(~name, ~path="retry.giveUpAfter", duration)
    | giveUpAfter =>
      fail(
        ~name,
        `"retry.giveUpAfter" must be "never" or a duration with mode "${mode}", for example { hours: 1 }. Received: ${giveUpAfter->Option.mapOr(
            "nothing",
            toText,
          )}`,
      )
    }
    let _ = durationMsOrThrow(~name, ~path="timeout", timeout)
    fail(
      ~name,
      `mode "${mode}" is not supported yet in this version of envio. The options are valid; the mode works after an upgrade to a version that supports it.`,
    )
  | Some(mode) =>
    fail(
      ~name,
      `unknown mode ${mode->toText}. Use mode: "${readMode}" for an effect that returns data to the handler, or mode: "${deliveryMode}" for an effect that sends a message after the data is saved.`,
    )
  }

// "30 seconds", "1 minute 30 seconds", "50 milliseconds": how a timeout reads
// in a message.
let formatDuration = (ms: int) => {
  let remaining = ref(ms->Int.toFloat)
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

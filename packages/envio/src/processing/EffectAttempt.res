// One attempt at a call of an effect, and what is told of one that failed.

let makeTimeoutError: string => exn = %raw(`(message) => {
  const error = new Error(message);
  // Thrown by Envio, not by the effect's function: no frames to show.
  error.stack = "Error: " + message;
  return error;
}`)

let timeoutError = (~effect: Internal.effect, ~timeoutMs) =>
  makeTimeoutError(
    `Effect "${effect.name}" did not finish within its timeout of ${EffectOptions.formatDuration(
        timeoutMs,
      )}.`,
  )

// One run of an effect's function, ended by its timeout when it has one.
// JavaScript can't stop a timed-out run, so its later outcome is ignored.
let runWithTimeout = (
  ~effect: Internal.effect,
  ~timeoutMs: option<int>,
  ~stats: EffectState.effectStats,
  ~clock: Clock.t,
  run: unit => promise<'output>,
): promise<result<'output, exn>> =>
  Promise.make((resolve, _) => {
    let timerRef = stats->EffectState.startCall
    let timer = ref(None)
    let isSettled = ref(false)
    let settle = outcome =>
      if !isSettled.contents {
        isSettled := true
        timer.contents->Option.forEach(clock.clearTimeout)
        resolve(outcome)
      }
    timeoutMs->Option.forEach(timeoutMs =>
      timer :=
        Some(
          clock.setTimeout(
            ~label="effect timeout",
            () =>
              if !isSettled.contents {
                stats->EffectState.recordTimeout
                settle(Error(timeoutError(~effect, ~timeoutMs)))
              },
            timeoutMs,
          ),
        )
    )
    let running = try run() catch {
    | exn => Promise.reject(exn)
    }
    running
    // A timed-out attempt is still running, so it stays active until it settles.
    ->Promise.finally(() => stats->EffectState.endCall(~startTimerRef=timerRef))
    ->Promise.thenResolve(output => settle(Ok(output)))
    ->Utils.Promise.catchResolve(exn => settle(Error(exn->Utils.prettifyExn)))
    ->ignore
  })

// The wait after the n-th failed attempt: min(initial * factor^(n-1), max).
let backoffMs = (backoff: Internal.effectBackoff, ~failures) =>
  Math.min(
    backoff.initialMs->Int.toFloat *. Math.pow(backoff.factor, ~exp=(failures - 1)->Int.toFloat),
    backoff.maxMs->Int.toFloat,
  )->Float.toInt

let cutText = (text, ~limit) =>
  if text->String.length > limit {
    `${text->String.slice(~start=0, ~end=limit)}… (${(text->String.length - limit)
        ->Int.toString} more characters)`
  } else {
    text
  }

let failureWarning = `failed and is being retried. Indexing waits until its function returns. If this failure will not pass for the input, catch it in the effect's function and return it through "output": null with S.nullable(...), or a tagged union such as { status: "failed", reason }. Set context.cache = false first, unless the failure should be stored.`

let warnFailure = (
  ~effect: Internal.effect,
  ~input,
  ~cacheKey,
  ~exn,
  ~effectRun,
  ~attempt,
  ~failingForMs,
  ~retryInMillis,
  ~failedAttemptsNotLogged,
) => {
  let input = try input->S.reverseConvertToJsonStringOrThrow(effect.input) catch {
  | _ => cacheKey
  }
  effectRun
  ->RunScope.effectLogger
  ->Logger.warn(
    `Effect "${effect.name}" ${failureWarning}`,
    ~params={
      "input": input->cutText(~limit=1000),
      "err": exn,
      "attempt": attempt,
      "failingForSeconds": (failingForMs /. 1000.)->Math.floor,
      "retryInMillis": retryInMillis,
      "failedAttemptsNotLogged": failedAttemptsNotLogged,
    },
  )
}

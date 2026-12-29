// What is told of an attempt at a call of an effect that failed.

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

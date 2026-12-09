// Ends a handler's preload run early. One instance is thrown for every abort, as
// React does with its SuspenseException, and it is not exported: user code is
// not meant to test for it. Not frozen: test runners and stack-trace tools
// assign properties to the errors they handle.
%%raw(`
class EnvioPreloadAbort extends Error {
  constructor() {
    super("Not a real error. Envio aborted this handler's preload run, and the handler still runs normally afterwards. Do not rely on catching this: \`context\` no longer works in the aborted run.");
    this.name = "EnvioPreloadAbort";
    // Every frame would be inside Envio.
    this.stack = this.name + ": " + this.message;
  }
}
`)

let error: exn = %raw(`new EnvioPreloadAbort()`)

// What a call a preload run made rejects with when its one attempt fails. The
// call is shared with any handler's run that joined it, which calls again on
// seeing it; a preload run gets the effect's own error, or the abort for a
// read. It never reaches user code.
%%raw(`
class EnvioFailedPreloadCall {
  constructor(effectError) {
    this.effectError = effectError;
  }
}
`)

let failedCall: exn => exn = %raw(`(effectError) => new EnvioFailedPreloadCall(effectError)`)

%%private(
  let effectErrorOfFailedCallUnwrapped: unknown => option<exn> = %raw(`(value) =>
    value instanceof EnvioFailedPreloadCall ? value.effectError : undefined`)
)

let effectErrorOfFailedCall = (exn: exn) =>
  exn->Utils.prettifyExn->(Utils.magic: exn => unknown)->effectErrorOfFailedCallUnwrapped

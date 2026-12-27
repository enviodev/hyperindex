// Ends an early run of a handler that asked for what isn't at hand, or whose effect failed:
// its event starts again. One instance is thrown
// for every abort and recognised by identity, as React does with its SuspenseException, so
// it is not exported: user code is not meant to test for it. Not frozen: test runners and
// stack-trace tools assign properties to the errors they handle.
%%raw(`
class EnvioPreloadAbort extends Error {
  constructor() {
    super("Not a real error. Envio aborted a run of this handler it had started early, and the handler still runs normally afterwards. Do not rely on catching this: \`context\` no longer works in the aborted run.");
    this.name = "EnvioPreloadAbort";
    // Every frame would be inside Envio.
    this.stack = this.name + ": " + this.message;
  }
}
`)

let error: exn = %raw(`new EnvioPreloadAbort()`)

let rejected: promise<'a> = Promise.reject(error)
rejected->Promise.catch(_ => Promise.resolve())->ignore

let is = (exn: exn) =>
  exn->Utils.prettifyExn->(Utils.magic: exn => unknown) === error->(Utils.magic: exn => unknown)

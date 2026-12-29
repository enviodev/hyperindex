// The error that ends a run of a handler that asked for something that isn't at hand, or whose
// effect failed early. Its event runs again. One instance is thrown for every abort and recognised
// by identity, as React does with its SuspenseException. It is not exported, because user code is
// not meant to test for it, and not frozen, because test runners and stack-trace tools assign
// properties to the errors they handle.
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

let is = (exn: exn) =>
  exn->Utils.prettifyExn->(Utils.magic: exn => unknown) === error->(Utils.magic: exn => unknown)

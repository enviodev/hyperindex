// Ends the run once the runtime decided to: everything is processed and
// written.
let run = (state: HostState.t) =>
  if !(state->HostState.isStopped) {
    (state->HostState.onExit)()
  }

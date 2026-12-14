// The runtime asks for this once every chain is processed to its end block and
// its writes are flushed, with no reorg since.
let run = (state: HostState.t) =>
  if !(state->HostState.isStopped) {
    // A simulate run fails here when a provided item never reached a handler:
    // dead test code. The tracker is None (a no-op) off the simulate path.
    switch state
    ->HostState.simulateDeadInputTracker
    ->Option.flatMap(SimulateDeadInputTracker.failureMessage) {
    | None =>
      switch state->HostState.onExit {
      | Some(onExit) => onExit()
      | None =>
        state->HostState.logger->Logger.info("Exiting with success")
        if Worker.isEnabled() {
          Worker.exitAfterReporting(~report=state->HostState.workerReport)
        } else {
          NodeJs.process->NodeJs.exitWithCode(Success)
        }
      }
    | Some(message) =>
      state->HostState.errorExit(
        Utils.Error.make(message)->ErrorHandling.make(~logger=state->HostState.logger),
      )
    }
  }

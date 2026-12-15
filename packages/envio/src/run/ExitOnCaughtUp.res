// Exits once the runtime decided to: everything is processed and written.
let run = (state: HostState.t) => {
  if !(state->HostState.isStopped) {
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
  }
}

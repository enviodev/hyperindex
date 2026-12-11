// Flush, then exit unless a reorg landed during the flush (which parks a
// rollback to recover instead).
let run = async (state: HostState.t) => {
  await state->Writing.flush
  if !(state->HostState.isStopped) && !(state->HostState.runtime->Runtime.isResolvingReorg) {
    switch state->HostState.onExit {
    | Some(onExit) => onExit()
    | None =>
      state->HostState.logger->Logger.info("Exiting with success")
      if Worker.isEnabled() {
        Worker.exitAfterReporting(~metrics=state->HostState.toMetrics)
      } else {
        NodeJs.process->NodeJs.exitWithCode(Success)
      }
    }
  }
}

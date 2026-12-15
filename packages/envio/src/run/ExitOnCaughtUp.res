// Exits once the runtime decided to: everything is processed and written.
// Deliveries are still being sent then, and every one is sent or given up
// first: a pending one would otherwise wait for a run that may never come.
let run = async (state: HostState.t) => {
  if !(state->HostState.isStopped || state->HostState.deliveries->DeliveryLoop.isDrained) {
    state
    ->HostState.logger
    ->Logger.info(
      "Indexing reached the end block. Waiting for deliveries to be sent or given up before exiting.",
    )
  }
  await state->DeliveryLoop.whenDrained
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

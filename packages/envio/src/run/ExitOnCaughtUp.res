// Every delivery is sent or given up first: a pending one would otherwise wait
// for a run that may never come.
let awaitDeliveries = async (state: HostState.t) => {
  let pending = await state->DeliveryLoop.pendingCount
  if pending > 0 && !(state->HostState.isStopped) {
    state
    ->HostState.logger
    ->Logger.info(
      `Indexing reached the end block. Waiting for ${pending->Int.toString} ${pending === 1
          ? "delivery"
          : "deliveries"} to be sent or given up before exiting.`,
    )
    await state->DeliveryLoop.whenDrained
  }
}

// Exits once the runtime decided to: everything is processed and written.
// Deliveries are still being sent then.
let run = async (state: HostState.t) => {
  if (state->HostState.deliveries).state !== Idle {
    await state->awaitDeliveries
  }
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
}

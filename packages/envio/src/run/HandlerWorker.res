// Where a handler thread starts: a Node worker that runs the handlers of the
// chains it is given (`HandlerThreads.res`).

// What the main thread starts it with.
type workerData = {
  runId: int,
  autoLoadFiles: array<string>,
  // Undefined for the first thread: no other holds what the files may wait for.
  loadTimeoutMs?: int,
}

// Told by the main thread.
@tag("kind") type toWorker = RunIsOver({})

// Told to the main thread.
@tag("kind")
type message =
  // Its handlers are loaded and it is handed over to the run.
  | Ready({loadedInMs: float})
  // It can't run handlers. It stops after.
  | FailedToLoad({reason: string})
  // It has logged why it can't go on. It stops after.
  | Failed({})
  // Other threads run its chains from now on. It stops after.
  | Ended({})

@module("node:worker_threads") external workerData: Nullable.t<workerData> = "workerData"

type port
@module("node:worker_threads") external parentPort: port = "parentPort"
@send external postMessage: (port, message) => unit = "postMessage"
// Also holds the thread open: nothing else does while its handlers wait for a
// batch.
@send external onMessage: (port, @as("message") _, toWorker => unit) => unit = "on"

// What a handler file starts without awaiting it, such as a server on a port the
// first thread already listens on, fails a moment after the file has loaded. The
// first thread doesn't wait for it, which every start would.
let failsSoonAfterLoadingMs = 500

// A worker's `process` takes listeners for a signal and never calls them. What a
// package sets up is not the user's to change, so only their own code hears.
let refuseSignalListeners: unit => unit = %raw(`() => {
  for (const method of ["on", "once", "addListener", "prependListener", "prependOnceListener"]) {
    const listen = process[method];
    process[method] = function (event, listener) {
      if (/^SIG[A-Z]/.test(event)) {
        const caller = new Error().stack.split("\n")[2] ?? "";
        if (!/[\\/]node_modules[\\/]/.test(caller)) {
          throw new Error(
            "\`process." + method + "(\"" + event + "\")\` is never called in a handler file: Envio handles signals itself, and stops the indexer. Remove the listener. To close what the file opened, listen for \"exit\" instead, which is called on every orderly end."
          );
        }
      }
      return listen.call(this, event, listener);
    };
  }
}`)

let run = async ({runId, autoLoadFiles, ?loadTimeoutMs}) => {
  let isFirst = loadTimeoutMs === None
  let shared = Core.getAddon()->Indexer.openSharedRun(runId)
  let logger = shared->Indexer.sharedLogger->Logger.flushedOnExit
  let isReady = ref(false)
  let finish = () => {
    logger->Logger.flush
    NodeJs.process->NodeJs.exitWithCode(Success)
  }
  // Ends this thread, which ends the run.
  let fail = () => {
    parentPort->postMessage(Failed({}))
    NodeJs.process->NodeJs.exitWithCode(Failure)
  }
  // Exits, as what a handler file started can hold the thread open.
  let failToLoad = reason => {
    parentPort->postMessage(FailedToLoad({reason: reason}))
    logger->Logger.flush
    NodeJs.process->NodeJs.exitWithCode(Failure)
  }
  NodeJs.globalProcess->NodeJs.onUnhandledRejection(reason =>
    if isReady.contents {
      logger->Logger.errorWithExn("Unhandled promise rejection", reason)
      fail()
    } else {
      failToLoad(reason->HandlerLoader.failureMessage)
    }
  )
  // A file can wait forever for what the first thread's copy of it holds, such
  // as a lock, and the run may wait for this thread.
  let loadTimeout =
    loadTimeoutMs->Option.map(loadTimeoutMs =>
      setTimeout(
        () =>
          failToLoad(
            `they were still loading after ${(loadTimeoutMs / 1000)
                ->Int.toString} seconds. Look for an \`await\` outside of the handlers that waits for something only one thread can have, such as a lock or a port.`,
          ),
        loadTimeoutMs,
      )
    )
  switch {
    HandlerLoading.prepare(~logger, shared->Indexer.sharedConfig)
    refuseSignalListeners()
    let indexer = shared->Indexer.sharedIndexer
    let startedAt = Clock.real->Clock.readTimeRef
    let loaded = await HandlerLoading.load(
      // The first thread has already reported what there is to say about them.
      ~logger=isFirst ? logger : logger->Logger.errorsOnly,
      ~indexer,
      ~autoLoadFiles,
    )
    let loadedInMs = Clock.real->Clock.secondsSince(startedAt) *. 1000.
    loadTimeout->Option.forEach(clearTimeout)
    if !isFirst {
      await Utils.delay(failsSoonAfterLoadingMs)
    }
    loaded->HandlerLoading.start(
      ~logger,
      ~indexer,
      ~onError=errHandler => {
        errHandler->ErrorHandling.log
        fail()
      },
      ~onExit=() => {
        parentPort->postMessage(Ended({}))
        finish()
      },
    )
    loadedInMs
  } {
  | loadedInMs =>
    isReady := true
    parentPort->onMessage((RunIsOver(_)) => finish())
    parentPort->postMessage(Ready({loadedInMs: loadedInMs}))
  | exception exn => failToLoad(exn->HandlerLoader.failureMessage)
  }
}

switch workerData->Nullable.toOption {
| Some(workerData) => run(workerData)->Promise.ignore
// Imported by something other than `HandlerThreads`.
| None => ()
}

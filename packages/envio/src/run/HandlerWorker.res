// Where a handler thread other than the main one starts: a Node worker that
// runs the handlers of the chains it is given (`HandlerThreads.res`).

// What the main thread starts it with.
type workerData = {runId: int, autoLoadFiles: array<string>}

// Told to the main thread.
@tag("kind")
type message =
  // Its handlers are loaded and it is handed over to the run.
  | Ready({})
  // It can't run handlers. It stops after.
  | FailedToLoad({reason: string})
  // Other threads run its chains from now on. It stops after.
  | Ended({})

@module("node:worker_threads") external workerData: Nullable.t<workerData> = "workerData"

type port
@module("node:worker_threads") external parentPort: port = "parentPort"
@send external postMessage: (port, message) => unit = "postMessage"
// Holds the thread open: nothing else does while its handlers wait for a batch.
@send external holdOpen: port => unit = "ref"

let run = async ({runId, autoLoadFiles}) => {
  let shared = Core.getAddon()->Indexer.openSharedRun(runId)
  let logger = shared->Indexer.sharedLogger->Logger.flushedOnExit
  let isReady = ref(false)
  // Ends this thread, which ends the run.
  let fail = () => NodeJs.process->NodeJs.exitWithCode(Failure)
  // Exits, as what a handler file started can hold the thread open.
  let failToLoad = exn => {
    parentPort->postMessage(FailedToLoad({reason: exn->HandlerLoader.failureMessage}))
    logger->Logger.flush
    NodeJs.process->NodeJs.exitWithCode(Failure)
  }
  NodeJs.globalProcess->NodeJs.onUnhandledRejection(reason =>
    if isReady.contents {
      logger->Logger.errorWithExn("Unhandled promise rejection", reason)
      fail()
    } else {
      failToLoad(reason)
    }
  )
  switch {
    HandlerLoading.prepare(~logger, shared->Indexer.sharedConfig)
    let indexer = shared->Indexer.sharedIndexer
    let loaded = await HandlerLoading.load(
      // The main thread has already reported what there is to say about them.
      ~logger=logger->Logger.errorsOnly,
      ~indexer,
      ~autoLoadFiles,
    )
    loaded->HandlerLoading.start(
      ~logger,
      ~indexer,
      ~isMainThread=false,
      ~onError=errHandler => {
        errHandler->ErrorHandling.log
        fail()
      },
      ~onExit=() => {
        parentPort->postMessage(Ended({}))
        logger->Logger.flush
        NodeJs.process->NodeJs.exitWithCode(Success)
      },
    )
  } {
  | () =>
    isReady := true
    parentPort->holdOpen
    parentPort->postMessage(Ready({}))
  | exception exn => failToLoad(exn)
  }
}

switch workerData->Nullable.toOption {
| Some(workerData) => run(workerData)->Promise.ignore
// Imported by something other than `HandlerThreads`.
| None => ()
}

// The Node workers that run handlers beside the main thread. The run decides
// when to start and end one, and which chains it runs
// (`cli/src/engine/handler_threads.rs`).

type worker
type resourceLimits = {maxYoungGenerationSizeMb: float}
type workerOptions = {
  workerData: HandlerWorker.workerData,
  name: string,
  resourceLimits: resourceLimits,
}
@new @module("node:worker_threads")
external makeWorker: (NodeJs.Url.t, workerOptions) => worker = "Worker"
@send external onMessage: (worker, @as("message") _, HandlerWorker.message => unit) => unit = "on"
@send external onError: (worker, @as("error") _, exn => unit) => unit = "on"
@send external onExit: (worker, @as("exit") _, int => unit) => unit = "on"

@new external makeUrl: (string, string) => NodeJs.Url.t = "URL"
@val external importMetaUrl: string = "import.meta.url"
// The container's limit, or 0 without one.
@val @scope("process") external constrainedMemory: unit => float = "constrainedMemory"
// Limits the heap of every worker started from then on. Unlike a worker's
// `resourceLimits`, it also does with a limit in NODE_OPTIONS, which would
// otherwise give each thread as much as was meant for the process. The main
// thread keeps the limit it started with.
@module("node:v8") external setV8Flags: string => unit = "setFlagsFromString"
@module("node:os") external totalMemory: unit => float = "totalmem"

// What the process may use, not what is free: free memory moves between
// restarts, and in a container it leaves out what the disk cache holds.
let memoryLimit = () =>
  switch constrainedMemory() {
  | 0. => totalMemory()
  | limit => Math.min(limit, totalMemory())
  }

let minLoadTimeoutMs = 10_000.

type t = {
  indexer: Indexer.t,
  logger: Logger.t,
  config: Config.t,
  autoLoadFiles: array<string>,
  plan: Indexer.handlerThreadPlan,
  loadTimeoutMs: int,
  // Called when a thread ends that the run still needs, after its reason is
  // logged, with its exit code.
  onThreadEnd: int => unit,
}

// Settles with None once the thread is ready, or with why it can't be.
let startWorker = (self: t, ~threadIndex) => {
  setV8Flags(
    `--max-old-space-size=${(self.plan.heapBytes /. 1024. /. 1024.)->Math.floor->Float.toString}`,
  )
  let worker = makeWorker(
    makeUrl("./HandlerWorker.res.mjs", importMetaUrl),
    {
      workerData: {
        runId: self.indexer->Indexer.share(
          self.config.native,
          self.logger.output.native,
          ~threadIndex,
        ),
        autoLoadFiles: self.autoLoadFiles,
        loadTimeoutMs: self.loadTimeoutMs,
      },
      name: `envio handlers ${(threadIndex + 1)->Int.toString}`,
      resourceLimits: {maxYoungGenerationSizeMb: NodeRuntime.maxYoungGenerationMb},
    },
  )
  let isRunning = ref(false)
  let hasLoggedWhy = ref(false)
  Promise.make((resolve, _) => {
    worker->onMessage(message =>
      switch message {
      | Ready(_) =>
        isRunning := true
        resolve(None)
      | FailedToLoad({reason}) => resolve(Some(reason))
      | Failed(_) => hasLoggedWhy := true
      | Ended(_) => isRunning := false
      }
    )
    worker->onError(exn => {
      if isRunning.contents {
        self.logger->Logger.errorWithExn(
          (exn->(Utils.magic: exn => {"code": option<string>}))["code"] ===
            Some("ERR_WORKER_OUT_OF_MEMORY")
            ? "A thread running handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again."
            : "A thread running handlers crashed on an error that no handler caught. Fix the error below and start the indexer again.",
          exn,
        )
        hasLoggedWhy := true
      }
      resolve(Some(exn->HandlerLoader.failureMessage))
    })
    worker->onExit(code => {
      if isRunning.contents && !(self.indexer->Indexer.hasRunOutOfMemory(~threadIndex)) {
        if !hasLoggedWhy.contents {
          self.logger->Logger.warn(
            `Stopping the indexer: a handler called process.exit(${code->Int.toString}).`,
          )
        }
        self.onThreadEnd(code)
      }
      resolve(Some(`it exited with code ${code->Int.toString}`))
    })
  })
}

// Handlers that load on the main thread only go on on the threads there are.
let start = async (self: t, ~threadIndex) =>
  switch await self->startWorker(~threadIndex) {
  | None => ()
  | Some(reason) =>
    self.logger->Logger.warn(
      `The handler files failed to load on another thread, so handlers run on no more threads than now: ${reason}\nMake the handler files loadable on several threads for faster indexing, and for the indexer to go on when handlers run out of memory.`,
    )
    self.indexer->Indexer.refuseHandlerThread
  }

// Called once the main thread has loaded the handlers: what they do as they
// load, such as listening on a port, is the main thread's first. `loadedInMs` is
// how long that took it: another one, beside running handlers, gets ten times
// as long.
let make = async (~indexer, ~logger, ~config, ~autoLoadFiles, ~loadedInMs, ~onThreadEnd): t => {
  let plan =
    indexer->Indexer.allowHandlerThreads(memoryLimit(), ~abandonedFlag=RunScope.abandonedFlag)
  let loadTimeoutMs = Math.max(minLoadTimeoutMs, 10. *. loadedInMs)->Float.toInt
  let self = {indexer, logger, config, autoLoadFiles, plan, loadTimeoutMs, onThreadEnd}
  let _ = await Array.fromInitializer(~length=plan.countAtStart - 1, index =>
    self->start(~threadIndex=index + 1)
  )->Promise.all
  self
}

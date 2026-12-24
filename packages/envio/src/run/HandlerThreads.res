// The Node workers that run handlers beside the main thread, one per further
// share of the chains. Rust decides how many there are, which chains each one
// starts with (`cli/src/indexer/handler_threads.rs`), which move later, and when
// the main thread runs them all.

type worker
type resourceLimits = {maxYoungGenerationSizeMb: int}
type workerOptions = {
  workerData: HandlerWorker.workerData,
  name: string,
  resourceLimits: resourceLimits,
}
@new @module("node:worker_threads")
external makeWorker: (NodeJs.Url.t, workerOptions) => worker = "Worker"
@send external postMessage: (worker, array<string>) => unit = "postMessage"
@send external onMessage: (worker, @as("message") _, HandlerWorker.message => unit) => unit = "on"
@send external onError: (worker, @as("error") _, exn => unit) => unit = "on"
@send external onExit: (worker, @as("exit") _, int => unit) => unit = "on"
@send external terminate: worker => promise<int> = "terminate"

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

type thread = {
  worker: worker,
  // Settles with None once the thread is ready, or with why it can't be.
  loaded: promise<option<string>>,
}

type t = {
  indexer: Indexer.t,
  logger: Logger.t,
  threads: array<thread>,
  mutable isRunning: bool,
  // Called once a thread of a started run ends, after its reason is logged,
  // with its exit code.
  mutable onThreadEnd: int => unit,
}

let startWorker = (self: t, ~runId, ~threadIndex) => {
  let worker = makeWorker(
    makeUrl("./HandlerWorker.res.mjs", importMetaUrl),
    {
      workerData: {runId, threadIndex},
      name: `envio handlers ${(threadIndex + 1)->Int.toString}`,
      // Twice Node's default. A batch's items outlive a small young generation,
      // so collecting it copies them over and over.
      resourceLimits: {maxYoungGenerationSizeMb: 96},
    },
  )
  let hasEnded = ref(false)
  let loaded = Promise.make((resolve, _) => {
    worker->onMessage(message =>
      switch message {
      | Ready(_) => resolve(None)
      | FailedToLoad({reason}) => resolve(Some(reason))
      | Ended(_) => hasEnded := true
      }
    )
    worker->onError(exn => {
      if self.isRunning {
        self.logger->Logger.errorWithExn(
          (exn->(Utils.magic: exn => {"code": option<string>}))["code"] ===
            Some("ERR_WORKER_OUT_OF_MEMORY")
            ? "A thread running handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again."
            : "A thread running handlers crashed on an error that no handler caught. Fix the error below and start the indexer again.",
          exn,
        )
      }
      resolve(Some(exn->HandlerLoader.failureMessage))
    })
    worker->onExit(code => {
      if self.isRunning && !hasEnded.contents {
        // 1 is how a thread ends on a failure it logged itself.
        if code !== 1 {
          self.logger->Logger.warn(
            `Stopping the indexer: a handler called process.exit(${code->Int.toString}).`,
          )
        }
        self.onThreadEnd(code)
      }
      resolve(Some(`it exited with code ${code->Int.toString}`))
    })
  })
  self.threads->Array.push({worker, loaded})->ignore
}

// Starts the workers, which get ready to load handlers while the main thread
// loads its own.
let start = (~indexer, ~logger: Logger.t, ~config: Config.t): t => {
  let self = {indexer, logger, threads: [], isRunning: false, onThreadEnd: _ => ()}
  let {threadCount, heapBytes} = indexer->Indexer.planHandlerThreads(memoryLimit())
  if threadCount > 1 {
    let runId = indexer->Indexer.share(config.native, logger.output.native)
    setV8Flags(`--max-old-space-size=${(heapBytes /. 1024. /. 1024.)->Math.floor->Float.toString}`)
    for threadIndex in 1 to threadCount - 1 {
      self->startWorker(~runId, ~threadIndex)
    }
  }
  self
}

// Has every worker load the handlers and hand its chains to the run. Handlers
// one of them can't load all run on the main thread instead, as they'd do on a
// smaller machine.
let loadHandlers = async (self: t, ~autoLoadFiles) => {
  self.threads->Array.forEach(({worker}) => worker->postMessage(autoLoadFiles))
  let failures =
    (await self.threads->Array.map(({loaded}) => loaded)->Promise.all)->Array.filterMap(failure =>
      failure
    )
  switch failures[0] {
  | None =>
    self.isRunning = true
    if self.threads->Array.length > 0 {
      self.logger->Logger.info(
        `Handlers run on ${(self.threads->Array.length + 1)
            ->Int.toString} threads, each running different chains.`,
      )
    }
  | Some(reason) =>
    self.logger->Logger.warn(
      `Running all handlers on one thread, because they failed to load on a second one: ${reason}\nMake the handler files loadable on several threads for faster indexing.`,
    )
    let _ = await self.threads->Array.map(({worker}) => worker->terminate)->Promise.all
    self.indexer->Indexer.useMainThreadOnly
  }
  self.indexer->Indexer.stopSharing
}

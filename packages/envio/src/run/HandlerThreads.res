// The Node workers that run handlers beside the main thread, one per further
// share of the chains. Rust decides how many there are and which chains each
// one gets (`cli/src/indexer/handler_threads.rs`).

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
@module("node:os") external totalMemory: unit => float = "totalmem"

// What the process may use, not what is free: free memory moves between
// restarts, and in a container it leaves out what the disk cache holds.
let memoryLimit = () =>
  switch constrainedMemory() {
  | 0. => totalMemory()
  | limit => Math.min(limit, totalMemory())
  }

type thread = {
  chainIds: array<ChainId.t>,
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

let describe = chainIds =>
  (chainIds->Array.length === 1 ? "chain " : "chains ") ++
  chainIds->Array.map(id => id->ChainId.toString)->Array.join(", ")

let startWorker = (self: t, ~runId, ~threadIndex, ~chainIds) => {
  let worker = makeWorker(
    makeUrl("./HandlerWorker.res.mjs", importMetaUrl),
    {
      workerData: {runId, threadIndex},
      name: `envio handlers: ${chainIds->describe}`,
      // Twice Node's default. A batch's items outlive a small young generation,
      // so collecting it copies them over and over.
      resourceLimits: {maxYoungGenerationSizeMb: 96},
    },
  )
  let loaded = Promise.make((resolve, _) => {
    worker->onMessage(message =>
      switch message {
      | Ready(_) => resolve(None)
      | FailedToLoad({reason}) => resolve(Some(reason))
      }
    )
    worker->onError(exn => {
      if self.isRunning {
        self.logger->Logger.errorWithExn(
          `The thread running the handlers of ${chainIds->describe} crashed. If the handlers can't run on several threads, set ENVIO_HANDLER_THREADS=1.`,
          exn,
        )
      }
      resolve(Some(exn->HandlerLoader.failureMessage))
    })
    worker->onExit(code => {
      if self.isRunning {
        // 1 is how a thread ends on a failure it logged itself.
        if code !== 1 {
          self.logger->Logger.warn(
            `Stopping the indexer: a handler of ${chainIds->describe} called process.exit(${code->Int.toString}).`,
          )
        }
        self.onThreadEnd(code)
      }
      resolve(Some(`it exited with code ${code->Int.toString}`))
    })
  })
  self.threads->Array.push({chainIds, worker, loaded})->ignore
}

// Starts the workers, which get ready to load handlers while the main thread
// loads its own.
let start = (~indexer, ~logger: Logger.t, ~config: Config.t): t => {
  let self = {indexer, logger, threads: [], isRunning: false, onThreadEnd: _ => ()}
  let plan = indexer->Indexer.planHandlerThreads(memoryLimit())
  if plan->Array.length > 1 {
    let runId = indexer->Indexer.share(config.native, logger.output.native)
    plan->Array.forEachWithIndex((chainIds, threadIndex) =>
      if threadIndex > 0 {
        self->startWorker(~runId, ~threadIndex, ~chainIds)
      }
    )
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
            ->Int.toString} threads, each with chains of its own.`,
      )
    }
  | Some(reason) =>
    self.logger->Logger.warn(
      `Running all handlers on one thread, because they failed to load on a second one: ${reason}\nMake the handler files loadable on several threads for faster indexing, or set ENVIO_HANDLER_THREADS=1 to hide this warning.`,
    )
    let _ = await self.threads->Array.map(({worker}) => worker->terminate)->Promise.all
    self.indexer->Indexer.useMainThreadOnly
  }
  self.indexer->Indexer.stopSharing
}

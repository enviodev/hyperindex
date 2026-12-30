// The Node workers that run handlers. The run decides when to start and end
// one, and which chains it runs (`cli/src/engine/handler_threads.rs`). The main
// thread runs none: Node can end a worker that takes all memory, and go on.

type worker
type resourceLimits = {maxYoungGenerationSizeMb: float}
// One environment for the whole process: a change a handler file makes to
// `process.env.TZ` takes effect only in the real one.
type sharedEnvironment
@module("node:worker_threads") external sharedEnvironment: sharedEnvironment = "SHARE_ENV"
type workerOptions = {
  workerData: HandlerWorker.workerData,
  name: string,
  env: sharedEnvironment,
  resourceLimits: resourceLimits,
}
@new @module("node:worker_threads")
external makeWorker: (NodeJs.Url.t, workerOptions) => worker = "Worker"
@send external onMessage: (worker, @as("message") _, HandlerWorker.message => unit) => unit = "on"
@send external onError: (worker, @as("error") _, exn => unit) => unit = "on"
@send external onExit: (worker, @as("exit") _, int => unit) => unit = "on"
@send external postMessage: (worker, HandlerWorker.toWorker) => unit = "postMessage"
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
@val @scope("process") external execArgv: array<string> = "execArgv"
@val @scope(("process", "env")) external nodeOptions: option<string> = "NODE_OPTIONS"

// What the process may use, not what is free: free memory moves between
// restarts, and in a container it leaves out what the disk cache holds.
let memoryLimit = () =>
  switch constrainedMemory() {
  | 0. => totalMemory()
  | limit => Math.min(limit, totalMemory())
  }

let minLoadTimeoutMs = 10_000.

// A thread in the middle of a handler that never ends doesn't hear that the run
// is over.
let endsWithinMs = 1_000

type t = {
  indexer: Indexer.t,
  logger: Logger.t,
  config: Config.t,
  autoLoadFiles: array<string>,
  heapBytes: float,
  // Called when a thread ends that the run still needs, after its reason is
  // logged, with its exit code.
  onThreadEnd: int => unit,
  // Those that run handlers.
  running: Utils.Set.t<worker>,
  mutable isRunOver: bool,
}

let outOfMemoryMsg = "A thread running handlers ran out of memory. Give the indexer more memory, or keep less in entities, effect results and variables of the handler files, and start it again."

// Settles once the thread is ready, with how long it took to load the handlers,
// or with why it can't be.
let startWorker = (self: t, ~threadIndex, ~isFirst, ~loadTimeoutMs=?): promise<
  result<float, string>,
> => {
  setV8Flags(
    `--max-old-space-size=${(self.heapBytes /. 1024. /. 1024.)->Math.floor->Float.toString}`,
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
        isFirst,
      },
      name: `envio handlers ${(threadIndex + 1)->Int.toString}`,
      env: sharedEnvironment,
      resourceLimits: {maxYoungGenerationSizeMb: NodeRuntime.maxYoungGenerationMb},
    },
  )
  let hasLoggedWhy = ref(false)
  let hasRunHandlers = ref(false)
  Promise.make((resolve, _) => {
    // A file can wait forever for what another thread's copy of it holds, such
    // as a lock, and the run may wait for this thread.
    let loadTimeout = loadTimeoutMs->Option.map(loadTimeoutMs =>
      setTimeout(
        () => {
          resolve(
            Error(
              `they were still loading after ${(loadTimeoutMs / 1000)
                  ->Int.toString} seconds. Look for code outside of the handlers that waits for something only one thread can have, such as a lock or a port.`,
            ),
          )
          worker->terminate->Promise.ignore
        },
        loadTimeoutMs,
      )
    )
    let resolve = loaded => {
      loadTimeout->Option.forEach(clearTimeout)
      resolve(loaded)
    }
    worker->onMessage(message =>
      switch message {
      | Ready({loadedInMs}) =>
        self.running->Utils.Set.add(worker)->ignore
        hasRunHandlers := true
        resolve(Ok(loadedInMs))
      | FailedToLoad({reason}) => resolve(Error(reason))
      | Failed(_) => hasLoggedWhy := true
      | Ended(_) => self.running->Utils.Set.delete(worker)->ignore
      }
    )
    worker->onError(exn => {
      if self.running->Utils.Set.has(worker) {
        self.logger->Logger.errorWithExn(
          (exn->(Utils.magic: exn => {"code": option<string>}))["code"] ===
            Some("ERR_WORKER_OUT_OF_MEMORY")
            ? outOfMemoryMsg
            : "A thread running handlers crashed on an error that no handler caught. Fix the error below and start the indexer again.",
          exn,
        )
        hasLoggedWhy := true
      }
      resolve(Error(exn->HandlerLoader.failureMessage))
    })
    worker->onExit(code => {
      let isRunning = self.running->Utils.Set.delete(worker)
      let end =
        self.indexer->Indexer.handlerThreadExited(~threadIndex, ~wasReady=hasRunHandlers.contents)
      if isRunning && !self.isRunOver && end !== GivenUp {
        if !hasLoggedWhy.contents {
          switch end {
          | OutOfMemory => self.logger->Logger.error(outOfMemoryMsg)
          | GivenUp | Exited =>
            self.logger->Logger.warn(
              `Stopping the indexer: a handler called process.exit(${code->Int.toString}).`,
            )
          }
        }
        self.onThreadEnd(code)
      }
      resolve(
        Error(
          end === OutOfMemory
            ? "The handler files need more memory than there is while they load. Keep less in their variables, or give the indexer more memory."
            : code === 0
            ? "The handler files wait for something that never comes, or called process.exit(0), while they loaded. Look for an `await` outside of the handlers."
            : `The handler files called process.exit(${code->Int.toString}) while they loaded.`,
        ),
      )
    })
  })
}

// Handlers that load on one thread only go on on the threads there are.
let startAnother = async (self: t, ~threadIndex, ~loadTimeoutMs) =>
  switch await self->startWorker(~threadIndex, ~isFirst=false, ~loadTimeoutMs) {
  | Ok(_) => ()
  | Error(reason) =>
    self.indexer->Indexer.refuseHandlerThread(~reason, ~logger=self.logger.output.native)
  }

let make = (~indexer, ~logger, ~config, ~autoLoadFiles, ~onThreadEnd): t => {
  indexer,
  logger,
  config,
  autoLoadFiles,
  heapBytes: indexer->Indexer.allowHandlerThreads(
    memoryLimit(),
    // In the order Node reads them.
    ~nodeFlags=nodeOptions->Option.getOr("")->String.split(" ")->Array.concat(execArgv),
  ),
  onThreadEnd,
  running: Utils.Set.make(),
  isRunOver: false,
}

// Ends the threads before the process, which would end them without calling what
// the handler files listen for the exit with.
let end = async (self: t) => {
  self.isRunOver = true
  let ended =
    self.running
    ->Utils.Set.toArray
    ->Array.map(worker =>
      Promise.make((resolve, _) => {
        worker->onExit(_ => resolve())
        worker->postMessage(RunIsOver({}))
      })
    )
    ->Promise.all
  await Promise.race([ended->Promise.thenResolve(_ => ()), Utils.delay(endsWithinMs)])
}

// Starts the run on a first worker, and settles once it runs, or with why the
// handler files don't load.
let start = async (self: t, ~onError, ~onExit) =>
  switch await self->startWorker(~threadIndex=0, ~isFirst=true) {
  | Error(_) as failure => failure
  | Ok(loadedInMs) =>
    // Another one, beside running handlers, gets ten times as long.
    let loadTimeoutMs = Math.max(minLoadTimeoutMs, 10. *. loadedInMs)->Float.toInt
    let _ = await Array.fromInitializer(
      ~length=self.indexer->Indexer.handlerThreadsAtStart - 1,
      index => self->startAnother(~threadIndex=index + 1, ~loadTimeoutMs),
    )->Promise.all
    self.indexer->Runtime.start(
      ~chains=self.indexer
      ->Indexer.chains
      ->Array.map(({id: chainId}): Runtime.startChain => {
        chainId,
        boundFieldsJson: (self.logger->Logger.withChainId(chainId)).boundFieldsJson,
      }),
      ~logger=self.logger,
      ~clock=Clock.real,
      ~dispatch=request =>
        switch request {
        | StartHandlerThread({threadIndex}) =>
          self->startAnother(~threadIndex, ~loadTimeoutMs)->Promise.ignore
        | Exit(_) => onExit()
        | Failed({message, ?cause, ?refusedWhile}) =>
          onError(RuntimeHost.failureOf(~message, ~cause, ~refusedWhile, ~logger=self.logger))
        // What only a thread that runs handlers is asked.
        | RunBatch(_)
        | RunContractRegister(_)
        | RollbackStarted(_)
        | LoadRollback(_)
        | Committed(_)
        | ForgetChain(_)
        | FinishBeforeExit(_)
        | ReportMetrics(_) => ()
        },
    )
    Ok()
  }

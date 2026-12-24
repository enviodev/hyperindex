// Node.js runtime readings for /metrics/runtime, read from process/perf_hooks
// when Rust asks for them. Rust renders them.

type gcStat = {mutable count: float, mutable seconds: float}
type runtimeCollectors = {
  eventLoopDelay: NodeJs.PerfHooks.intervalHistogram,
  // Cumulative GC pause count/time per kind, fed by a "gc" PerformanceObserver.
  gcStats: dict<gcStat>,
  // Fixed at collector start; recomputing per scrape lets rounding/clock jitter
  // move it and read as a phantom restart.
  processStartTimeSeconds: float,
  // The part of the heap limit this thread started with in use after its last
  // full garbage collection. Above 1 once the limit was raised
  // (`cli/src/heap_guard.rs`). Before a collection it would count garbage,
  // which fills a healthy heap.
  heapUse: ref<float>,
}

// The area for short-lived objects of a handler thread's heap: twice Node's
// default, as a batch's items outlive a small one, so collecting it copies them
// over and over. Node counts it in the heap limit, but a thread runs out of
// memory once the rest is full.
let maxYoungGenerationMb = 96.

// Empty on the main thread, whose own area is small enough to leave in.
@module("node:worker_threads")
external resourceLimits: {"maxYoungGenerationSizeMb": option<float>} = "resourceLimits"

// perf_hooks GC kind constants: NODE_PERFORMANCE_GC_{MINOR,MAJOR,INCREMENTAL,WEAKCB}.
let gcKindName = kind =>
  switch kind {
  | 1 => "minor"
  | 4 => "major"
  | 8 => "incremental"
  | 16 => "weakcb"
  | _ => "unknown"
  }

// Started with the run, or by the first sample, rather than at module load,
// so importing envio (e.g. from the CLI) never spins up samplers.
let runtimeCollectors = ref(None)

let getRuntimeCollectors = () =>
  switch runtimeCollectors.contents {
  | Some(collectors) => collectors
  | None =>
    let eventLoopDelay = NodeJs.PerfHooks.monitorEventLoopDelay(~options={resolution: 10})
    let _ = eventLoopDelay->NodeJs.PerfHooks.enable
    let gcStats = Dict.make()
    let heapUse = ref(0.)
    let heapLimit =
      NodeJs.V8.getHeapStatistics().heapSizeLimit -.
      resourceLimits["maxYoungGenerationSizeMb"]->Option.getOr(0.) *. 1024. *. 1024.
    let observer = NodeJs.PerfHooks.makePerformanceObserver(list =>
      list
      ->NodeJs.PerfHooks.getEntries
      ->Array.forEach(entry => {
        let kind = gcKindName(entry.detail["kind"])
        let stat = switch gcStats->Utils.Dict.dangerouslyGetNonOption(kind) {
        | Some(stat) => stat
        | None =>
          let stat = {count: 0., seconds: 0.}
          gcStats->Dict.set(kind, stat)
          stat
        }
        if kind === "major" {
          heapUse := NodeJs.V8.getHeapStatistics().usedHeapSize /. heapLimit
        }
        stat.count = stat.count +. 1.
        stat.seconds = stat.seconds +. entry.duration /. 1000.
      })
    )
    observer->NodeJs.PerfHooks.observe({entryTypes: ["gc"]})
    let collectors = {
      eventLoopDelay,
      gcStats,
      heapUse,
      processStartTimeSeconds: Date.now() /. 1000. -. NodeJs.Process.uptime(),
    }
    runtimeCollectors := Some(collectors)
    collectors
  }

// Called where the run starts, so GC pauses and event-loop delays are covered
// from its beginning, not from the first scrape.
let startCollectors = () => getRuntimeCollectors()->ignore

let heapUse = () => getRuntimeCollectors().heapUse.contents

type gc = {kind: string, count: float, seconds: float}
type heapSpace = {space: string, size: float, used: float, available: float}
type activeResources = {resourceType: string, count: float}

// One process's runtime readings at one moment: Rust's `RuntimeSample`.
type sample = {
  cpuUserSeconds: float,
  cpuSystemSeconds: float,
  processStartTimeSeconds: float,
  residentMemoryBytes: float,
  heapTotalBytes: float,
  heapUsedBytes: float,
  externalMemoryBytes: float,
  eventLoopUtilization: float,
  eventLoopLagMeanSeconds: float,
  eventLoopLagMinSeconds: float,
  eventLoopLagMaxSeconds: float,
  eventLoopLagStddevSeconds: float,
  eventLoopLagP50Seconds: float,
  eventLoopLagP90Seconds: float,
  eventLoopLagP99Seconds: float,
  heapSpaces: array<heapSpace>,
  activeResources: array<activeResources>,
  gc: array<gc>,
  nodeVersion: string,
}

let sample = (): sample => {
  let memory = NodeJs.Process.memoryUsage()
  let cpu = NodeJs.Process.cpuUsage()
  let elu = NodeJs.PerfHooks.performance->NodeJs.PerfHooks.eventLoopUtilization
  let {eventLoopDelay, gcStats, processStartTimeSeconds} = getRuntimeCollectors()
  // Nanoseconds in the histogram; reset after sampling so each scrape reports
  // the delay distribution since the previous one, matching prom-client. With
  // no samples yet (e.g. the first scrape, which starts the sampler) the
  // histogram reports NaN means and a sentinel min, so report 0 instead.
  let hasLagSamples = eventLoopDelay.max > 0.
  let nsToSeconds = ns => hasLagSamples && !(ns->Float.isNaN) ? ns /. 1_000_000_000. : 0.
  let sample = {
    cpuUserSeconds: cpu.user /. 1_000_000.,
    cpuSystemSeconds: cpu.system /. 1_000_000.,
    processStartTimeSeconds,
    residentMemoryBytes: memory.rss,
    heapTotalBytes: memory.heapTotal,
    heapUsedBytes: memory.heapUsed,
    externalMemoryBytes: memory.external_,
    eventLoopUtilization: elu.utilization,
    eventLoopLagMeanSeconds: eventLoopDelay.mean->nsToSeconds,
    eventLoopLagMinSeconds: eventLoopDelay.min->nsToSeconds,
    eventLoopLagMaxSeconds: eventLoopDelay.max->nsToSeconds,
    eventLoopLagStddevSeconds: eventLoopDelay.stddev->nsToSeconds,
    eventLoopLagP50Seconds: eventLoopDelay->NodeJs.PerfHooks.percentile(50)->nsToSeconds,
    eventLoopLagP90Seconds: eventLoopDelay->NodeJs.PerfHooks.percentile(90)->nsToSeconds,
    eventLoopLagP99Seconds: eventLoopDelay->NodeJs.PerfHooks.percentile(99)->nsToSeconds,
    heapSpaces: NodeJs.V8.getHeapSpaceStatistics()->Array.map(s => {
      space: s.spaceName->String.replace("_space", ""),
      size: s.spaceSize,
      used: s.spaceUsedSize,
      available: s.spaceAvailableSize,
    }),
    activeResources: {
      let byType = Dict.make()
      NodeJs.Process.getActiveResourcesInfo()->Array.forEach(resource =>
        byType->Dict.set(
          resource,
          byType->Utils.Dict.dangerouslyGetNonOption(resource)->Option.getOr(0.) +. 1.,
        )
      )
      byType->Dict.toArray->Array.map(((resourceType, count)) => {resourceType, count})
    },
    gc: gcStats
    ->Dict.toArray
    ->Array.map(((kind, stat)) => {kind, count: stat.count, seconds: stat.seconds}),
    nodeVersion: NodeJs.Process.version,
  }
  eventLoopDelay->NodeJs.PerfHooks.reset
  sample
}

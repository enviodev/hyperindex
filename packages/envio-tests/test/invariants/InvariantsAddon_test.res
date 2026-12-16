open Vitest

// The indexer loop invariants `packages/cli/src/final_c_invariant_tests.rs`
// could only argue, since `Indexer::new` needs a napi `Env`: here they run
// through the real addon, the real loop and Postgres, over seeded schedules of
// ranges, batches held mid-run, idle reorgs, reorgs found under a running
// batch, and two reorgs before any batch.
//
// - X3: at most one processing loop runs, and a request made mid-batch is
//   never lost: no two handlers ever run at once, and every event of the
//   canonical chain, including one delivered while a batch was held, is
//   processed (`processing/indexer.rs` start_processing).
// - X4: one reorg executes its rollback once: rollbacks, "Started rollback on
//   reorg" lines, and RollbackPrepare and RollbackCommit requests each equal
//   the reorgs the schedule made (`processing/indexer.rs` rollback).
// - X5: an events counter a rollback took from is given back before the next
//   rollback takes again: `envio_progress_events` equals the canonical
//   chain's events after every step, two rollbacks before a batch included
//   (`processing/indexer.rs` begin_reorg).
// - K1: a request id names one waiting request: no id is delivered while an
//   earlier request with it still waits, and every answer goes back for a
//   waiting request of the matching kind, while bursts of `/metrics` scrapes
//   (ReportMetrics asks from the HTTP thread) overlap a held RunBatch
//   (`processing/host.rs` ask).
// - J1: what the JavaScript thread runs, it runs in submission order: the
//   requests made on it (every host request but ReportMetrics) arrive in the
//   order their ids were taken, and so do the scripted source's item and
//   block hash calls (`js_thread.rs` deliver).
//
// The host and source boundaries are observed by wrapping the addon's own
// `Indexer.prototype.start` dispatch, `Indexer.prototype.answer` and
// `testing.ScriptedSource.make` dispatch: what Rust delivers, in the order it
// arrives.

// mulberry32: a seeded generator, so a failing run replays from its seed.
let makeRandom: int => unit => float = %raw(`(seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}`)

let randomInt = (random: unit => float, bound) => (random() *. bound->Int.toFloat)->Float.toInt
let randomBetween = (random, low, high) => low + random->randomInt(high - low + 1)

type hostEvent = {direction: string, kind: string, id: Nullable.t<int>}
type sourceCall = {chainId: int, kind: string, call: int}
type probe = {
  mutable active: int,
  mutable maxActive: int,
  gates: dict<promise<unit>>,
  started: array<string>,
  host: array<hostEvent>,
  sourceCalls: array<sourceCall>,
}

let probe = {
  active: 0,
  maxActive: 0,
  gates: Dict.make(),
  started: [],
  host: [],
  sourceCalls: [],
}

let resetProbe = () => {
  probe.active = 0
  probe.maxActive = 0
  probe.gates->Utils.Dict.clearInPlace
  probe.started->Utils.Array.clearInPlace
  probe.host->Utils.Array.clearInPlace
  probe.sourceCalls->Utils.Array.clearInPlace
}

// Wraps, once per process, what the addon delivers to JavaScript and what
// JavaScript answers, recording each before it runs: a request answered on the
// spot records its answer after itself.
let installProbe: (Core.addon, probe) => unit = %raw(`(addon, probe) => {
  globalThis.addonInvariantsProbe = probe;
  if (addon.__addonInvariantsProbe) return;
  addon.__addonInvariantsProbe = true;
  const wrap = (target, name, make) => {
    const original = target[name];
    Object.defineProperty(target, name, {
      value: make(original),
      writable: true,
      configurable: true,
    });
  };
  const current = () => globalThis.addonInvariantsProbe;
  wrap(addon.Indexer.prototype, "start", (start) => function (...args) {
    const dispatch = args[args.length - 1];
    args[args.length - 1] = (request) => {
      current().host.push({
        direction: "request",
        kind: request.kind,
        id: request.request === undefined ? null : request.request,
      });
      return dispatch(request);
    };
    return start.apply(this, args);
  });
  wrap(addon.Indexer.prototype, "answer", (answer) => function (request, value) {
    current().host.push({ direction: "answer", kind: value.kind, id: request });
    return answer.call(this, request, value);
  });
  // The class's static \`make\` can't be redefined: tests reach it through
  // \`addon.testing.ScriptedSource\`, which an object over the class replaces.
  const scripted = addon.testing.ScriptedSource;
  const make = scripted.make;
  addon.testing = Object.create(addon.testing, {
    ScriptedSource: {
      value: Object.create(scripted, {
        make: {
          value: (info, clock, dispatch) =>
            make.call(scripted, info, clock, (call) => {
              if (call.kind === "GetItems" || call.kind === "GetBlockHashes") {
                current().sourceCalls.push({ chainId: info.chainId, kind: call.kind, call: call.call });
              }
              return dispatch(call);
            }),
        },
      }),
    },
  });
}`)

installProbe(Core.getAddon(), probe)

let answerKindOf = requestKind =>
  switch requestKind {
  | "RunBatch" | "Flush" => "Done"
  | "RunContractRegister" => "Registrations"
  | "RollbackPrepare" => "RollbackPrepared"
  | "RollbackCommit" => "RollbackCommitted"
  | "FinalizeBackfill" => "Finalized"
  | "ReportMetrics" => "Metrics"
  | other => `no answer to ${other}`
  }

type hostCheck = {
  // K1
  idReusedWhileWaiting: array<int>,
  answerToNoWaitingRequest: array<int>,
  answerOfWrongKind: array<string>,
  stillWaiting: array<string>,
  // J1
  jsThreadRequestsOutOfOrder: array<string>,
  sourceCallsOutOfOrder: array<string>,
}

let checkBoundary = () => {
  let waiting: Map.t<int, string> = Map.make()
  let idReusedWhileWaiting = []
  let answerToNoWaitingRequest = []
  let answerOfWrongKind = []
  let jsThreadRequestsOutOfOrder = []
  let lastJsThreadId = ref(-1)
  probe.host->Array.forEach(event =>
    switch (event.direction, event.id->Nullable.toOption) {
    | ("request", Some(id)) =>
      if waiting->Map.has(id) {
        idReusedWhileWaiting->Array.push(id)
      }
      waiting->Map.set(id, event.kind)
      if event.kind !== "ReportMetrics" {
        if id <= lastJsThreadId.contents {
          jsThreadRequestsOutOfOrder->Array.push(
            `${event.kind} ${id->Int.toString} after ${lastJsThreadId.contents->Int.toString}`,
          )
        }
        lastJsThreadId := id
      }
    | ("answer", Some(id)) =>
      switch waiting->Map.get(id) {
      | None => answerToNoWaitingRequest->Array.push(id)
      | Some(requestKind) =>
        if answerKindOf(requestKind) !== event.kind {
          answerOfWrongKind->Array.push(`${requestKind} ${id->Int.toString} got ${event.kind}`)
        }
        waiting->Map.delete(id)->ignore
      }
    | _ => ()
    }
  )
  let sourceCallsOutOfOrder = []
  let lastCall: Map.t<int, int> = Map.make()
  probe.sourceCalls->Array.forEach(({chainId, kind, call}) => {
    switch lastCall->Map.get(chainId) {
    | Some(last) if call <= last =>
      sourceCallsOutOfOrder->Array.push(
        `chain ${chainId->Int.toString} ${kind} ${call->Int.toString} after ${last->Int.toString}`,
      )
    | _ => ()
    }
    lastCall->Map.set(chainId, call)
  })
  {
    idReusedWhileWaiting,
    answerToNoWaitingRequest,
    answerOfWrongKind,
    stillWaiting: waiting
    ->Map.entries
    ->Iterator.toArray
    ->Array.map(((id, kind)) => `${kind} ${id->Int.toString}`),
    jsThreadRequestsOutOfOrder,
    sourceCallsOutOfOrder,
  }
}

let countRequests = kind =>
  probe.host
  ->Array.filter(event => event.direction === "request" && event.kind === kind)
  ->Array.length

let scenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: invariants-addon
rollback_on_reorg: true
contracts:
  - name: Token
    events:
      - event: Transfer(uint256 id)
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
  ~schema=`
type Transfer {
  id: ID!
  block: Int!
}
`,
  ~handlers=`
import { indexer } from "envio";

type Probe = {
  active: number;
  maxActive: number;
  gates: Record<string, Promise<void>>;
  started: string[];
};
const probe = () => (globalThis as unknown as { addonInvariantsProbe: Probe }).addonInvariantsProbe;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  if (context.isPreload) return;
  const p = probe();
  p.active += 1;
  p.maxActive = Math.max(p.maxActive, p.active);
  const id = event.params.id.toString();
  const gate = p.gates[id];
  if (gate !== undefined) {
    p.started.push(id);
    await gate;
  } else {
    // Gives a second loop, if one ran, the turn to start a handler.
    await new Promise((resolve) => setImmediate(resolve));
  }
  context.Transfer.set({ id, block: event.block.number });
  p.active -= 1;
});
`,
)

type event = {block: int, logIndex: int, id: int}

let transfer = (event: event): ScriptedSource.itemMock => {
  event: "Token.Transfer",
  blockNumber: event.block,
  logIndex: event.logIndex,
  params: dict{"id": event.id->BigInt.fromInt->(Utils.magic: bigint => unknown)},
}

// The canonical chain as the schedule built it.
type model = {
  mutable cursor: int,
  mutable canonical: array<event>,
  mutable nextId: int,
  mutable rollbacks: int,
}

let newEvents = (model, random, ~from, ~to, ~atLeast) => {
  let count = atLeast + random->randomInt(4)
  Array.fromInitializer(~length=count, _ => random->randomBetween(from, to))
  ->Array.toSorted(Int.compare)
  ->Array.mapWithIndex((block, logIndex) => {
    let id = model.nextId
    model.nextId = id + 1
    {block, logIndex, id}
  })
}

// The chain above `validUpTo` is replaced up to `top` with fresh events.
let reorgModel = (model, random, ~validUpTo, ~top) => {
  model.canonical =
    model.canonical
    ->Array.filter(event => event.block <= validUpTo)
    ->Array.concat(model->newEvents(random, ~from=validUpTo + 1, ~to=top, ~atLeast=0))
  model.rollbacks = model.rollbacks + 1
}

let makeGate = () => {
  let release = ref(() => ())
  let gate = Promise.make((resolve, _) => release := resolve)
  (gate, () => release.contents())
}

// The depth search's lookup, answered as `Scenario.driveRollback` does.
let answerHashes = (source: ScriptedSource.t, ~validUpTo) => {
  let requested = source.getBlockHashesCalls->Array.copy
  source.resolveGetBlockHashes(
    requested
    ->Array.flat
    ->Array.map((blockNumber): ScriptedSource.blockData => {
      blockNumber,
      blockHash: blockNumber <= validUpTo
        ? `0x${blockNumber->Int.toString}`
        : `0x${blockNumber->Int.toString}a`,
      blockTimestamp: blockNumber,
    }),
  )
  source.getBlockHashesCalls->Utils.Array.clearInPlace
}

type transferRow = {id: string, block: int}

type stepState = {
  step: string,
  progressEvents: array<IndexerRunner.metric>,
  transferIds: array<string>,
  rollbackCount: int,
  startedRollbackLines: int,
  atMostOneHandlerRan: bool,
}

type runCheck = {
  steps: array<stepState>,
  scrapesWithoutHostAnswer: int,
  rollbackPrepareRequests: int,
  rollbackCommitRequests: int,
  boundary: hostCheck,
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

let stepsPerSchedule = 8
let seeds = Array.fromInitializer(~length=24, index => 0x1a2b + index * 7919)

let runSchedule = async (~seed, ~t: Vitest.testContext, ~indexer: IndexerRunner.t, ~source) => {
  let source: ScriptedSource.t = source
  let random = makeRandom(seed)
  resetProbe()
  let model = {cursor: 100, canonical: [], nextId: 1, rollbacks: 0}
  let observed = []
  let expected = []
  let scrapesWithoutHostAnswer = ref(0)

  // K1: scrapes ask the host from the HTTP thread while other requests wait.
  let burst = async () => {
    let scrapes = await Promise.all(
      Array.fromInitializer(~length=1 + random->randomInt(16), _ =>
        indexer.metric("envio_progress_events")
      ),
    )
    scrapesWithoutHostAnswer :=
      scrapesWithoutHostAnswer.contents +
      scrapes->Array.filter(samples => samples->Array.length === 0)->Array.length
  }

  let record = async step => {
    await indexer.waitUntilIdle()
    let transfers: array<transferRow> = await indexer.query("Transfer")
    observed->Array.push({
      step,
      progressEvents: await indexer.metric("envio_progress_events"),
      transferIds: transfers->Array.map(row => row.id)->Array.toSorted(String.compare),
      rollbackCount: (indexer.snapshot()->IndexerRunner.reported).rollbackCount,
      startedRollbackLines: indexer.allLogsAsJson()
      ->Array.filter(line => line->Dict.get("msg") === Some(String("Started rollback on reorg")))
      ->Array.length,
      atMostOneHandlerRan: probe.maxActive <= 1,
    })
    expected->Array.push({
      step,
      progressEvents: [
        {
          value: model.canonical->Array.length->Int.toString,
          labels: dict{"chainId": "1"},
        },
      ],
      transferIds: model.canonical
      ->Array.map(event => event.id->Int.toString)
      ->Array.toSorted(String.compare),
      rollbackCount: model.rollbacks,
      startedRollbackLines: model.rollbacks,
      atMostOneHandlerRan: true,
    })
  }

  // A range to a new head whose first event's handler is held until `whileHeld`
  // is done.
  let heldRange = async whileHeld => {
    let newHead = model.cursor + random->randomBetween(1, 8)
    let items = model->newEvents(random, ~from=model.cursor + 1, ~to=newHead, ~atLeast=1)
    let heldId = (items->Array.getUnsafe(0)).id->Int.toString
    let (gate, release) = makeGate()
    probe.gates->Dict.set(heldId, gate)
    source.resolveGetHeightOrThrow(newHead)
    await source.expectItemsQueries([
      {
        fromBlock: model.cursor + 1,
        reply: Respond({items: items->Array.map(transfer), latestFetchedBlockNumber: newHead}),
      },
    ])
    model.canonical = model.canonical->Array.concat(items)
    model.cursor = newHead
    await Scenario.waitUntil(
      () => probe.started->Array.includes(heldId),
      ~message="the held handler to start",
    )
    await burst()
    await whileHeld(newHead)
    await indexer.advanceTime(0)
    release()
  }

  let reorgBound = top => Math.Int.max(101, top - 25)

  await Scenario.enterReorgThreshold(~indexer, ~source)
  let first = model->newEvents(random, ~from=101, ~to=300, ~atLeast=0)
  await source.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({items: first->Array.map(transfer), latestFetchedBlockNumber: 300}),
    },
  ])
  model.canonical = first
  model.cursor = 300
  await record("range to 300")

  for _ in 1 to stepsPerSchedule {
    switch random->randomInt(5) {
    | 0 =>
      let newHead = model.cursor + random->randomBetween(1, 8)
      let items = model->newEvents(random, ~from=model.cursor + 1, ~to=newHead, ~atLeast=0)
      source.resolveGetHeightOrThrow(newHead)
      await source.expectItemsQueries([
        {
          fromBlock: model.cursor + 1,
          reply: Respond({items: items->Array.map(transfer), latestFetchedBlockNumber: newHead}),
        },
      ])
      await burst()
      model.canonical = model.canonical->Array.concat(items)
      model.cursor = newHead
      await record(`range to ${newHead->Int.toString}`)
    | 1 =>
      // X3: a range lands while a batch is held, and asks for processing.
      await heldRange(async heldHead => {
        let nextHead = heldHead + random->randomBetween(1, 8)
        let items = model->newEvents(random, ~from=heldHead + 1, ~to=nextHead, ~atLeast=0)
        source.resolveGetHeightOrThrow(nextHead)
        await source.expectItemsQueries([
          {
            fromBlock: heldHead + 1,
            reply: Respond({items: items->Array.map(transfer), latestFetchedBlockNumber: nextHead}),
          },
        ])
        model.canonical = model.canonical->Array.concat(items)
        model.cursor = nextHead
      })
      await record(`range to ${model.cursor->Int.toString} under a held batch`)
    | 2 =>
      // X4: a reorg found under a held batch executes once the loop idles.
      let validUpTo = ref(0)
      await heldRange(async heldHead => {
        source.resolveGetHeightOrThrow(heldHead + 1)
        await source.expectItemsQueries([
          {
            fromBlock: heldHead + 1,
            reply: Respond({
              items: [],
              latestFetchedBlockNumber: heldHead + 1,
              prevRangeLastBlock: {
                blockNumber: heldHead,
                blockHash: `0x${heldHead->Int.toString}a`,
              },
            }),
          },
        ])
        validUpTo := random->randomBetween(reorgBound(heldHead), heldHead - 1)
        if random() < 0.5 {
          await Scenario.waitUntil(
            () => source.getBlockHashesCalls->Utils.Array.notEmpty,
            ~message="the reorg depth lookup",
          )
          answerHashes(source, ~validUpTo=validUpTo.contents)
        }
      })
      let top = model.cursor + 1
      model->reorgModel(random, ~validUpTo=validUpTo.contents, ~top)
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=validUpTo.contents,
        ~head=top,
        ~refetched=model.canonical->Array.map(transfer),
      )
      model.cursor = top
      await record(`reorg above ${validUpTo.contents->Int.toString} under a held batch`)
    | 3 =>
      let validUpTo = random->randomBetween(reorgBound(model.cursor), model.cursor - 1)
      let top = model.cursor + 1
      model->reorgModel(random, ~validUpTo, ~top)
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=model.cursor,
        ~validUpTo,
        ~refetched=model.canonical->Array.map(transfer),
      )
      model.cursor = top
      await record(`reorg above ${validUpTo->Int.toString}`)
    | _ =>
      // X5: the refetch of the first rollback finds a second reorg before any
      // batch of the new chain runs.
      let top = model.cursor + 1
      source.resolveGetHeightOrThrow(top)
      await source.expectItemsQueries([
        {
          fromBlock: top,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: top,
            prevRangeLastBlock: {
              blockNumber: model.cursor,
              blockHash: `0x${model.cursor->Int.toString}a`,
            },
          }),
        },
      ])
      let firstValidUpTo = random->randomBetween(reorgBound(model.cursor), model.cursor - 1)
      model.canonical = model.canonical->Array.filter(event => event.block <= firstValidUpTo)
      model.rollbacks = model.rollbacks + 1
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~validUpTo=firstValidUpTo,
        ~head=firstValidUpTo,
        ~refetched=model.canonical->Array.map(transfer),
      )
      let refetchFrom = (source.pendingItemsQueries->Array.getUnsafe(0)).fromBlock
      if refetchFrom - 2 >= reorgBound(model.cursor) {
        let secondValidUpTo = random->randomBetween(reorgBound(model.cursor), refetchFrom - 2)
        await source.expectItemsQueries([
          {
            fromBlock: refetchFrom,
            reply: Respond({
              items: [],
              latestFetchedBlockNumber: top,
              prevRangeLastBlock: {
                blockNumber: refetchFrom - 1,
                blockHash: `0x${(refetchFrom - 1)->Int.toString}a`,
              },
            }),
          },
        ])
        model->reorgModel(random, ~validUpTo=secondValidUpTo, ~top)
        await Scenario.driveRollback(
          ~indexer,
          ~source,
          ~validUpTo=secondValidUpTo,
          ~head=top,
          ~refetched=model.canonical->Array.map(transfer),
        )
        model.cursor = top
        await record(
          `reorgs above ${firstValidUpTo->Int.toString} then ${secondValidUpTo->Int.toString}`,
        )
      } else {
        await source.expectItemsQueries([
          {
            fromBlock: refetchFrom,
            reply: Respond({items: [], latestFetchedBlockNumber: top}),
          },
        ])
        model.cursor = top
        await record(`reorg above ${firstValidUpTo->Int.toString}, refetched`)
      }
    }
  }

  await indexer.waitUntilIdle()
  let actual = {
    steps: observed,
    scrapesWithoutHostAnswer: scrapesWithoutHostAnswer.contents,
    rollbackPrepareRequests: countRequests("RollbackPrepare"),
    rollbackCommitRequests: countRequests("RollbackCommit"),
    boundary: checkBoundary(),
  }
  t.expect(actual, ~message=`seed ${seed->Int.toString}`).toEqual({
    steps: expected,
    scrapesWithoutHostAnswer: 0,
    rollbackPrepareRequests: model.rollbacks,
    rollbackCommitRequests: model.rollbacks,
    boundary: {
      idReusedWhileWaiting: [],
      answerToNoWaitingRequest: [],
      answerOfWrongKind: [],
      stillWaiting: [],
      jsThreadRequestsOutOfOrder: [],
      sourceCallsOutOfOrder: [],
    },
  })
}

describe("X3 X4 X5 K1 J1: the indexer loop through the real addon", () => {
  seeds->Array.forEach(seed =>
    scenario->Scenario.it(
      `holds over the seeded schedule ${seed->Int.toString}`,
      ~sources=[{chain: 1, methods}],
      ~timeout=60000,
      async (~t, ~indexer, ~source) => await runSchedule(~seed, ~t, ~indexer, ~source=source(1)),
    )
  )
})

open Vitest

// Handlers run for many events before their turn, on the rows the events before are about to
// leave. What a user sees is that of the one run that counts.
let scenario = (~name, ~effects="", ~handler) =>
  Scenario.make(
    ~configYaml=`
name: ${name}
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"
`,
    ~schema=`
type Step {
  id: ID!
  path: String!
}
type Seat {
  id: ID!
  row: Int! @index
}
`,
    ~handlers=`
import { indexer, createEffect, S } from "envio";

const shared = globalThis as any;
${effects}
indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const block = event.block.number;
${handler}
});
`,
  )

let answerBlocks = async (~source: int => ScriptedSource.t, ~from, ~blocks) => {
  let mock = source(1)
  await mock.expectItemsQueries([
    {
      fromBlock: from,
      reply: Respond({
        items: blocks->Array.map((blockNumber): ScriptedSource.itemMock => {
          event: "Token.Transfer",
          blockNumber,
          logIndex: 0,
        }),
        latestFetchedBlockNumber: from + 99,
      }),
    },
  ])
}

let waitForBlock = (indexer: IndexerRunner.t, block) =>
  Scenario.waitUntilAsync(
    async () => (await indexer.queryChains())->Array.every(chain => chain.progressBlock === block),
    ~message="every event to be stored",
  )

// 4,000 events in 40 blocks, which are stored after.
let answerThousands = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t) => {
  source.resolveGetHeightOrThrow(1_000)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      reply: Respond({
        items: Array.fromInitializer(~length=4_000, (at): ScriptedSource.itemMock => {
          event: "Token.Transfer",
          blockNumber: 1 + at / 100,
          logIndex: mod(at, 100),
        }),
        latestFetchedBlockNumber: 100,
      }),
    },
  ])
  await indexer->waitForBlock(100)
}

@val external startedOnOlderRow: array<int> = "globalThis.startedOnOlderRow"
@val external lastEventsThatRanAgain: array<int> = "globalThis.lastEventsThatRanAgain"
@val external startedAsItWrote: int = "globalThis.startedAsItWrote"
let createRow: unit => unit = %raw(`() => globalThis.createsRow.resolve()`)
@val external runsCount: int = "globalThis.runsCount"
@val external eventsThatRanMoreThanTwice: int = "globalThis.eventsThatRanMoreThanTwice"

// Each event names the rows it reads by what the ones before it wrote.
let followsPath = `
  context.log.info("start " + block);
  const last = await context.Step.getOrCreate({ id: "last", path: "" });
  const before = await context.Step.get("at" + last.path);
  const path = last.path + "/" + block;
  console.log("from [" + (before?.path ?? "nowhere") + "] to " + path);
  context.Step.set({ id: "last", path });
  context.Step.set({ id: "at" + path, path });`

describe("Handlers that read rows and run ahead of their turn", () => {
  scenario(
    ~name="row-reads",
    ~handler=followsPath,
  )->Scenario.it(
    "leave the rows and lines of one run per event, in order, over a restart",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4])
      await indexer.getBatchWritePromise()
      let first = indexer->IndexerRunner.handlerMessages
      await indexer.stop()
      let indexer = await indexer.restart()
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=101, ~blocks=[102, 103])
      await indexer.getBatchWritePromise()
      let steps: array<{"id": string, "path": string}> = await indexer.query("Step")
      t.expect((
        first,
        indexer->IndexerRunner.handlerMessages->Array.slice(~start=first->Array.length),
        steps->Array.map(step => step["id"] ++ "=" ++ step["path"])->Array.toSorted(String.compare),
      )).toEqual((
        [
          "start 2",
          "from [nowhere] to /2",
          "start 3",
          "from [/2] to /2/3",
          "start 4",
          "from [/2/3] to /2/3/4",
        ],
        [
          "start 102",
          "from [/2/3/4] to /2/3/4/102",
          "start 103",
          "from [/2/3/4/102] to /2/3/4/102/103",
        ],
        [
          "at/2/3/4/102/103=/2/3/4/102/103",
          "at/2/3/4/102=/2/3/4/102",
          "at/2/3/4=/2/3/4",
          "at/2/3=/2/3",
          "at/2=/2",
          "last=/2/3/4/102/103",
        ],
      ))
    },
  )

  // As it comes when the bytes of a contract are read as text.
  scenario(
    ~name="row-reads-nul-id",
    ~handler=`
  const ids = ["a" + String.fromCharCode(0) + "b", "x\\\\0", "y"];
  if (block === 2) for (const id of ids) context.Step.set({ id, path: "of " + id });
  else {
    const [, x, y] = await Promise.all(ids.map((id) => context.Step.get(id)));
    context.log.info(x?.path + ", " + y?.path);
  }`,
  )->Scenario.it(
    "find the rows of ids read along with one that has a NUL byte",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2])
      await indexer.getBatchWritePromise()
      let indexer = await indexer.restart()
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=101, ~blocks=[102])
      await indexer.getBatchWritePromise()
      t.expect(indexer->IndexerRunner.handlerMessages).toEqual(["of x\\0, of y"])
    },
  )

  let failure: ref<option<ErrorHandling.t>> = ref(None)
  scenario(
    ~name="row-reads-failure",
    ~handler=followsPath ++ `
  if (block === 3) throw new Error("no way from " + last.path);`,
  )->Scenario.it(
    "stop the indexer with the handler's error, after what it printed",
    ~sources=[{chain: 1}],
    ~onError=error => failure := Some(error),
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4])
      await Scenario.waitUntil(
        () => failure.contents->Option.isSome,
        ~message="the handler to fail",
      )
      let reason =
        failure.contents->Option.map(error =>
          (error.exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"]
        )
      t.expect((reason, indexer->IndexerRunner.handlerMessages)).toEqual((
        Some("no way from /2"),
        ["start 2", "from [nowhere] to /2", "start 3", "from [/2] to /2/3"],
      ))
    },
  )

  scenario(
    ~name="row-reads-filter",
    // Every event moves a seat between two rows, takes one away or puts it back.
    ~handler=`
  const seat = "seat" + (block % 5);
  const own = { id: "own", row: block % 2 };
  context.Seat.set(own);
  const seats = await context.Seat.getWhere({ row: { _eq: block % 2 } });
  const front = await context.Seat.getWhere({ row: { _lt: 1 } });
  const names = (seats: { id: string }[]) => seats.map(({ id }) => id).sort().join();
  context.log.info(block + ": " + names(seats) + " / " + names(front));
  if (seats.length > 3) context.Seat.deleteUnsafe(seat);
  else context.Seat.set({ id: seat, row: (block >> 1) % 2 });
  context.Seat.deleteUnsafe("own");`,
  )->Scenario.it(
    "find the rows that match as the events before left them, over a restart",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4, 5, 6, 7])
      await indexer.getBatchWritePromise()
      await indexer.stop()
      let indexer = await indexer.restart()
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=101, ~blocks=[108, 109, 110, 111])
      await indexer.getBatchWritePromise()
      t.expect(indexer->IndexerRunner.handlerMessages).toEqual([
        "2: own / own",
        "3: own,seat2 / ",
        "4: own / own",
        "5: own,seat2,seat3 / seat4",
        "6: own,seat0,seat4 / own,seat0,seat4",
        "7: own,seat1,seat2,seat3 / seat0,seat4",
        "108: own,seat0,seat4 / own,seat0,seat4",
        "109: own,seat1 / seat0,seat3,seat4",
        "110: own,seat0,seat3,seat4 / own,seat0,seat3,seat4",
        "111: own,seat1 / seat3,seat4",
      ])
    },
  )

  let refusal = Scenario.captureRefusal()
  // JavaScript has one version of each row at hand, and a run of an event again puts back those
  // it leaves. A new event that started on them would run again too, and put back rows as well,
  // for each of the events after it. Here the second event goes on once a thousand later ones ran,
  // each of which read what the one before it left. The first is at the front until the last ran.
  scenario(
    ~name="row-reads-of-a-row-put-back",
    ~effects=`
const wait = (Promise as any).withResolvers();
const thousandRan = (Promise as any).withResolvers();
const started = new Set<number>();
shared.startedOnOlderRow = [];`,
    ~handler=`
  const number = (block - 1) * 100 + event.logIndex;
  const isFirstRun = !started.has(number);
  started.add(number);
  if (number === 0) return void (await wait.promise);
  if (number === 1) await thousandRan.promise;
  else {
    const seat = await context.Seat.getOrCreate({ id: "seat", row: 1 });
    if (isFirstRun && seat.row !== number - 1) shared.startedOnOlderRow.push(number);
  }
  context.Seat.set({ id: "seat", row: number });
  if (number === 1_000) setImmediate(thousandRan.resolve);
  if (number === 3_999) wait.resolve();`,
  )->Scenario.it(
    "start no new event on a row an earlier one put back",
    ~sources=[{chain: 1}],
    // Real time: a handler goes on in between the others.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      await answerThousands(~indexer, ~source=source(1))
      let seats: array<{"id": string, "row": int}> = await indexer.query("Seat")
      t.expect((startedOnOlderRow, seats)).toEqual(([], [{"id": "seat", "row": 3_999}]))
    },
  )

  // While one event in ten waits for something of its own, later ones change the row it reads then.
  // The one at the front may run a third time where the loop goes back to handling in order, which
  // it does a few times on a busy machine.
  scenario(
    ~name="row-reads-after-a-wait-of-its-own",
    ~effects=`
const runsOf = new Map<number, number>();
shared.eventsThatRanMoreThanTwice = 0;`,
    ~handler=`
  const number = (block - 1) * 100 + event.logIndex;
  if (number % 10 === 0) {
    const runs = (runsOf.get(number) ?? 0) + 1;
    runsOf.set(number, runs);
    if (runs === 3) shared.eventsThatRanMoreThanTwice++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  const seat = await context.Seat.getOrCreate({ id: "seat", row: 0 });
  context.Seat.set({ ...seat, row: seat.row + 1 });`,
  )->Scenario.it(
    "happen at most twice for nearly every event that waits for something of its own before it reads",
    ~sources=[{chain: 1}],
    // Real time: handlers go on in between others.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      await answerThousands(~indexer, ~source=source(1))
      let seats: array<{"id": string, "row": int}> = await indexer.query("Seat")
      t.expect((eventsThatRanMoreThanTwice < 20, seats)).toEqual((
        true,
        [{"id": "seat", "row": 4_000}],
      ))
    },
  )

  // The third event waits for something of its own while later ones leave the row it leaves then,
  // which nobody reads. Those before it wait for an effect until the last ran, so nothing but that
  // is news to Rust.
  scenario(
    ~name="row-reads-put-back-by-a-first-run",
    ~effects=`
const wait = (Promise as any).withResolvers();
const thousandRan = (Promise as any).withResolvers();
const ofLast = createEffect(
  { name: "ofLast", input: S.number, output: S.number, rateLimit: false },
  async ({ input }) => {
    await wait.promise;
    return input;
  }
);`,
    ~handler=`
  const number = (block - 1) * 100 + event.logIndex;
  if (number < 2) await context.effect(ofLast, number);
  if (number === 2) await thousandRan.promise;
  context.Seat.set({ id: "seat", row: number });
  if (number === 2) shared.startedAsItWrote = shared.lastStarted;
  shared.lastStarted = number;
  // For Rust to hear of the row, and answer, before a thousand of them ran.
  for (const start = performance.now(); performance.now() - start < 0.02; );
  if (number === 1_000) setImmediate(thousandRan.resolve);
  if (number === 3_999) wait.resolve();`,
  )->Scenario.it(
    "go on starting events after one put back a row in its first run",
    ~sources=[{chain: 1}],
    // Real time: a handler goes on in between the others.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      await answerThousands(~indexer, ~source=source(1))
      let seats: array<{"id": string, "row": int}> = await indexer.query("Seat")
      t.expect((startedAsItWrote >= 1_000 && startedAsItWrote < 3_999, seats)).toEqual((
        true,
        [{"id": "seat", "row": 3_999}],
      ))
    },
  )

  // The first event is at the front until the others ran. The second leaves a row that matches
  // what it filters by itself, and the third filters by the same once the second is over.
  scenario(
    ~name="row-reads-of-own-match",
    ~handler=`
  const readOneAfterAnother = async (count: number) => {
    for (let at = 0; at < count; at++) await context.Seat.getWhere({ row: { _eq: 100 * block + at } });
  };
  if (block === 2) await readOneAfterAnother(12);
  if (block === 3) {
    await context.Seat.getWhere({ row: { _gte: 0 } });
    context.Seat.set({ id: "a", row: 1 });
  }
  if (block === 4) {
    await readOneAfterAnother(5);
    const seats = await context.Seat.getWhere({ row: { _gte: 0 } });
    context.Step.set({ id: "found", path: seats.map(({ id }) => id).join() });
  }`,
  )->Scenario.it(
    "find a row that an event before left and filtered by the same way",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4])
      await indexer.getBatchWritePromise()
      let steps: array<{"id": string, "path": string}> = await indexer.query("Step")
      t.expect(steps).toEqual([{"id": "found", "path": "a"}])
    },
  )

  // The promise is of a run that asked storage for the row. Rust lets go of all rows between
  // events.
  scenario(
    ~name="row-reads-of-a-kept-promise",
    ~handler=`
  if (block === 2) return context.Step.set({ id: "stored", path: "" });
  shared.keptStep ??= context.Step.getOrCreate({ id: "kept", path: "made anew" });
  await shared.keptStep;
  await Promise.all(Array.from({ length: 30 }, (_, at) => context.Step.get(block + "-" + at)));
  context.log.info(block + ": " + (await context.Step.get("kept"))?.path);
  context.Step.deleteUnsafe("kept");`,
  )->Scenario.it(
    "make the row again for each event that awaits a promise another one kept",
    ~sources=[{chain: 1}],
    ~inMemoryObjectsTarget=10,
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2])
      await indexer.getBatchWritePromise()
      let indexer = await indexer.restart()
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=101, ~blocks=[102, 103, 104])
      await indexer.getBatchWritePromise()
      await answerBlocks(~source=chain => source(chain), ~from=201, ~blocks=[202, 203])
      await indexer.getBatchWritePromise()
      t.expect(indexer->IndexerRunner.handlerMessages).toEqual(
        [102, 103, 104, 202, 203]->Array.map(block => `${block->Int.toString}: made anew`),
      )
    },
  )

  // The first event creates the row the second reads once that ran, and left a row no store takes.
  // Of the events that come later, 5,000 may start before Rust hears of any.
  scenario(
    ~name="row-reads-refused-early",
    ~effects=`
shared.createsRow = (Promise as any).withResolvers();
shared.runsCount = 0;`,
    ~handler=`
  if (block === 2) {
    await shared.createsRow.promise;
    context.Seat.set({ id: "first", row: 1 });
  } else if (block === 3) {
    const first = await context.Seat.get("first");
    context.Seat.set({ id: "second", row: first?.row as number });
  } else {
    shared.runsCount++;
    context.Seat.set({ id: "seat" + block + "-" + event.logIndex, row: 1 });
  }`,
  )->Scenario.it(
    "go on in order after one left a row no store takes",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let earlyRuns = async () =>
        switch await indexer.metric("envio_preload_handler_total") {
        | [{value}] => value->Int.fromString->Option.getOrThrow
        | _ => 0
        }
      source(1).resolveGetHeightOrThrow(1_000)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3])
      await indexer.advanceTime(0)
      createRow()
      await indexer.getBatchWritePromise()
      let before = await earlyRuns()
      await source(1).expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: Array.fromInitializer(
              ~length=7_000,
              (at): ScriptedSource.itemMock => {
                event: "Token.Transfer",
                blockNumber: 101 + at / 100,
                logIndex: mod(at, 100),
              },
            ),
            latestFetchedBlockNumber: 200,
          }),
        },
      ])
      await indexer->waitForBlock(200)
      let isMostEarly = (await earlyRuns()) - before > 5_100
      let seats: array<{"id": string}> = await indexer.query("Seat")
      t.expect((seats->Array.length, runsCount, isMostEarly)).toEqual((7_002, 7_000, false))
    },
  )

  scenario(
    ~name="row-reads-refused",
    ~handler=followsPath ++ `
  if (block === 3) context.Step.set({ id: "odd", path: Symbol("odd") as any });`,
  )->Scenario.it(
    "stop the indexer at a row no store takes, though later events ran with it",
    ~sources=[{chain: 1}],
    ~onError=refusal.onError,
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4])
      let error = await refusal.awaitStorageError()
      t.expect((
        error->Option.map(((message, _)) => message),
        indexer->IndexerRunner.handlerMessages,
      )).toEqual((
        Some(
          IndexerRunner.selectedBackend === #clickhouse
            ? `Failed to convert items for ClickHouse table "envio_history_Step"`
            : `Failed to insert items into table "Step"`,
        ),
        ["start 2", "from [nowhere] to /2", "start 3", "from [/2] to /2/3"],
      ))
    },
  )

  // The first run of each goes on once later events ran, which read what it is yet to write. They
  // leave out a required field then, as a handler does that takes a row for granted.
  scenario(
    ~name="row-reads-too-early-for-a-required-field",
    ~effects=`
const thousandRan = (Promise as any).withResolvers();
const runsOf = new Map<number, number>();
shared.lastEventsThatRanAgain = [];`,
    ~handler=`
  const number = (block - 1) * 100 + event.logIndex;
  runsOf.set(number, (runsOf.get(number) ?? 0) + 1);
  if (number >= 3_000 && runsOf.get(number) !== 1) shared.lastEventsThatRanAgain.push(number);
  if (number === 0) {
    await thousandRan.promise;
    return context.Step.set({ id: "pool", path: "token" });
  }
  if (number === 1_000) setImmediate(thousandRan.resolve);
  const pool = await context.Step.get("pool");
  const seat = await context.Seat.getOrCreate({ id: "seat", row: 0 });
  context.Seat.set({ id: "seat", row: seat.row + 1 });
  context.Step.set({ id: "swap" + (number % 3), path: pool?.path as string });`,
  )->Scenario.it(
    "store no row an early run left invalid, and run once from then on",
    ~sources=[{chain: 1}],
    // Real time: a handler goes on in between the others.
    ~virtualTime=false,
    async (~t, ~indexer, ~source) => {
      await answerThousands(~indexer, ~source=source(1))
      let seats: array<{"id": string, "row": int}> = await indexer.query("Seat")
      let steps: array<{"id": string, "path": string}> = await indexer.query("Step")
      t.expect((
        lastEventsThatRanAgain,
        seats,
        steps->Array.map(step => step["id"] ++ "=" ++ step["path"])->Array.toSorted(String.compare),
      )).toEqual((
        [],
        [{"id": "seat", "row": 3_999}],
        ["pool=token", "swap0=token", "swap1=token", "swap2=token"],
      ))
    },
  )

  let momentaryFailures: array<ErrorHandling.t> = []
  scenario(
    ~name="row-reads-that-fail-ahead",
    ~effects=`
const failed = new Set<number>();
const lastFailed = (Promise as any).withResolvers();
// Fails once, like a request of the handler that is refused for a moment.
const failAtFirst = (block: number) => {
  if (failed.has(block)) return;
  failed.add(block);
  if (block === 5) lastFailed.resolve();
  throw new Error("no connection");
};`,
    ~handler=`
  if (block === 2) await lastFailed.promise;
  if (block === 3) failAtFirst(block);
  const last = await context.Step.getOrCreate({ id: "last", path: "" });
  if (block > 3) failAtFirst(block);
  context.log.info("from " + last.path);
  context.Step.set({ id: "last", path: last.path + "/" + block });`,
  )->Scenario.it(
    "go on where only a run ahead of the turn fails",
    ~sources=[{chain: 1}],
    ~onError=error => momentaryFailures->Array.push(error)->ignore,
    async (~t, ~indexer, ~source) => {
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2, 3, 4, 5])
      await indexer.advanceTime(1_000)
      let steps: array<{"id": string, "path": string}> = await indexer.query("Step")
      t.expect((momentaryFailures, indexer->IndexerRunner.handlerMessages, steps)).toEqual((
        [],
        ["from ", "from /2", "from /2/3", "from /2/3/4"],
        [{"id": "last", "path": "/2/3/4/5"}],
      ))
    },
  )

  let stuck = scenario(
    ~name="row-reads-stuck",
    ~handler=`
  if (block < 100) return context.Step.set({ id: "last", path: "seed" });
  const last = await context.Step.getOrThrow("last");
  console.log(block + " before the wait, after " + last.path);
  await shared.stuckHandlersGates[block];
  console.log(block + " after the wait");
  const other = await context.Step.get("only storage knows of " + block);
  console.log(block + " found " + other?.path);
  context.Step.set({ id: "last", path: last.path + "/" + block });`,
  )
  // Each block's handler waits until let go. Only storage has the row they start with.
  let startStuckHandlers = async (
    ~indexer: IndexerRunner.t,
    ~source: int => ScriptedSource.t,
    ~blocks,
  ) => {
    let letGoOf: array<int> => int => unit = %raw(`(blocks) => {
      const gates = new Map(blocks.map((block) => [block, Promise.withResolvers()]));
      globalThis.stuckHandlersGates = Object.fromEntries([...gates].map(([block, { promise }]) => [block, promise]));
      return (block) => gates.get(block).resolve();
    }`)
    let letGoOf = letGoOf(blocks)
    source(1).resolveGetHeightOrThrow(300)
    await answerBlocks(~source, ~from=1, ~blocks=[2])
    await indexer.getBatchWritePromise()
    let indexer = await indexer.restart()
    source(1).resolveGetHeightOrThrow(300)
    await answerBlocks(~source, ~from=101, ~blocks)
    (indexer, letGoOf)
  }

  stuck->Scenario.it(
    "print after 5 seconds where they are stuck, each line once",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let (indexer, letGoOf) = await startStuckHandlers(
        ~indexer,
        ~source=chain => source(chain),
        ~blocks=[102],
      )
      await indexer.advanceTime(4_999)
      let early = indexer->IndexerRunner.handlerMessages
      await indexer.advanceTime(1)
      let stuck = indexer->IndexerRunner.handlerMessages
      letGoOf(102)
      await indexer.getBatchWritePromise()
      t.expect((early, stuck, indexer->IndexerRunner.handlerMessages)).toEqual((
        [],
        ["102 before the wait, after seed"],
        ["102 before the wait, after seed", "102 after the wait", "102 found undefined"],
      ))
    },
  )

  stuck->Scenario.it("print nothing once the indexer stopped", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let (indexer, _) = await startStuckHandlers(
      ~indexer,
      ~source=chain => source(chain),
      ~blocks=[102],
    )
    await indexer.advanceTime(4_999)
    await indexer.stop()
    await indexer.advanceTime(1)
    t.expect(indexer->IndexerRunner.handlerMessages).toEqual([])
  })

  // The second starts on the row as it was before the first.
  stuck->Scenario.it(
    "print where they are stuck with the rows of their turn",
    ~sources=[{chain: 1}],
    async (~t, ~indexer, ~source) => {
      let (indexer, letGoOf) = await startStuckHandlers(
        ~indexer,
        ~source=chain => source(chain),
        ~blocks=[102, 103],
      )
      await indexer.advanceTime(0)
      letGoOf(102)
      await indexer.advanceTime(5_000)
      let stuck = indexer->IndexerRunner.handlerMessages
      letGoOf(103)
      await indexer.getBatchWritePromise()
      let expected = [
        "102 before the wait, after seed",
        "102 after the wait",
        "102 found undefined",
        "103 before the wait, after seed/102",
        "103 after the wait",
        "103 found undefined",
      ]
      t.expect((stuck, indexer->IndexerRunner.handlerMessages)).toEqual((
        expected->Array.slice(~start=0, ~end=4),
        expected,
      ))
    },
  )
})

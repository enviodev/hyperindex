open Vitest

// Handlers that ask for nothing but rows: Rust plans their runs, for many events
// before their turn. What a user sees is that of the one run that counts.
let scenario = (~name, ~handler) =>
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
import { indexer } from "envio";

const shared = globalThis as any;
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

let handlerMessages = (indexer: IndexerRunner.t) =>
  indexer.allLogsAsJson()->Array.filterMap(line =>
    switch (line->Dict.get("level"), line->Dict.get("msg")) {
    | (Some(String("uinfo")), Some(String(message))) => Some(message)
    | _ => None
    }
  )

// Each event names the rows it reads by what the ones before it wrote.
let followsPath = `
  context.log.info("start " + block);
  const last = await context.Step.getOrCreate({ id: "last", path: "" });
  const before = await context.Step.get("at" + last.path);
  const path = last.path + "/" + block;
  console.log("from [" + (before?.path ?? "nowhere") + "] to " + path);
  context.Step.set({ id: "last", path });
  context.Step.set({ id: "at" + path, path });`

describe("Handlers that ask for nothing but rows", () => {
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
      let first = indexer->handlerMessages
      await indexer.stop()
      let indexer = await indexer.restart()
      source(1).resolveGetHeightOrThrow(300)
      await answerBlocks(~source=chain => source(chain), ~from=101, ~blocks=[102, 103])
      await indexer.getBatchWritePromise()
      let steps: array<{"id": string, "path": string}> = await indexer.query("Step")
      t.expect((
        first,
        indexer->handlerMessages->Array.slice(~start=first->Array.length),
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
      t.expect((reason, indexer->handlerMessages)).toEqual((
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
      t.expect(indexer->handlerMessages).toEqual([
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
      t.expect((error->Option.map(((message, _)) => message), indexer->handlerMessages)).toEqual((
        Some(`Failed to insert items into table "Step"`),
        ["start 2", "from [nowhere] to /2", "start 3", "from [/2] to /2/3"],
      ))
    },
  )

  scenario(
    ~name="row-reads-stuck",
    ~handler=`
  console.log("before the wait");
  await shared.plannedRunsGate;
  console.log("after the wait");`,
  )->Scenario.it("print after 5 seconds where they are stuck", ~sources=[{chain: 1}], async (
    ~t,
    ~indexer,
    ~source,
  ) => {
    let release: unit => unit = %raw(`(() => {
        let release;
        globalThis.plannedRunsGate = new Promise((resolve) => (release = resolve));
        return release;
      })()`)
    source(1).resolveGetHeightOrThrow(300)
    await answerBlocks(~source=chain => source(chain), ~from=1, ~blocks=[2])
    await indexer.advanceTime(4_999)
    let early = indexer->handlerMessages
    await indexer.advanceTime(1)
    let stuck = indexer->handlerMessages
    release()
    await indexer.getBatchWritePromise()
    t.expect((early, stuck, indexer->handlerMessages)).toEqual((
      [],
      ["before the wait"],
      ["before the wait", "after the wait"],
    ))
  })
})

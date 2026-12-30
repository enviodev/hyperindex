open Vitest

// `indexer.onRollback` runs once for each chain a rollback moved, first in the
// batch that carries the rollback, before that batch's onEvent.
// Its reads see the rolled-back state although the rollback isn't written yet.

let registryYaml = `
  - name: Registry
    events:
      - event: Set(string id, uint256 value)
      - event: Remove(string id)
`

let chainYaml = (~id) =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc${id->Int.toString}.example.test
      for: sync
    start_block: 1
    max_reorg_depth: 199
    contracts:
      - name: Registry
        address: "0x0000000000000000000000000000000000000001"
`

let handlers = `
import { indexer, createEffect, S } from "envio";

const log = () => ((globalThis as unknown as { onRollbackLog: unknown[] }).onRollbackLog ??= []);

const describeRollback = createEffect(
  { name: "describeRollback", input: S.string, output: S.string, cache: true, rateLimit: false },
  async ({ input }) => "rolled back to " + input,
);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Pool.set({ id: event.params.id, value: event.params.value });
  if (!context.isPreload) {
    log().push("onEvent " + event.params.id + "=" + event.params.value + " at block " + event.block.number);
  }
});

indexer.onEvent({ contract: "Registry", event: "Remove" }, async ({ event, context }) => {
  context.Pool.deleteUnsafe(event.params.id);
});

indexer.onRollback(async ({ rollback, context }) => {
  context.log.info("rollback seen");
  console.count("rollbacks");
  const poolIds = [...rollback.changedEntityIds.Pool].sort();
  const pools = await Promise.all(
    poolIds.map(async (poolId) => {
      const pool = await context.Pool.get(poolId);
      return [poolId, pool === undefined ? null : pool.value.toString()];
    }),
  );
  const poolsWithValueOne = (await context.Pool.getWhere({ value: { _eq: 1n } }))
    .map((pool) => pool.id)
    .sort();
  await context.effect(describeRollback, rollback.progressBlockAfter.number.toString());
  if (context.isPreload) return;
  log().push({
    chainId: context.chain.id,
    isPreload: context.isPreload,
    progressBlockBefore: rollback.progressBlockBefore,
    progressBlockAfter: rollback.progressBlockAfter,
    pools,
    poolsWithValueOne,
  });
});
`

let singleChainScenario = Scenario.make(
  ~configYaml=`
name: on-rollback
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema=`
type Pool {
  id: ID!
  value: BigInt! @index
}
`,
  ~handlers,
)

// A cross-chain entity makes a reorg on one chain take every chain back.
let twoChainScenario = Scenario.make(
  ~supervised=false,
  ~configYaml=`
name: on-rollback-two-chains
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}${chainYaml(~id=10)}`,
  ~schema=`
type Pool {
  id: ID!
  value: BigInt!
}

type TokenPrice @crossChain {
  id: ID!
  value: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

const log = () => ((globalThis as unknown as { onRollbackLog: unknown[] }).onRollbackLog ??= []);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Pool.set({ id: event.params.id, value: event.params.value });
  context.TokenPrice.set({ id: "ETH", value: event.params.value });
});

const running = new Set<number>();
indexer.onRollback(async ({ rollback, context }) => {
  if (!context.isPreload) {
    running.add(context.chain.id);
    await new Promise((resolve) => setImmediate(resolve));
    log().push({
      chainId: context.chain.id,
      runningTogether: [...running].sort(),
      progressBlockBefore: rollback.progressBlockBefore,
      progressBlockAfter: rollback.progressBlockAfter,
      changedEntityIds: rollback.changedEntityIds,
    });
  }
});
`,
)

// Neither handler waits, so each runs once.
let orderScenario = Scenario.make(
  ~configYaml=`
name: on-rollback-order
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema=`
type Pool {
  id: ID!
  value: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

const log = () => ((globalThis as unknown as { onRollbackLog: unknown[] }).onRollbackLog ??= []);

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  log().push("onEvent");
  context.Pool.set({ id: event.params.id, value: event.params.value });
});

indexer.onEvent({ contract: "Registry", event: "Remove" }, async ({ event, context }) => {
  context.Pool.deleteUnsafe(event.params.id);
});

indexer.onRollback(async () => {
  log().push("first starts");
  await new Promise((resolve) => setImmediate(resolve));
  log().push("first ends");
});

indexer.onRollback(async () => {
  log().push("second");
});
`,
)

let refusedWriteScenario = Scenario.make(
  ~configYaml=`
name: on-rollback-refused-write
rollback_on_reorg: true
disable_default_cross_chain: true
contracts:${registryYaml}chains:${chainYaml(~id=1)}`,
  ~schema=`
type Pool {
  id: ID!
  value: BigInt!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Registry", event: "Set" }, async ({ event, context }) => {
  context.Pool.set({ id: event.params.id, value: event.params.value });
});

indexer.onRollback(async ({ context }) => {
  // @ts-expect-error onRollback can't change entities
  context.Pool.set({ id: "a", value: 0n });
});
`,
)

let resetLog: unit => unit = %raw(`() => { globalThis.onRollbackLog = []; }`)
let readLog: unit => array<
  JSON.t,
> = %raw(`() => JSON.parse(JSON.stringify(globalThis.onRollbackLog))`)

external toUnknown: 'a => unknown = "%identity"

let set = (~block, ~id, ~value): ScriptedSource.itemMock => {
  event: "Registry.Set",
  blockNumber: block,
  logIndex: 0,
  params: dict{"id": id->toUnknown, "value": value->toUnknown},
}

let remove = (~block, ~id): ScriptedSource.itemMock => {
  event: "Registry.Remove",
  blockNumber: block,
  logIndex: 0,
  params: dict{"id": id->toUnknown},
}

let methods: array<ScriptedSource.method> = [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]

// Indexes up to block 300 of a 300 block chain: `a` and `d` below the reorg
// threshold, then inside it an update of `a`, a create of `b` and a delete of
// `d`, which a rollback to block 101 takes back.
let indexToHead = async (~indexer: IndexerRunner.t, ~source: ScriptedSource.t) => {
  source.resolveGetHeightOrThrow(300)
  await source.expectItemsQueries([
    {
      fromBlock: 1,
      toBlock: Bounded(100),
      reply: Respond({
        items: [set(~block=50, ~id="a", ~value=1n), set(~block=60, ~id="d", ~value=1n)],
      }),
    },
  ])
  await indexer.getBatchWritePromise()
  await source.expectItemsQueries([
    {
      fromBlock: 101,
      reply: Respond({
        items: [
          set(~block=200, ~id="a", ~value=2n),
          set(~block=210, ~id="b", ~value=1n),
          remove(~block=220, ~id="d"),
        ],
        latestFetchedBlockNumber: 300,
      }),
    },
  ])
  await indexer.getBatchWritePromise()
}

// The run of the handler for the rollback from block 300 to block 101, then the
// onEvent of the batch it ran in. Its first runs, which
// find out what it reads, log nothing.
let rolledBackTo101AndRefetched = [
  {
    "chainId": 1,
    "isPreload": false,
    "progressBlockBefore": {"number": 300},
    "progressBlockAfter": {"number": 101},
    "pools": [("a", Nullable.make("1")), ("b", Nullable.null), ("d", Nullable.make("1"))],
    "poolsWithValueOne": ["a", "d"],
  }->toUnknown,
  "onEvent a=3 at block 150"->toUnknown,
]

describe("indexer.onRollback", () => {
  singleChainScenario->Scenario.it(
    "runs per moved chain before the batch's onEvent, reading the rolled-back state",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexToHead(~indexer, ~source)
      resetLog()

      // Block 101, the first of the threshold, is the last the rollback keeps.
      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[set(~block=150, ~id="a", ~value=3n)],
      )
      // A later batch reports the rollback no more.
      source.resolveGetHeightOrThrow(302)
      await source.expectItemsQueries([
        {
          fromBlock: 302,
          reply: Respond({
            items: [set(~block=302, ~id="c", ~value=1n)],
            latestFetchedBlockNumber: 302,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      t.expect((
        readLog()->(Utils.magic: array<JSON.t> => array<unknown>),
        await indexer.queryEffectCache(
          {"name": "describeRollback"}->(
            Utils.magic: {"name": string} => Envio.effect<string, string>
          ),
          ~scope=Chain(1->ChainId.fromInt),
        ),
        // Written before the handler waits, and still once.
        indexer.allLogsAsJson()
        ->Array.filterMap(line => line->Dict.get("msg"))
        ->Array.filter(
          msg =>
            [
              JSON.String("rollback seen"),
              String("rollbacks: 1"),
              String("rollbacks: 2"),
            ]->Array.includes(msg),
        ),
      )).toEqual((
        rolledBackTo101AndRefetched->Array.concat(["onEvent c=1 at block 302"->toUnknown]),
        [{"id": `"101"`, "output": "rolled back to 101"->JSON.String}],
        [JSON.String("rollback seen"), JSON.String("rollbacks: 1")],
      ))
    },
  )

  orderScenario->Scenario.it(
    "runs a chain's handlers one after another, then the batch's onEvent",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexToHead(~indexer, ~source)
      resetLog()

      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[set(~block=150, ~id="a", ~value=3n)],
      )
      await indexer.getBatchWritePromise()

      t.expect(readLog()->(Utils.magic: array<JSON.t> => array<string>)).toEqual([
        "first starts",
        "first ends",
        "second",
        "onEvent",
      ])
    },
  )

  singleChainScenario->Scenario.it(
    "leaves the history of each block of the batch it runs in",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexToHead(~indexer, ~source)

      await Scenario.reorgAbove(
        ~indexer,
        ~source,
        ~head=300,
        ~validUpTo=101,
        ~refetched=[
          set(~block=150, ~id="a", ~value=3n),
          set(~block=160, ~id="a", ~value=4n),
          set(~block=170, ~id="a", ~value=5n),
        ],
      )
      await indexer.getBatchWritePromise()

      let history: array<
        HistoryRow.t<{
          "id": string,
          "value": bigint,
        }>,
      > = await indexer.queryHistory("Pool")
      t.expect(
        history->Array.map(
          row =>
            switch row {
            | Set({entity}) => (entity["id"], Some(entity["value"]))
            | Delete({entityId}) => (entityId->EntityId.unsafeToAny, None)
            },
        ),
      ).toEqual(
        switch IndexerRunner.selectedBackend {
        // It keeps what the rollback took back, followed by what undid that.
        | #clickhouse => [
            ("a", Some(1n)),
            ("a", Some(2n)),
            ("a", Some(1n)),
            ("a", Some(3n)),
            ("a", Some(4n)),
            ("a", Some(5n)),
            ("b", Some(1n)),
            ("b", None),
            ("d", Some(1n)),
            ("d", None),
            ("d", Some(1n)),
          ]
        | _ => [("a", Some(1n)), ("a", Some(3n)), ("a", Some(4n)), ("a", Some(5n)), ("d", Some(1n))]
        },
      )
    },
  )

  singleChainScenario->Scenario.it(
    "reports two rollbacks before a batch as one, from where the first found the chain",
    ~sources=[{chain: 1, methods}],
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      await indexToHead(~indexer, ~source)
      resetLog()

      // The first rollback keeps block 220. Its refetch stays unanswered, so no
      // batch runs before the second.
      source.resolveGetHeightOrThrow(301)
      source.reorg(~fromBlock=221)
      await source.expectItemsQueries([
        {
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
          }),
        },
      ])
      await Scenario.driveRollback(~indexer, ~source, ~head=220)

      // The refetch finds block 220 reorged too.
      source.reorg(~fromBlock=102)
      await source.expectItemsQueries([
        {
          fromBlock: 221,
          reply: Respond({
            items: [],
            latestFetchedBlockNumber: 301,
          }),
        },
      ])
      await Scenario.driveRollback(
        ~indexer,
        ~source,
        ~refetched=[set(~block=150, ~id="a", ~value=3n)],
      )
      await indexer.waitUntilIdle()

      t.expect((
        (indexer.snapshot()->IndexerRunner.reported).rollbackCount,
        readLog()->(Utils.magic: array<JSON.t> => array<unknown>),
      )).toEqual((2, rolledBackTo101AndRefetched))
    },
  )

  twoChainScenario->Scenario.it(
    "runs for every chain the rollback moved, each with its own and every cross-chain change",
    ~sources=[{chain: 1, methods}, {chain: 10, methods}],
    ~reorgThresholdReadyTolerance=0,
    async (~t, ~indexer, ~source) => {
      let source1 = source(1)
      let source10 = source(10)
      let _ = await Promise.all2((
        Scenario.enterReorgThreshold(~indexer, ~source=source1),
        Scenario.enterReorgThreshold(~indexer, ~source=source10),
      ))
      // Chain 1 leads (the progress tie breaks by ascending chain id), so its
      // query is the one holding the fetch budget.
      await source1.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=101, ~id="y", ~value=1n)],
            latestFetchedBlockNumber: 101,
          }),
        },
      ])
      await source10.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=101, ~id="x", ~value=1n)],
            latestFetchedBlockNumber: 101,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source10.expectItemsQueries([
        {
          fromBlock: 102,
          reply: Respond({
            items: [set(~block=102, ~id="x", ~value=2n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      await source1.expectItemsQueries([
        {
          fromBlock: 102,
          reply: Respond({
            items: [set(~block=102, ~id="y", ~value=2n)],
            latestFetchedBlockNumber: 102,
          }),
        },
      ])
      await indexer.getBatchWritePromise()
      resetLog()

      // Chain 10 reorgs above block 101; the rollback voids chain 1's queries.
      source1.dropPendingCalls()
      let reorgsBefore = source10.reorgCallCount()
      source10.reorg(~fromBlock=102)
      await source10.expectItemsQueries([
        {
          coversBlock: 103,
          reply: Respond({
            items: [],
          }),
        },
        {partitionId: "0", reply: LeavePending},
      ])
      await Scenario.waitUntil(
        () => source10.reorgCallCount() > reorgsBefore,
        ~message="the rollback's depth search to start",
      )
      await source10.expectBlockHashLookup({fromBlock: 101, toBlock: 101})
      await indexer.getRollbackReadyPromise()
      await source1.expectItemsQueries([
        {
          coversBlock: 102,
          reply: Respond({items: [], latestFetchedBlockNumber: 102}),
        },
      ])
      await indexer.getBatchWritePromise()

      let rolledBack = (~chainId, ~pool) =>
        {
          "chainId": chainId,
          // One chain's handler waiting holds up no other's.
          "runningTogether": [1, 10],
          "progressBlockBefore": {"number": 102},
          "progressBlockAfter": {"number": 101},
          "changedEntityIds": {"Pool": [pool], "TokenPrice": ["ETH"]},
        }->toUnknown
      t.expect(
        readLog()
        ->(Utils.magic: array<JSON.t> => array<{"chainId": int}>)
        ->Array.toSorted((a, b) => Int.compare(a["chainId"], b["chainId"]))
        ->(Utils.magic: array<{"chainId": int}> => array<unknown>),
      ).toEqual([rolledBack(~chainId=1, ~pool="y"), rolledBack(~chainId=10, ~pool="x")])
    },
  )

  let errors = []
  refusedWriteScenario->Scenario.it(
    "stops the indexer before the rollback is written when the handler writes an entity",
    ~sources=[{chain: 1, methods}],
    ~onError=errHandler =>
      errors
      ->Array.push((
        errHandler.msg,
        (errHandler.exn->Utils.prettifyExn->(Utils.magic: exn => {"message": string}))["message"],
      ))
      ->ignore,
    async (~t, ~indexer, ~source) => {
      let source = source(1)
      source.resolveGetHeightOrThrow(300)
      await source.expectItemsQueries([
        {fromBlock: 1, toBlock: Bounded(100), reply: Respond({items: []})},
      ])
      await indexer.getBatchWritePromise()
      await source.expectItemsQueries([
        {
          fromBlock: 101,
          reply: Respond({
            items: [set(~block=200, ~id="a", ~value=2n)],
            latestFetchedBlockNumber: 300,
          }),
        },
      ])
      await indexer.getBatchWritePromise()

      await Scenario.reorgAbove(~indexer, ~source, ~head=300, ~validUpTo=101)

      t.expect((errors->Array.copy, await indexer.query("Pool"))).toEqual((
        [
          (
            Some(
              "Unexpected error in the onRollback handler for chain 1. Please handle the error to keep the indexer running smoothly.",
            ),
            "context.Pool.set() is unavailable in indexer.onRollback: the rollback already restored the entities. Only read them there, with get, getOrThrow or getWhere.",
          ),
        ],
        // As before the rollback: its diff never got written.
        [{"id": "a", "value": 2n, "chainId": 1}->toUnknown],
      ))
    },
  )
})

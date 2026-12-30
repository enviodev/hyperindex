open Vitest

let handlers = `
import { indexer, createEffect, S } from "envio";

const calls = ((globalThis as unknown as { effectScopes: string[] }).effectScopes = []) as string[];

const perChain = createEffect(
  { name: "perChain", input: S.string, output: S.string, rateLimit: false, crossChain: false },
  async ({ input, context }) => {
    calls.push("perChain " + input + " on " + context.chain.id);
    return input + " of " + context.chain.id;
  },
);
const shared = createEffect(
  { name: "shared", input: S.string, output: S.string, rateLimit: false, crossChain: true },
  async ({ input }) => {
    calls.push("shared " + input);
    return input + " of all";
  },
);
const limited = createEffect(
  {
    name: "limited",
    input: S.string,
    output: S.string,
    rateLimit: { calls: 1, per: "minute" },
    crossChain: false,
  },
  async ({ input, context }) => {
    calls.push("limited " + input + " on " + context.chain.id);
    return input;
  },
);
const nothing = createEffect(
  { name: "nothing", input: S.string, output: S.optional(S.string), rateLimit: false },
  async () => {
    calls.push("nothing");
    return undefined;
  },
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const [own, all, none] = await Promise.all([
    context.effect(perChain, "a"),
    context.effect(shared, "a"),
    context.effect(nothing, "a"),
  ]);
  const { chain } = context;
  context.Result.set({ id: chain.id + "-" + event.block.number, value: [own, all, typeof none].join() });
  await context.effect(limited, "in " + event.block.number);
});
`

let chainYaml = id =>
  `
  - id: ${id->Int.toString}
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Token
        address: "0x0000000000000000000000000000000000000001"`

let scenario = Scenario.make(
  ~configYaml=`
name: effect-scopes
contracts:
  - name: Token
    events:
      - event: Transfer()
chains:${chainYaml(1)}${chainYaml(10)}
`,
  ~schema=`
type Result {
  id: ID!
  value: String!
}
`,
  ~handlers,
)

type result = {id: string, value: string}

let takeCalls: unit => array<string> = %raw(`() => globalThis.effectScopes.splice(0).sort()`)

describe("Effects of several chains", () => {
  scenario->Scenario.it(
    "are called once per chain, or once for all of them, each chain within a rate limit of its own",
    ~sources=[{chain: 1}, {chain: 10}],
    async (~t, ~indexer, ~source) => {
      let deliver = async (chain, ~blocks) => {
        let source = source(chain)
        await Scenario.resolveInitialHeight(~source, ~head=100)
        await source.expectItemsQueries([
          {
            coversBlock: 100,
            reply: Respond({
              items: blocks->Array.map(
                (blockNumber): ScriptedSource.itemMock => {
                  event: "Token.Transfer",
                  blockNumber,
                  logIndex: 0,
                },
              ),
              latestFetchedBlockNumber: 100,
            }),
          },
        ])
      }
      let _ = await Promise.all2((deliver(1, ~blocks=[1, 2]), deliver(10, ~blocks=[1])))
      await indexer.advanceTime(1_000)
      let atOnce = takeCalls()
      await indexer.advanceTime(60_000)
      await indexer.getBatchWritePromise()
      let results: array<result> = await indexer.query("Result")
      t.expect((
        atOnce,
        takeCalls(),
        results
        ->Array.map(({id, value}) => `${id}: ${value}`)
        ->Array.toSorted(String.compare),
      )).toEqual((
        [
          "limited in 1 on 1",
          "limited in 1 on 10",
          "nothing",
          "perChain a on 1",
          "perChain a on 10",
          "shared a",
        ],
        ["limited in 2 on 1"],
        [
          "1-1: a of 1,a of all,undefined",
          "1-2: a of 1,a of all,undefined",
          "10-1: a of 10,a of all,undefined",
        ],
      ))
    },
  )
})

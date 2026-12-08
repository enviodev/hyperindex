open Vitest

// Logs of every param shape, served by a local JSON-RPC provider and decoded
// by the indexer under the events config.yaml declares: what each handler
// reads as `event.params`.

@module("viem")
external encodeAbiParameters: (JSON.t, JSON.t) => string = "encodeAbiParameters"

@module("viem")
external toEventSelector: string => string = "toEventSelector"

@module("viem") external pad: string => string = "pad"

@module("viem") external numberToHex: (bigint, {"size": int}) => string = "numberToHex"

let layoutsAddress = "0x00000000000000000000000000000000000000a1"
let tokenAAddress = "0x00000000000000000000000000000000000000a2"
let tokenBAddress = "0x00000000000000000000000000000000000000a3"
let shapesAddress = "0x00000000000000000000000000000000000000a4"
let fromAddr = "0x000000000000000000000000000000000000aaaa"
let toAddr = "0x000000000000000000000000000000000000bbbb"
let transferSighash = toEventSelector("event Transfer(address, address, uint256)")
let indexedStructHash = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"

let log = (~logIndex, ~address, ~topics, ~data="0x"): ServedEvmChain.log => {
  blockNumber: 1,
  logIndex,
  address,
  topics,
  data,
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18813,
  ~rpcPort=18814,
  ~height=1,
  ~logs=[
    log(
      ~logIndex=0,
      ~address=layoutsAddress,
      ~topics=[transferSighash, fromAddr->pad, toAddr->pad, 42n->numberToHex({"size": 32})],
    ),
    log(
      ~logIndex=1,
      ~address=layoutsAddress,
      ~topics=[transferSighash],
      ~data=encodeAbiParameters(
        %raw(`[{"type":"address"},{"type":"address"},{"type":"uint256"}]`),
        %raw(`["0x000000000000000000000000000000000000aaaa","0x000000000000000000000000000000000000bbbb",42n]`),
      ),
    ),
    log(
      ~logIndex=2,
      ~address=tokenAAddress,
      ~topics=[transferSighash, fromAddr->pad, toAddr->pad],
      ~data=42n->numberToHex({"size": 32}),
    ),
    log(
      ~logIndex=3,
      ~address=tokenBAddress,
      ~topics=[transferSighash, fromAddr->pad, toAddr->pad],
      ~data=42n->numberToHex({"size": 32}),
    ),
    log(~logIndex=4, ~address=shapesAddress, ~topics=[toEventSelector("event Empty()")]),
    log(
      ~logIndex=5,
      ~address=shapesAddress,
      ~topics=[
        toEventSelector(
          "event VehicleCreated(address indexed, address, (address,address,address[],uint256,address))",
        ),
        "0x00000000000000000000000000000000000000aa"->pad,
      ],
      ~data=encodeAbiParameters(
        %raw(`[{"type":"address"},{"type":"tuple","components":[{"type":"address"},{"type":"address"},{"type":"address[]"},{"type":"uint256"},{"type":"address"}]}]`),
        %raw(`["0x0000000000000000000000000000000000000001",["0x0000000000000000000000000000000000000002","0x0000000000000000000000000000000000000003",["0x0000000000000000000000000000000000000004","0x0000000000000000000000000000000000000005"],1000n,"0x0000000000000000000000000000000000000006"]]`),
      ),
    ),
    log(
      ~logIndex=6,
      ~address=shapesAddress,
      ~topics=[
        toEventSelector("event Mixed(int256, uint256, bool, bytes, string, bytes4, address[])"),
      ],
      ~data=encodeAbiParameters(
        %raw(`[{"type":"int256"},{"type":"uint256"},{"type":"bool"},{"type":"bytes"},{"type":"string"},{"type":"bytes4"},{"type":"address[]"}]`),
        %raw(`[-5n, 2n ** 255n, true, "0xdeadbeef", "héllo", "0x01020304", ["0x0000000000000000000000000000000000000abc"]]`),
      ),
    ),
    log(
      ~logIndex=7,
      ~address=shapesAddress,
      ~topics=[toEventSelector("event MixedEvent((string,uint256,address,bool))")],
      ~data=encodeAbiParameters(
        %raw(`[{"type":"tuple","components":[{"type":"string"},{"type":"uint256"},{"type":"address"},{"type":"bool"}]}]`),
        %raw(`[["hi", 42n, "0x0000000000000000000000000000000000000abc", true]]`),
      ),
    ),
    log(
      ~logIndex=8,
      ~address=shapesAddress,
      ~topics=[toEventSelector("event StructEvent((address,uint256) indexed)"), indexedStructHash],
    ),
    log(
      ~logIndex=9,
      ~address=shapesAddress,
      ~topics=[toEventSelector("event Approval(address owner, uint256 value)")],
      ~data=encodeAbiParameters(
        %raw(`[{"type":"address"},{"type":"uint256"}]`),
        %raw(`["0x000000000000000000000000000000000000aaaa",42n]`),
      ),
    ),
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: event-decoding
rollback_on_reorg: false
address_format: lowercase
contracts:
  - name: Layouts
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 indexed value)
        name: TransferAllIndexed
      - event: Transfer(address from, address to, uint256 value)
        name: TransferNoneIndexed
  - name: TokenA
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: TokenB
    events:
      - event: Transfer(address indexed src, address indexed dst, uint256 wad)
  - name: Shapes
    events:
      - event: Empty()
      - event: VehicleCreated(address indexed deployer, address vehicle, (address asset, address poolAddressesProvider, address[] forbiddenAddresses, uint256 initialExpectedSupply, address registry) params)
      - event: Mixed(int256 delta, uint256 big, bool flag, bytes payload, string label, bytes4 id, address[] holders)
      - event: MixedEvent((string label, uint256, address recipient, bool) mixed)
      - event: StructEvent((address owner, uint256 amount) indexed indexedStruct)
      - event: Approval(address owner, uint256 value)
        name: ApprovalRenamed
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[],
      ~rpc=[1],
      ~contracts=`
      - name: Layouts
        address: "${layoutsAddress}"
      - name: TokenA
        address: "${tokenAAddress}"
      - name: TokenB
        address: "${tokenBAddress}"
      - name: Shapes
        address: "${shapesAddress}"`,
    )}
`,
  ~schema=`
type Decoded {
  id: ID!
  read: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

const decoded = (handler: string, event: { logIndex: number; params: unknown }) => ({
  id: \`\${event.logIndex}\`,
  read: JSON.stringify(
    { handler, params: event.params },
    (_, value) => (typeof value === "bigint" ? \`\${value}n\` : value),
  ),
});

indexer.onEvent({ contract: "Layouts", event: "TransferAllIndexed" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Layouts.TransferAllIndexed", event)),
);
indexer.onEvent({ contract: "Layouts", event: "TransferNoneIndexed" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Layouts.TransferNoneIndexed", event)),
);
indexer.onEvent({ contract: "TokenA", event: "Transfer" }, async ({ event, context }) =>
  context.Decoded.set(decoded("TokenA.Transfer", event)),
);
indexer.onEvent({ contract: "TokenB", event: "Transfer" }, async ({ event, context }) =>
  context.Decoded.set(decoded("TokenB.Transfer", event)),
);
indexer.onEvent({ contract: "Shapes", event: "Empty" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.Empty", event)),
);
indexer.onEvent({ contract: "Shapes", event: "VehicleCreated" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.VehicleCreated", event)),
);
indexer.onEvent({ contract: "Shapes", event: "Mixed" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.Mixed", event)),
);
indexer.onEvent({ contract: "Shapes", event: "MixedEvent" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.MixedEvent", event)),
);
indexer.onEvent({ contract: "Shapes", event: "StructEvent" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.StructEvent", event)),
);
indexer.onEvent({ contract: "Shapes", event: "ApprovalRenamed" }, async ({ event, context }) =>
  context.Decoded.set(decoded("Shapes.ApprovalRenamed", event)),
);
`,
)

type decoded = {id: string, read: string}

let decoded = (handler, params) => JSON.parseOrThrow(`{"handler":"${handler}","params":${params}}`)

describe("Events of every param shape, decoded from an RPC provider", () => {
  Async.it("reach their handlers as each event's own named params", async t =>
    await served->ServedEvmChain.run(
      scenario,
      async indexer => {
        let rows: array<decoded> = await indexer.query("Decoded")
        let transfer = `{"from":"${fromAddr}","to":"${toAddr}","value":"42n"}`
        t.expect(
          rows
          ->Array.toSorted(
            (a, b) =>
              Int.compare(
                a.id->Int.fromString->Option.getOrThrow,
                b.id->Int.fromString->Option.getOrThrow,
              ),
          )
          ->Array.map(row => row.read->JSON.parseOrThrow),
        ).toEqual([
          // One signature indexed two ways: routed by how many topics the log
          // carries.
          decoded("Layouts.TransferAllIndexed", transfer),
          decoded("Layouts.TransferNoneIndexed", transfer),
          // One signature on two contracts naming its params differently:
          // decoded under the emitting contract's names.
          decoded("TokenA.Transfer", transfer),
          decoded("TokenB.Transfer", `{"src":"${fromAddr}","dst":"${toAddr}","wad":"42n"}`),
          decoded("Shapes.Empty", `{}`),
          decoded(
            "Shapes.VehicleCreated",
            `{
            "deployer": "0x00000000000000000000000000000000000000aa",
            "vehicle": "0x0000000000000000000000000000000000000001",
            "params": {
              "asset": "0x0000000000000000000000000000000000000002",
              "poolAddressesProvider": "0x0000000000000000000000000000000000000003",
              "forbiddenAddresses": ["0x0000000000000000000000000000000000000004", "0x0000000000000000000000000000000000000005"],
              "initialExpectedSupply": "1000n",
              "registry": "0x0000000000000000000000000000000000000006"
            }
          }`,
          ),
          // Flat params cross as columns, one per param, and nested ones as
          // tapes, so every column kind and a tape share one log here.
          decoded(
            "Shapes.Mixed",
            `{
            "delta": "-5n",
            "big": "57896044618658097711785492504343953926634992332820282019728792003956564819968n",
            "flag": true,
            "payload": "0xdeadbeef",
            "label": "héllo",
            "id": "0x01020304",
            "holders": ["0x0000000000000000000000000000000000000abc"]
          }`,
          ),
          // An unnamed tuple component is keyed by its position.
          decoded(
            "Shapes.MixedEvent",
            `{"mixed":{"label":"hi","1":"42n","recipient":"0x0000000000000000000000000000000000000abc","3":true}}`,
          ),
          // An indexed struct is only its hash on chain.
          decoded("Shapes.StructEvent", `{"indexedStruct":"${indexedStructHash}"}`),
          // https://github.com/enviodev/hyperindex/issues/1285
          // Renamed with `name:`, it is still matched on its on-chain signature.
          decoded("Shapes.ApprovalRenamed", `{"owner":"${fromAddr}","value":"42n"}`),
        ])
      },
    )
  )
})

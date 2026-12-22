open Vitest

// A Solana chain whose HyperSync is unreachable, with an RPC fallback served
// by a local JSON-RPC server. Nothing listens on the HyperSync port, so every
// row comes from the RPC's `getBlock`.
let hyperSyncPort = 18811
let rpcPort = 18812

let program = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s"
let vote = "Vote111111111111111111111111111111111111111"
let payer = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E"
let signature = "5LNnZEyzEz1cxAKqGgjFfQGmS4jTZUhb9CXYF5WWNS3oeKUPx5tBAkj6i2qYJRbF1SKjeUWgTMWLWPrMPHYa5epS"

// The chain skipped slot 12, and slot 14 ends it.
let slots = [
  (10, "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn"),
  (11, "8dhtQ9EWUwgJ539a1fRnpBsYPbVDpEbeBiTvhysAya3G"),
  (13, "DCKRkMLg7iWxWy8nN59Zw3MD3it3PKasv6WmBBPrvL33"),
  (14, "Aar2pvoLwXtJ6hG8E3Wk9Ln5rSgUY7EfamTTAzu4RBFR"),
]

// `data` is base58: "A" is byte 9, the declared discriminator.
let transaction: (~programId: string, ~failed: bool) => JSON.t = %raw(`
  (programId, failed) => ({
    version: 0,
    transaction: {
      signatures: ["5LNnZEyzEz1cxAKqGgjFfQGmS4jTZUhb9CXYF5WWNS3oeKUPx5tBAkj6i2qYJRbF1SKjeUWgTMWLWPrMPHYa5epS"],
      message: {
        accountKeys: ["9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", programId],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        recentBlockhash: "8dhtQ9EWUwgJ539a1fRnpBsYPbVDpEbeBiTvhysAya3G",
        instructions: [{ programIdIndex: 1, accounts: [0], data: "A", stackHeight: 1 }],
      },
    },
    meta: {
      err: failed ? { InstructionError: [0, { Custom: 1 }] } : null,
      fee: 5000,
      computeUnitsConsumed: 100,
      preBalances: [10000, 1],
      postBalances: [5000, 1],
      preTokenBalances: [],
      postTokenBalances: [],
      innerInstructions: [{
        index: 0,
        instructions: [{ programIdIndex: 1, accounts: [], data: "A", stackHeight: 2 }],
      }],
      logMessages: [
        "Program " + programId + " invoke [1]",
        "Program log: outer",
        "Program " + programId + " invoke [2]",
        "Program log: inner",
        "Program " + programId + " success",
        "Program " + programId + " success",
      ],
      loadedAddresses: { writable: [], readonly: [] },
    },
  })
`)

let blockAt = slot =>
  slots
  ->Array.findIndexOpt(((produced, _)) => produced === slot)
  ->Option.map(index => {
    let (_, blockhash) = slots->Array.getUnsafe(index)
    let (parentSlot, previousBlockhash) =
      slots->Array.get(index - 1)->Option.getOr((9, "11111111111111111111111111111111"))
    {
      "blockhash": blockhash,
      "previousBlockhash": previousBlockhash,
      "parentSlot": parentSlot,
      "blockHeight": 1000 + index,
      "blockTime": 1_700_000_000 + slot,
      // HyperSync stores no vote, and counts transaction indexes without them.
      "transactions": [
        transaction(~programId=vote, ~failed=false),
        transaction(~programId=program, ~failed=true),
        transaction(~programId=program, ~failed=false),
      ],
    }
  })

let reply = (~method, ~params) =>
  switch method {
  | "getSlot" => ("result", JSON.Number(14.))
  | "getBlock" =>
    let slot =
      params
      ->JSON.Decode.array
      ->Option.flatMap(params => params->Array.get(0))
      ->Option.flatMap(JSON.Decode.float)
      ->Option.getOrThrow
      ->Float.toInt
    switch blockAt(slot) {
    | Some(block) => ("result", block->(Utils.magic: _ => JSON.t))
    | None => (
        "error",
        {
          "code": -32007,
          "message": `Slot ${slot->Int.toString} was skipped, or missing due to ledger jump to recent snapshot`,
        }->(Utils.magic: _ => JSON.t),
      )
    }
  | _ => (
      "error",
      {"code": -32601, "message": `Method not found: ${method}`}->(Utils.magic: _ => JSON.t),
    )
  }

let _ = RpcE2eChain.serveDuringSuite(() =>
  MockRpcServer.start(~port=rpcPort, ~handler=body => {
    let request = body->JSON.parseOrThrow->JSON.Decode.object->Option.getOrThrow
    let (field, value) = reply(
      ~method=request->Dict.getUnsafe("method")->JSON.Decode.string->Option.getOrThrow,
      ~params=request->Dict.getUnsafe("params"),
    )
    (
      200,
      JSON.Object(
        Dict.fromArray([("jsonrpc", JSON.String("2.0")), ("id", JSON.Number(1.)), (field, value)]),
      )->JSON.stringify,
    )
  })
)

let scenario = Scenario.make(
  ~configYaml=`
name: svm-rpc-fallback
ecosystem: svm
chains:
  - id: solana
    start_slot: 10
    end_slot: 14
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}
    rpc: ${ServedEvmChain.url(rpcPort)}
programs:
  - name: Metadata
    program_id: ${program}
    instructions:
      - name: create
        discriminator: "0x09"
        accounts: [payer]
`,
  ~schema=`
type Seen {
  id: ID!
  payload: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onInstruction(
  {
    program: "Metadata",
    instruction: "create",
    fields: {
      instruction: ["accountArguments", "isInner", "path"],
      transaction: ["transactionIndex", "signature", "feePayer", "fee"],
      accountActivity: ["lamports.pre", "lamports.post"],
      block: ["hash", "time", "height"],
      log: ["kind", "message"],
    },
  },
  async ({ instruction, context }) => {
    const { block, transaction } = instruction;
    context.Seen.set({
      id: \`\${block.slot}-\${transaction.transactionIndex}-\${instruction.path.join(".")}\`,
      payload: [
        block.hash,
        block.time,
        block.height,
        transaction.signature === "${signature}",
        transaction.feePayer,
        transaction.fee,
        instruction.accountArguments.join(),
        instruction.isInner,
        instruction.logs.map((log) => \`\${log.kind}:\${log.message}\`).join(),
        transaction.accountActivities
          .map((row) => \`\${row.address}:\${row.lamports?.pre}>\${row.lamports?.post}\`)
          .join(),
      ].join("|"),
    });
  },
);
`,
)

type seen = {id: string, payload: string}

describe("A Solana chain whose HyperSync is unreachable", () => {
  Async.it("indexes every slot from the RPC fallback's getBlock", async t => {
    let exited = ref(false)
    await scenario->Scenario.run(
      ~yamlSources=true,
      ~sourceTiming={
        newBlockStallTimeout: 1_000,
        newBlockStallTimeoutRealtime: 1_000,
        stalledPollingInterval: 500,
        reducedPollingInterval: 1_000,
        recoveryTimeout: 2_000.,
      },
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        let steps = ref(0)
        while !exited.contents && steps.contents < 60 {
          await indexer.advanceTime(500)
          steps := steps.contents + 1
        }
        let rows: array<seen> = await indexer.query("Seen")
        t.expect((
          exited.contents,
          rows
          ->Array.toSorted((a, b) => String.compare(a.id, b.id))
          ->Array.map(({id, payload}) => (id, payload)),
        )).toEqual((
          true,
          slots->Array.flatMapWithIndex(
            ((slot, hash), index) => {
              let payload = (~accounts, ~isInner, ~log) =>
                `${hash}|${(1_700_000_000 + slot)->Int.toString}|${(1000 + index)
                    ->Int.toString}|true|${payer}|5000|${accounts}|${isInner}|log:${log}|${payer}:10000>5000`
              [
                (
                  `${slot->Int.toString}-1-0`,
                  payload(~accounts=payer, ~isInner="false", ~log="outer"),
                ),
                (
                  `${slot->Int.toString}-1-0.0`,
                  payload(~accounts="", ~isInner="true", ~log="inner"),
                ),
              ]
            },
          ),
        ))
      },
    )
  })
})

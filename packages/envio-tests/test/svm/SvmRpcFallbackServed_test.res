open Vitest

// Solana chains whose HyperSync goes down at the slot before the first one, with
// an RPC fallback served by a local JSON-RPC server. That leaves no history to
// sync, so the RPC takes over and every row comes from its `getBlock`.
let hyperSyncPort = 18783
let rpcPort = 18784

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

let beforeStart = [(9, "7Q9Emr4uHh4YbL2zSPKQSBKZWbTxPuZ1vQyaS6tYKd5m")]

/// Every slot the RPC has a block for, and its hash.
let chain = ref(beforeStart->Array.concat(slots))

/// The head the RPC reports, when it isn't its last block: a head the chain
/// dropped since.
let reportedHead: ref<option<int>> = ref(None)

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
  chain.contents
  ->Array.findIndexOpt(((produced, _)) => produced === slot)
  ->Option.map(index => {
    let (_, blockhash) = chain.contents->Array.getUnsafe(index)
    let (parentSlot, previousBlockhash) =
      chain.contents->Array.get(index - 1)->Option.getOr((8, "11111111111111111111111111111111"))
    {
      "blockhash": blockhash,
      "previousBlockhash": previousBlockhash,
      "parentSlot": parentSlot,
      "blockHeight": 999 + index,
      "blockTime": 1_700_000_000 + slot,
      // HyperSync stores no vote, and counts transaction indexes without them.
      "transactions": [
        transaction(~programId=vote, ~failed=false),
        transaction(~programId=program, ~failed=true),
        transaction(~programId=program, ~failed=false),
      ],
    }
  })

let reply = (~method, ~params) => {
  let slotParam = () =>
    params
    ->JSON.Decode.array
    ->Option.flatMap(params => params->Array.get(0))
    ->Option.flatMap(JSON.Decode.float)
    ->Option.getOrThrow
    ->Float.toInt
  switch method {
  | "getSlot" =>
    let (lastSlot, _) = chain.contents->Array.at(-1)->Option.getOrThrow
    ("result", JSON.Number(reportedHead.contents->Option.getOr(lastSlot)->Int.toFloat))
  | "getBlocksWithLimit" =>
    let from = slotParam()
    (
      "result",
      chain.contents
      ->Array.filterMap(((slot, _)) => slot >= from ? Some(JSON.Number(slot->Int.toFloat)) : None)
      ->Array.slice(~start=0, ~end=1)
      ->JSON.Array,
    )
  | "getBlock" =>
    let slot = slotParam()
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

let hyperSync: ref<option<MockHyperSyncServer.t>> = ref(None)
Async.beforeAll(async () => hyperSync := Some(MockHyperSyncServer.make(~port=hyperSyncPort)))
// Its one height. Every later request gets an EVM reply, which it can't read.
Async.beforeEach(async () =>
  hyperSync.contents
  ->Option.getOrThrow
  ->MockHyperSyncServer.pushHeightReply({status: 200, body: "9"})
)
Async.afterAll(async () => hyperSync.contents->Option.forEach(MockHyperSyncServer.close))

let scenario = (~endSlot, ~moreHandlers="") =>
  Scenario.make(
    ~configYaml=`
name: svm-rpc-fallback
ecosystem: svm
chains:
  - id: solana
    start_slot: 10
    ${endSlot->Option.mapOr("", slot => `end_slot: ${slot->Int.toString}`)}
    hypersync_config:
      url: ${ServedEvmChain.url(hyperSyncPort)}
    rpc:
      url: ${ServedEvmChain.url(rpcPort)}
      for: fallback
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
type Slot {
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
${moreHandlers}`,
  )

// On a sparse range holding the skipped slot 12.
let countEverySecondSlot = `
indexer.onSlot(
  {
    name: "counts",
    where: () => ({ slot: { _every: 2 } }),
    fields: { block: ["hash", "parentSlot", "transactionCount", "failedTransactionCount"] },
  },
  async ({ slot, block, context }) => {
    context.Slot.set({
      id: \`\${slot}\`,
      payload: block
        ? [block.hash, block.parentSlot, block.transactionCount, block.failedTransactionCount].join("|")
        : "skipped",
    });
  },
);
`

type seen = {id: string, payload: string}

let sourceTiming: Runtime.timing = {
  newBlockStallTimeout: 1_000,
  newBlockStallTimeoutRealtime: 1_000,
  stalledPollingInterval: 500,
  reducedPollingInterval: 1_000,
  recoveryTimeout: 2_000.,
}

let ended = scenario(~endSlot=Some(14), ~moreHandlers=countEverySecondSlot)
let following = scenario(~endSlot=None, ~moreHandlers=countEverySecondSlot)

type indexed = {slots: array<string>, instructions: array<string>}

/// Each stored row's id and block hash, once a row of `slot` is there.
let indexedAt = async (indexer: IndexerRunner.t, slot) => {
  let hashes = async table => {
    let rows: array<seen> = await indexer.query(table)
    rows
    ->Array.map(({id, payload}) => `${id} ${payload->String.split("|")->Array.getUnsafe(0)}`)
    ->Array.toSorted(String.compare)
  }
  let read = async () => {slots: await hashes("Slot"), instructions: await hashes("Seen")}
  let indexed = ref({slots: [], instructions: []})
  await Scenario.waitUntilAsync(async () => {
    await indexer.advanceTime(500)
    indexed := (await read())
    let {slots, instructions} = indexed.contents
    slots->Array.concat(instructions)->Array.some(row => row->String.startsWith(slot))
  }, ~message=`a row of slot ${slot}`)
  indexed.contents
}

/// What a chain of `blocks` is indexed to, up to `head`.
let indexedFrom = (blocks, ~head) => {
  slots: [10, 12, 14]->Array.map(slot => {
    let hash = blocks->Array.find(((produced, _)) => produced === slot && slot <= head)
    `${slot->Int.toString} ${hash->Option.mapOr("skipped", ((_, hash)) => hash)}`
  }),
  instructions: blocks
  ->Array.filter(((slot, _)) => slot <= head)
  ->Array.flatMap(((slot, hash)) => [
    `${slot->Int.toString}-1-0 ${hash}`,
    `${slot->Int.toString}-1-0.0 ${hash}`,
  ]),
}

describe("A Solana chain whose HyperSync goes down once it caught up", () => {
  Async.it("indexes every slot from the RPC fallback's getBlock", async t => {
    let exited = ref(false)
    await ended->Scenario.run(
      ~yamlSources=true,
      ~sourceTiming,
      ~onExit=() => exited := true,
      async (~indexer, ~source as _) => {
        let steps = ref(0)
        while !exited.contents && steps.contents < 60 {
          await indexer.advanceTime(500)
          steps := steps.contents + 1
        }
        let sorted = rows =>
          rows
          ->Array.toSorted((a: seen, b: seen) => String.compare(a.id, b.id))
          ->Array.map(({id, payload}) => (id, payload))
        t.expect((
          exited.contents,
          sorted(await indexer.query("Slot")),
          sorted(await indexer.query("Seen")),
        )).toEqual((
          true,
          [
            ("10", "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn|9|2|1"),
            ("12", "skipped"),
            ("14", "Aar2pvoLwXtJ6hG8E3Wk9Ln5rSgUY7EfamTTAzu4RBFR|13|2|1"),
          ],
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

  let itFollows = (name, ~from, ~to_, ~restarts=false) =>
    Async.it(name, async t =>
      await following->Scenario.run(
        ~yamlSources=true,
        ~sourceTiming,
        async (~indexer, ~source as _) => {
          // Slot 14 is the head of the first page, with a block or without.
          reportedHead := Some(14)
          chain := beforeStart->Array.concat(from)
          let before = await indexer->indexedAt("14")
          let indexer = restarts ? await indexer.restart() : indexer
          reportedHead := None
          chain := beforeStart->Array.concat(to_)
          let after = await indexer->indexedAt("15")
          t.expect((before, after)).toEqual((
            indexedFrom(from, ~head=14),
            indexedFrom(to_, ~head=15),
          ))
        },
      )
    )

  let upTo13 = slots->Array.slice(~start=0, ~end=3)
  let replacement = (14, "7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs")
  let next = (15, "5AfRoKPDzDtLgZ9oUnLhbqWXqTjkPSZdkBJ7ywrsSyhx")
  itFollows(
    "rolls back a slot the chain replaced after its page was read",
    ~from=slots,
    ~to_=upTo13->Array.concat([replacement, next]),
  )
  itFollows(
    "rolls back a slot the chain dropped after its page was read",
    ~from=slots,
    ~to_=upTo13->Array.concat([next]),
  )
  let emptyAt14 = upTo13->Array.concat([(15, "9EqeJmPEV1CE3aEXKrYaCiHbYz8ENWJT5nqdLGEqAe1H")])
  itFollows(
    "reads a slot again that got a block after its page showed it skipped",
    ~from=emptyAt14,
    ~to_=upTo13->Array.concat([replacement, next]),
  )
  itFollows(
    "reads a slot again that got a block while the indexer restarted",
    ~from=emptyAt14,
    ~to_=upTo13->Array.concat([replacement, next]),
    ~restarts=true,
  )
})

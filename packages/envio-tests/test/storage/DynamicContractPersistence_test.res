open Vitest

// Dynamic registrations are drained from the address store into envio_addresses
// when the batch that processed their event is written. One row per
// (address, contract). A rejected same-pair registration is not written.
let scenario = Scenario.make(
  ~configYaml=`
name: dynamic-contract-persistence
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
    contracts:
      - name: Gravatar
        address: "0x2B2f78c5BF6D9C12Ee1225D5F374aa91204580c3"
        events:
          - event: "TestEvent(address contractAddress)"
      - name: NftFactory
        address: "0x3B2f78c5BF6D9C12Ee1225D5F374aa91204580c4"
        events:
          - event: "SimpleNftCreated(string name, string symbol, uint256 maxSupply, address contractAddress)"
`,
  ~schema=`
type Gravatar {
  id: ID!
  owner: String!
}
`,
  // A dynamically registered address only spawns a partition when some
  // registration depends on its contract, so both contracts are indexed here
  // rather than relying on the scripted source's synthetic registration.
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Gravatar", event: "TestEvent" }, async () => {});
indexer.onEvent({ contract: "NftFactory", event: "SimpleNftCreated" }, async () => {});

indexer.contractRegister({ contract: "Gravatar", event: "TestEvent" }, async ({ event, context }) => {
  context.chain.Gravatar.add(event.params.contractAddress);
});
indexer.contractRegister(
  { contract: "NftFactory", event: "SimpleNftCreated" },
  async ({ event, context }) => {
    context.chain.NftFactory.add(event.params.contractAddress);
  },
);
`,
)

let queryAddresses = (indexer: IndexerRunner.t) =>
  indexer.queryAddresses()->Promise.thenResolve(rows =>
    rows
    ->Array.filter(r => r.registrationBlock !== -1)
    ->Array.map(r => (r.address, r.contractName, r.registrationBlock))
  )

let dcAddress = "0x1111111111111111111111111111111111111111"->Address.unsafeFromString
let lateDcAddress = "0x2222222222222222222222222222222222222222"->Address.unsafeFromString

let row = (address, contractName, registrationBlock) => (address, contractName, registrationBlock)

let registeringItem = (~blockNumber, ~event, address: Address.t): ScriptedSource.itemMock => {
  event,
  blockNumber,
  logIndex: 0,
  params: dict{"contractAddress": address->(Utils.magic: Address.t => unknown)},
}

let firstQuery = (items): ScriptedSource.expectedItemsQuery => {
  partitionId: "0",
  fromBlock: 1,
  reply: Respond({items, latestFetchedBlockNumber: 200}),
}

let withIndexer = (~mapStorage=?, body) =>
  scenario->Scenario.run(
    ~sources=[{chain: 1337, methods: [#getHeightOrThrow, #getItemsOrThrow, #getBlockHashes]}],
    ~mapStorage?,
    async (~indexer, ~source) => {
      let sourceMock = source(1337)

      sourceMock.resolveGetHeightOrThrow(1000)

      await body(sourceMock, indexer)
    },
  )

describe("Dynamic contract persistence", () => {
  Async.it("writes one row for an address registered by several events", async t => {
    await withIndexer(
      async (sourceMock, indexer) => {
        // Two events in different blocks register the same address. The second is a
        // duplicate the store rejects, so only the first is ever written.
        await sourceMock.expectItemsQueries([
          firstQuery([
            registeringItem(~blockNumber=10, ~event="Gravatar.TestEvent", dcAddress),
            registeringItem(~blockNumber=11, ~event="Gravatar.TestEvent", dcAddress),
          ]),
        ])
        await indexer.getBatchWritePromise()
        // Registering spawns a partition for the new address, and the chain can't
        // progress past the registering block until it has fetched.
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=200)
        await indexer.getBatchWritePromise()

        t.expect(
          await queryAddresses(indexer),
          ~message="the duplicate registration doesn't produce a second row",
        ).toEqual([row(dcAddress, "Gravatar", 10)])
      },
    )
  })

  // https://github.com/enviodev/hyperindex/issues/1187
  Async.it("writes one row per contract for a shared address", async t => {
    await withIndexer(
      async (sourceMock, indexer) => {
        // One address indexed by two contracts: each registration is its own
        // row, so a resume restores both.
        await sourceMock.expectItemsQueries([
          firstQuery([
            registeringItem(~blockNumber=10, ~event="Gravatar.TestEvent", dcAddress),
            registeringItem(~blockNumber=11, ~event="NftFactory.SimpleNftCreated", dcAddress),
          ]),
        ])
        await indexer.getBatchWritePromise()
        // Registering spawns a partition for the new address, and the chain can't
        // progress past the registering block until it has fetched.
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=200)
        await indexer.getBatchWritePromise()

        t.expect(
          await queryAddresses(indexer),
          ~message="each contract's registration of the address gets its own row",
        ).toEqual([row(dcAddress, "Gravatar", 10), row(dcAddress, "NftFactory", 11)])
      },
    )
  })

  Async.it("writes a registration the first batch didn't progress past", async t => {
    await withIndexer(
      async (sourceMock, indexer) => {
        // Both registrations happen at fetch time, but registering the block 10
        // address spawns a partition that hasn't fetched yet, so the first batch
        // can't progress past block 10, and the block 150 registration has to stay
        // pending until a later batch covers it.
        await sourceMock.expectItemsQueries([
          firstQuery([
            registeringItem(~blockNumber=10, ~event="Gravatar.TestEvent", dcAddress),
            registeringItem(~blockNumber=150, ~event="Gravatar.TestEvent", lateDcAddress),
          ]),
        ])
        await indexer.getBatchWritePromise()
        // Nothing is written yet: the chain hasn't progressed to block 10, so both
        // registrations sit pending across this write.
        let afterFirstWrite = await queryAddresses(indexer)

        // Let the new partition fetch only to block 50. Progress lands between the
        // two registration blocks, so the drain has to split the queue: block 10 is
        // covered, block 150 stays pending.
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=50)
        await indexer.getBatchWritePromise()
        let afterPartialDrain = await queryAddresses(indexer)

        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=200)
        await indexer.getBatchWritePromise()

        t.expect(
          (afterFirstWrite, afterPartialDrain, await queryAddresses(indexer)),
          ~message="each registration lands in the batch that progressed past its block",
        ).toEqual((
          [],
          [row(dcAddress, "Gravatar", 10)],
          [row(dcAddress, "Gravatar", 10), row(lateDcAddress, "Gravatar", 150)],
        ))
      },
    )
  })

  Async.it("writes the registrations of every batch one write takes in", async t => {
    // Batches processed while a write is in flight are written together by the
    // next one, each with the addresses it registered.
    let stall = ref(None)
    let registeredAddressesPerWrite = []
    let mapStorage = (storage: Persistence.storage) => {
      ...storage,
      writeBatch: async (
        ~batch,
        ~rollback,
        ~checkpoints,
        ~config,
        ~updatedEffectsCache,
        ~updatedEntities,
        ~registeredAddresses,
        ~deliveries,
        ~chainMetaData,
        ~onWrite,
      ) => {
        registeredAddressesPerWrite->Array.push(registeredAddresses->Array.length)
        switch stall.contents {
        | Some(gate) => await gate
        | None => ()
        }
        await storage.writeBatch(
          ~batch,
          ~rollback,
          ~checkpoints,
          ~config,
          ~updatedEffectsCache,
          ~updatedEntities,
          ~registeredAddresses,
          ~deliveries,
          ~chainMetaData,
          ~onWrite,
        )
      },
    }
    let handled = ref(0)
    let handledAt = (blockNumber): ScriptedSource.itemMock => {
      blockNumber,
      logIndex: 1,
      handler: async _ => handled := handled.contents + 1,
    }
    let thirdDcAddress = "0x3333333333333333333333333333333333333333"->Address.unsafeFromString
    await withIndexer(
      ~mapStorage,
      async (sourceMock, indexer) => {
        await sourceMock.expectItemsQueries([
          firstQuery([
            registeringItem(~blockNumber=10, ~event="Gravatar.TestEvent", dcAddress),
            registeringItem(~blockNumber=150, ~event="Gravatar.TestEvent", lateDcAddress),
            handledAt(150),
            registeringItem(~blockNumber=170, ~event="Gravatar.TestEvent", thirdDcAddress),
            handledAt(170),
          ]),
        ])
        await indexer.getBatchWritePromise()

        let releaseStall = ref(() => ())
        stall := Some(Promise.make((resolve, _reject) => releaseStall := (() => resolve())))
        let writesBeforeStall = registeredAddressesPerWrite->Array.length
        // The new partitions fetch in steps, so each step is a batch registering
        // one address. The first one's write stalls, and the next two queue.
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=50)
        await Scenario.waitUntil(
          () => registeredAddressesPerWrite->Array.length > writesBeforeStall,
          ~message="the first registering batch's write to start",
        )
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=160)
        await Scenario.waitUntil(() => handled.contents === 1, ~message="the block 150 batch")
        await sourceMock.drainPendingItemsQueries(~latestFetchedBlockNumber=200)
        await Scenario.waitUntil(() => handled.contents === 2, ~message="the block 170 batch")
        releaseStall.contents()
        await indexer.getBatchWritePromise()

        t.expect(
          (
            registeredAddressesPerWrite->Array.slice(~start=writesBeforeStall),
            await queryAddresses(indexer),
          ),
          ~message="the queued batches are written together, each with its registration",
        ).toEqual((
          [1, 2],
          [
            row(dcAddress, "Gravatar", 10),
            row(lateDcAddress, "Gravatar", 150),
            row(thirdDcAddress, "Gravatar", 170),
          ],
        ))
      },
    )
  })
})

open Vitest

// A context as `UserContext` makes one, with the effect run it carries.
let effectContextForTest = () => {
  let context = {"cache": false}->(Utils.magic: {..} => Internal.effectContext)
  context->RunScope.attachEffectRun({
    caller: %raw(`undefined`),
    effectName: "test",
    sawAbort: false,
  })
  context
}

// `User` restates the generated entity record: a linked field is stored as its
// `_id` column, and an enum column is a plain string outside a generated
// project.
let config = TestConfig.fromUserApi(
  ~schema=`
enum AccountType {
  ADMIN
  USER
}

type Gravatar {
  id: ID!
}

type User {
  id: ID!
  address: Bytes!
  gravatar: Gravatar
  updatesCountOnUserForTesting: Int!
  accountType: AccountType!
}
`,
  `
name: load-layer
chains:
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
)

describe("LoadLayer effect cache", () => {
  // Reproduces an envio v3.1.0-rc.x regression: an effect with an *optional*
  // output that resolves to None leaks the ReScript nested-option sentinel
  // `{ BS_PRIVATE_NESTED_SOME_NONE: 0 }` instead of JS `undefined`. The
  // in-memory cache stores `option<output>` (here `option<option<bigint>>`)
  // and the cache hit path returns it without unwrapping the outer option,
  // so `Some(None)` reaches the handler. envio 3.0.2 returned `undefined`.
  Async.it(
    "Returns None (not the Some(None) sentinel) on a cache hit for an optional output that resolved to None",
    async t => {
      let storageMock = MockStorage.make([#loadOrThrow])
      let loadManager = LoadManager.make()
      let hostState = TestHostState.make(~storage=storageMock.storage, ~config)

      let callCount = ref(0)
      let effect = Envio.createEffect(
        {
          name: "optionalOutputEffect",
          input: S.string,
          output: S.null(S.bigint),
          rateLimit: Disable,
          cache: false,
        },
        async _ => {
          callCount := callCount.contents + 1
          None
        },
      )->(Utils.magic: Envio.effect<string, option<bigint>> => Internal.effect)

      let callEffect = () =>
        LoadLayer.loadEffect(
          ~loadManager,
          ~effect,
          ~effectArgs={
            input: "test"->(Utils.magic: string => Internal.effectInput),
            makeContext: effectContextForTest,
            cacheKey: "test",
            chainId: 1337->ChainId.fromInt,
            block: Block(0),
            isPreload: false,
          },
          ~scope=Internal.CrossChain,
          ~hostState,
          ~shouldGroup=true,
        )->(Utils.magic: promise<Internal.effectOutput> => promise<option<bigint>>)

      // Cache miss: runs the handler and seeds the in-memory cache.
      let first = await callEffect()
      // Cache hit: served from the in-memory effect cache.
      let second = await callEffect()

      t.expect((callCount.contents, first, second)).toEqual((1, None, None))
    },
  )
})

describe("LoadLayer effect scope isolation", () => {
  let makeCaller = (~effect, ~loadManager, ~hostState) =>
    (~scope, ~input) =>
      LoadLayer.loadEffect(
        ~loadManager,
        ~effect,
        ~effectArgs={
          input: input->(Utils.magic: string => Internal.effectInput),
          makeContext: effectContextForTest,
          cacheKey: input,
          chainId: 1337->ChainId.fromInt,
          block: Block(0),
          isPreload: false,
        },
        ~scope,
        ~hostState,
        ~shouldGroup=true,
      )->(Utils.magic: promise<Internal.effectOutput> => promise<string>)

  Async.it("Deduplicates the same input within a chain but re-runs it across chains", async t => {
    let storageMock = MockStorage.make([#loadOrThrow])
    let loadManager = LoadManager.make()
    let hostState = TestHostState.make(~storage=storageMock.storage, ~config)

    let callCount = ref(0)
    let effect = Envio.createEffect(
      {
        name: "chainScopedDedup",
        input: S.string,
        output: S.string,
        rateLimit: Disable,
        crossChain: false,
        cache: false,
      },
      async ({input}) => {
        callCount := callCount.contents + 1
        input ++ "-out"
      },
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

    let call = makeCaller(~effect, ~loadManager, ~hostState)

    // Two concurrent calls, same input, same chain -> handler runs once.
    let chain1 = await Promise.all([
      call(~scope=Chain(1->ChainId.fromInt), ~input="a"),
      call(~scope=Chain(1->ChainId.fromInt), ~input="a"),
    ])
    // Same input on a different chain -> handler runs again (isolated cache).
    let chain2 = await call(~scope=Chain(2->ChainId.fromInt), ~input="a")
    // Repeat on chain 1 -> served from the warm in-memory cache, no new run.
    let chain1Again = await call(~scope=Chain(1->ChainId.fromInt), ~input="a")

    t.expect((callCount.contents, chain1, chain2, chain1Again)).toEqual((
      2,
      ["a-out", "a-out"],
      "a-out",
      "a-out",
    ))
  })

  Async.it("Shares one cache across chains for a cross-chain effect", async t => {
    let storageMock = MockStorage.make([#loadOrThrow])
    let loadManager = LoadManager.make()
    let hostState = TestHostState.make(~storage=storageMock.storage, ~config)

    let callCount = ref(0)
    let effect = Envio.createEffect(
      {
        name: "crossChainShared",
        input: S.string,
        output: S.string,
        rateLimit: Disable,
        cache: false,
      },
      async ({input}) => {
        callCount := callCount.contents + 1
        input ++ "-out"
      },
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

    let call = makeCaller(~effect, ~loadManager, ~hostState)

    // A cross-chain effect always resolves to the CrossChain scope, so calls
    // from any chain hit the same cache and the handler runs once.
    let first = await Promise.all([
      call(~scope=CrossChain, ~input="a"),
      call(~scope=CrossChain, ~input="a"),
    ])
    let again = await call(~scope=CrossChain, ~input="a")

    t.expect((callCount.contents, first, again)).toEqual((1, ["a-out", "a-out"], "a-out"))
  })

  Async.it("Rate limits each chain independently for a chain-scoped effect", async t => {
    let storageMock = MockStorage.make([#loadOrThrow])
    let loadManager = LoadManager.make()
    let hostState = TestHostState.make(~storage=storageMock.storage, ~config)

    let callCount = ref(0)
    let effect = Envio.createEffect(
      {
        name: "chainScopedRateLimit",
        input: S.string,
        output: S.string,
        // Long enough that the window can't close mid-test on a loaded machine.
        rateLimit: Enable({calls: 1, per: Milliseconds(500)}),
        crossChain: false,
        cache: false,
      },
      async ({input}) => {
        callCount := callCount.contents + 1
        input ++ "-out"
      },
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

    let call = makeCaller(~effect, ~loadManager, ~hostState)

    let order = []
    let track = (p, label) =>
      p->Promise.thenResolve(
        v => {
          order->Array.push(label)->ignore
          v
        },
      )

    // chain 1 exhausts its single-call window with "a", queuing "b" until the
    // window resets. chain 2 has its own independent window, so "a" resolves
    // right away instead of waiting behind chain 1.
    let a1 = track(call(~scope=Chain(1->ChainId.fromInt), ~input="a"), "chain1-a")
    let b1 = track(call(~scope=Chain(1->ChainId.fromInt), ~input="b"), "chain1-b")
    let a2 = track(call(~scope=Chain(2->ChainId.fromInt), ~input="a"), "chain2-a")

    let _ = await Promise.all([a1, b1, a2])

    // chain 2's immediate call resolves ahead of chain 1's queued "b" because
    // its window wasn't consumed by chain 1; all three handlers ultimately ran.
    let chain2Index = order->Array.indexOf("chain2-a")
    let queuedChain1Index = order->Array.indexOf("chain1-b")
    t.expect((callCount.contents, chain2Index >= 0 && chain2Index < queuedChain1Index)).toEqual((
      3,
      true,
    ))
  })

  // A cross-chain effect's entries come from every chain's handlers. Where each
  // chain counts its own checkpoints, an entry's id only compares against its
  // own chain's committed one: a sibling still far behind must not keep it warm.
  Async.it("Frees a cross-chain effect's entries once their own chain commits them", async t => {
    let config = TestConfig.fromUserApi(
      ~schema=`
type Counter {
  id: ID!
}
`,
      `
name: load-layer-per-chain
disable_default_cross_chain: true
chains:
  - id: 1
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
  - id: 1337
    rpc:
      url: https://rpc.example.test
      for: sync
    start_block: 1
`,
    )
    let storageMock = MockStorage.make([#loadOrThrow])
    let hostState = TestHostState.make(~storage=storageMock.storage, ~config)
    let effect = Envio.createEffect(
      {
        name: "crossChainPerChainSequence",
        input: S.string,
        output: S.string,
        rateLimit: Disable,
        crossChain: true,
        cache: false,
      },
      async ({input}) => input ++ "-out",
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

    let _ = await LoadLayer.loadEffect(
      ~loadManager=LoadManager.make(),
      ~effect,
      ~effectArgs={
        input: "a"->(Utils.magic: string => Internal.effectInput),
        makeContext: effectContextForTest,
        cacheKey: "a",
        chainId: 1337->ChainId.fromInt,
        block: Block(5),
        isPreload: false,
      },
      ~scope=CrossChain,
      ~hostState,
      ~shouldGroup=true,
    )
    let inMemTable = hostState->InMemoryStore.getEffectInMemTable(~effect, ~scope=CrossChain)
    let before = inMemTable.changesCount

    // Chain 1337 wrote the entry's block; chain 1 is only at its second.
    hostState.writtenBlocks = WrittenBlocks.fromEntries([
      (1->ChainId.fromInt, 2),
      (1337->ChainId.fromInt, 5),
    ])
    hostState->InMemoryStore.dropCommittedEffectEntries(~keepLoadedFromDb=false)

    t.expect((config.checkpointSequence, before, inMemTable.changesCount)).toEqual((
      PerChain,
      1.,
      0.,
    ))
  })

  Async.it("Keeps the rate-limit budget across a rollback reset", async t => {
    let storageMock = MockStorage.make([#loadOrThrow])
    let loadManager = LoadManager.make()
    let hostState = TestHostState.make(~storage=storageMock.storage, ~config)

    let callCount = ref(0)
    let effect = Envio.createEffect(
      {
        name: "rollbackRateLimit",
        input: S.string,
        output: S.string,
        // Long enough that the window can't close mid-test on a loaded machine.
        rateLimit: Enable({calls: 1, per: Milliseconds(500)}),
        crossChain: false,
        cache: false,
      },
      async ({input}) => {
        callCount := callCount.contents + 1
        input ++ "-out"
      },
    )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

    let call = makeCaller(~effect, ~loadManager, ~hostState)

    // Consume chain 1's single-call-per-window budget.
    let _ = await call(~scope=Chain(1->ChainId.fromInt), ~input="a")

    // A reorg wipes the effect in-mem tables (HostState.beginRollback).
    hostState->HostState.beginRollback(
      ~bounds={chainIds: [], checkpointIds: []},
      ~committedProgress=[],
    )

    // The window hasn't elapsed, so the budget must still be spent: the next
    // call is queued (not run) rather than getting a fresh budget from the reset.
    let pending = call(~scope=Chain(1->ChainId.fromInt), ~input="b")
    await Utils.delay(0)
    await Utils.delay(0)
    let countWhileQueued = callCount.contents
    let _ = await pending

    t.expect((countWhileQueued, callCount.contents)).toEqual((1, 2))
  })
})

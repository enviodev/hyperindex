open Vitest

let makeEffect = (~name, ~rateLimit=Envio.Disable): Internal.effect =>
  Envio.createEffect({name, input: S.string, output: S.string, rateLimit}, async ({input}) =>
    input
  )->(Utils.magic: Envio.effect<string, string> => Internal.effect)

let makeEffectState = () =>
  EffectState.make(
    ~runtime=Indexer.inMemory(
      ~config=TestConfig.default,
      ~chains=[],
      ~addresses={chainIds: [], addresses: [], contractIds: [], registrationBlocks: []},
    ),
  )

describe("EffectState rollback", () => {
  it(
    "drops the rolled back chain's outputs in place but keeps stats and the rate-limit window",
    t => {
      let self = makeEffectState()
      let effect = makeEffect(
        ~name="withRateLimit",
        ~rateLimit=Enable({calls: 5, per: Milliseconds(1000)}),
      )
      let table = self->EffectState.getTable(~effect, ~scope=CrossChain)

      // Survivors: monotonic metric counters and the consumed rate-limit budget.
      table.stats->EffectState.queueEnqueued(~count=4)
      table.stats->EffectState.recordRetriedFailure->ignore
      table.stats->EffectState.recordTimeout
      table->EffectState.recordInvalidation
      table->EffectState.commitCacheCount(~count=3)
      let grantedBefore = table->EffectState.takeRateLimitSlots(~wanted=3)

      table.idsToStore = ["a", "b"]
      table.changesCount = 2.
      [("a", 1), ("b", 2)]->Array.forEach(
        ((key, chainId)) =>
          table.dict->Dict.set(
            key,
            {
              output: "out"->(Utils.magic: string => Internal.effectOutput),
              chainId: chainId->ChainId.fromInt,
              block: Block(0),
            },
          ),
      )

      self->EffectState.forgetChains(~chainIds=[1->ChainId.fromInt])

      let sameTable = self->EffectState.getTable(~effect, ~scope=CrossChain)
      t.expect((
        sameTable === table,
        sameTable.idsToStore,
        sameTable.changesCount,
        sameTable.dict->Dict.keysToArray,
        (grantedBefore, sameTable->EffectState.takeRateLimitSlots(~wanted=5)),
        self->EffectState.toMetrics,
      )).toEqual((
        true,
        ["b"],
        1.,
        ["b"],
        (3, 2),
        [
          {
            HostCounters.effect: "withRateLimit",
            scope: "crossChain",
            callSeconds: 0.,
            callSecondsTotal: 0.,
            callCount: 0.,
            activeCallsCount: 0,
            queueCount: 4,
            queueWaitSeconds: 0.,
            invalidationsCount: 1.,
            cacheCount: Some(3),
            cacheCountAtStart: 0,
            retryCount: 1.,
            timeoutCount: 1.,
          },
        ],
      ))
    },
  )
})

describe("EffectState unregistered cache count", () => {
  let cacheOnlyMetric = (~effect, ~count, ~atStart=count): HostCounters.effectMetrics => {
    effect,
    scope: "crossChain",
    callSeconds: 0.,
    callSecondsTotal: 0.,
    callCount: 0.,
    activeCallsCount: 0,
    queueCount: 0,
    queueWaitSeconds: 0.,
    invalidationsCount: 0.,
    cacheCount: Some(count),
    cacheCountAtStart: atStart,
    retryCount: 0.,
    timeoutCount: 0.,
  }

  it("renders a cache-only metric until the effect's table takes over", t => {
    let self = makeEffectState()
    self->EffectState.setUnregisteredCacheCount(~effectName="a", ~scope=CrossChain, ~count=7)

    let beforeCreate = self->EffectState.toMetrics

    let table = self->EffectState.getTable(~effect=makeEffect(~name="a"), ~scope=CrossChain)
    let afterCreate = self->EffectState.toMetrics

    table->EffectState.commitCacheCount(~count=9)
    let afterCommit = self->EffectState.toMetrics

    t.expect((beforeCreate, afterCreate, afterCommit)).toEqual((
      [cacheOnlyMetric(~effect="a", ~count=7)],
      [cacheOnlyMetric(~effect="a", ~count=7)],
      [cacheOnlyMetric(~effect="a", ~count=9, ~atStart=7)],
    ))
  })

  it("never double-counts: a registered effect drops its unregistered count", t => {
    let self = makeEffectState()
    self->EffectState.setUnregisteredCacheCount(
      ~effectName="registered",
      ~scope=CrossChain,
      ~count=1,
    )
    self->EffectState.setUnregisteredCacheCount(~effectName="pending", ~scope=CrossChain, ~count=2)

    // Registering "registered" consumes its unregistered count; "pending" stays.
    self->EffectState.getTable(~effect=makeEffect(~name="registered"), ~scope=CrossChain)->ignore

    t.expect(
      self
      ->EffectState.toMetrics
      ->Array.toSorted((a, b) => String.compare(a.effect, b.effect)),
      ~message="one series per effect: the registered effect's table replaces its seed",
    ).toEqual([
      cacheOnlyMetric(~effect="pending", ~count=2),
      cacheOnlyMetric(~effect="registered", ~count=1),
    ])
  })
})

describe("EffectState of a chain that moves to another handler thread", () => {
  it("keeps the cross-chain outputs, which another chain may be about to read", t => {
    let self = makeEffectState()
    let effect = makeEffect(~name="shared")
    let chainId = 1->ChainId.fromInt
    let output = "out"->(Utils.magic: string => Internal.effectOutput)
    let crossChain = self->EffectState.getTable(~effect, ~scope=CrossChain)
    let perChain = self->EffectState.getTable(~effect, ~scope=Chain(chainId))
    [crossChain, perChain]->Array.forEach(
      table => {
        table.dict->Dict.set("a", {output, chainId, block: Block(5)})
        table.changesCount = 1.
      },
    )

    self->EffectState.handOverChain(~chainId)

    t.expect((
      (crossChain.dict, crossChain.changesCount),
      (perChain.dict, perChain.changesCount),
    )).toEqual(((dict{"a": {output, chainId, block: LoadedFromDb}}, 1.), (Dict.make(), 0.)))
  })
})

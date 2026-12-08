// Test types

// Indexer type and value tests (compile-time type checking)
let _indexer: Indexer.indexer = Indexer.indexer
let _chain: Indexer.indexerChain = Indexer.getChainById(Indexer.indexer, #1)
let _chains: Indexer.indexerChains = Indexer.indexer.chains

// Compile-time test: getChainById has exhaustive pattern matching
// This ensures the function covers all chain IDs
let _testGetChainById = (chainId: Indexer.chainId) => Indexer.getChainById(Indexer.indexer, chainId)

let noopEffect = Envio.createEffect(
  {
    name: "noopEffect",
    mode: ReadWithSpeculativeInput,
    crossChain: true,
    input: S.literal(),
    output: S.literal(),
    rateLimit: Disable,
    timeout: {seconds: 30.},
    retry: {
      backoff: {initial: {seconds: 1.}, factor: 2., max: {minutes: 1.}},
      giveUpAfter: NeverSoUnhandledErrorsBlockIndexing,
    },
  },
  async ({input}) => {
    let () = input
  },
)

Indexer.indexer.onEvent({event: Indexer.Gravatar(NewGravatar)}, async ({event, context}) => {
  let () = await context.effect(noopEffect, ())

  // Compile-time type check: contractName and eventName fields are accessible as strings
  // Runtime check: verify the discriminant fields have correct values
  let contractName: string = event.contractName
  let eventName: string = event.eventName
  if contractName !== "Gravatar" || eventName !== "NewGravatar" {
    JsError.throwWithMessage(
      `Expected contractName="Gravatar" eventName="NewGravatar", got contractName="${contractName}" eventName="${eventName}"`,
    )
  }

  let gravatarSize: Indexer.Enums.GravatarSize.t = SMALL
  let gravatarObject: Indexer.Entities.Gravatar.t = {
    id: event.params.id->BigInt.toString,
    owner_id: event.params.owner->Address.toString,
    displayName: event.params.displayName,
    imageUrl: event.params.imageUrl,
    updatesCount: BigInt.fromInt(1),
    size: gravatarSize,
  }

  context.\"Gravatar".set(gravatarObject)
})

Indexer.indexer.onEvent({event: Indexer.Gravatar(UpdatedGravatar)}, async ({event, context}) => {
  let maybeGravatar = await context.\"Gravatar".get(event.params.id->BigInt.toString)

  /// Some examples of user logging
  context.log.debug(`We are processing the event, ${event.block.hash} (debug)`)
  context.log.info(`We are processing the event, ${event.block.hash} (info)`)
  context.log.warn(`We are processing the event, ${event.block.hash} (warn)`)
  context.log.error(`We are processing the event, ${event.block.hash} (error)`)

  // Some examples of user logging not using strings
  context.log.debug(
    "We are processing the event",
    ~params={
      "type": "debug",
      "data": {"blockHash": event.block.hash},
    },
  )
  context.log.info(
    "We are processing the event",
    ~params={
      "type": "info",
      "data": {"blockHash": event.block.hash},
    },
  )
  context.log.warn(
    "We are processing the event",
    ~params={
      "type": "warn",
      "data": {"blockHash": event.block.hash},
    },
  )
  context.log.error(
    "We are processing the event",
    ~params={
      "type": "error",
      "data": {"blockHash": event.block.hash},
    },
  )
  exception ExampleException(string)
  context.log.errorWithExn(
    "We are processing the event",
    ExampleException("some error processing the event"),
  )
  context.log.error(
    "We are processing the event",
    ~params={
      "type": "error",
      "data": {"blockHash": event.block.hash},
      "err": ExampleException("some error processing the event")->JsExn.fromException,
    },
  )

  let updatesCount =
    maybeGravatar->Option.mapOr(BigInt.fromInt(1), gravatar =>
      gravatar.Indexer.Entities.Gravatar.updatesCount->BigInt.add(BigInt.fromInt(1))
    )

  let gravatarSize: Indexer.Enums.GravatarSize.t = MEDIUM
  let gravatar: Indexer.Entities.Gravatar.t = {
    id: event.params.id->BigInt.toString,
    owner_id: event.params.owner->Address.toString,
    displayName: event.params.displayName,
    imageUrl: event.params.imageUrl,
    updatesCount,
    size: gravatarSize,
  }

  if event.params.id->BigInt.toString == "1001" {
    context.log.info("id matched, deleting gravatar 1004")
    context.\"Gravatar".deleteUnsafe("1004")
  }

  context.\"Gravatar".set(gravatar)
})

let aIdWithGrandChildC = "aIdWithGrandChildC"
let aIdWithNoGrandChildC = "aIdWithNoGrandChildC"

Indexer.indexer.onEvent(
  {event: Indexer.Gravatar(TestEventThatCopiesBigIntViaLinkedEntities)},
  async ({context}) => {
    let copyStringFromGrandchildIfAvailable = async (idOfGrandparent: string) =>
      switch await context.\"A".get(idOfGrandparent) {
      | Some(a) =>
        let optB = await context.\"B".get(a.b_id)

        switch optB->Option.flatMap(b => b.c_id) {
        | Some(c_id) =>
          switch await context.\"C".get(c_id) {
          | Some(cWithText) =>
            context.\"A".set({
              ...a,
              optionalStringToTestLinkedEntities: Some(cWithText.stringThatIsMirroredToA),
            })
          | None => ()
          }
        | None => ()
        }
      | None => ()
      }

    await copyStringFromGrandchildIfAvailable(aIdWithGrandChildC)
    await copyStringFromGrandchildIfAvailable(aIdWithNoGrandChildC)
  },
)

// Generates modules for both TestEvent and TestEventWithCustomName
Indexer.indexer.onEvent({event: Indexer.Gravatar(TestEventWithCustomName)}, async _ => {
  ()
})
Indexer.indexer.onEvent({event: Indexer.Gravatar(TestEvent)}, async _ => {
  ()
})

// Test chain accessibility - exposed for testing
let lastEmptyEventChain: ref<option<Indexer.handlerChain>> = ref(None)

Indexer.indexer.onEvent({event: Indexer.Gravatar(EmptyEvent)}, async ({context}) => {
  // This handler tests that chain state is accessible in the context
  // Chain will have isRealtime: false during sync and isRealtime: true once all chains caught up
  lastEmptyEventChain := Some(context.chain)

  // Log chain state for verification
  let status = context.chain.isRealtime ? "ready (realtime)" : "syncing (historical)"
  context.log.debug(`Chain ${(context.chain.id :> int)->Int.toString} status: ${status}`)
})

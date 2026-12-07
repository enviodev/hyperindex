// What ReScript keeps of a chain: the pieces it makes and hands the runtime
// (buffer, address store, sources), what turns built items back into what a
// handler receives, the chain's logger, and its in-memory entity partition.
// Where the chain got to lives in Rust, in the `Runtime`.

type t = {
  logger: Logger.t,
  // The chain's fetched rows, kept in Rust from a response's merge until the
  // runtime removes them.
  chainBuffer: ChainBuffer.t,
  // The chain's registrations, by the index built items carry.
  itemContext: StoredItems.context,
  // The chain-wide address index, kept in Rust. The same handle this chain's
  // source clients hold.
  addressStore: AddressStore.t,
  sourceManager: SourceManager.t,
  chainConfig: Config.chain,
  // How this chain spells addresses, from `lowercaseAddresses`.
  shouldChecksum: bool,
  // In-memory tables for the entities whose rows belong to a single chain.
  // Empty in the default cross-chain mode.
  mutable entities: EntityTables.t,
  // What the runtime starts the chain from.
  runtimeChain: Runtime.chain,
}

// The chain's config-declared addresses as storage rows: what a clean run
// writes into `envio_addresses`. The keys are encoded by the Rust codec, so the
// bytes a clean run writes are exactly the bytes a resume seeds from.
let configStorageRows = (
  chainConfig: Config.chain,
  ~ecosystem: Ecosystem.name,
  ~contractMapping: ContractMapping.t,
): array<AddressRows.row> => {
  let addresses = []
  let contractIds = []
  chainConfig.contracts->Array.forEach(contract => {
    let contractId = contractMapping->ContractMapping.idOfOrThrow(contract.name)
    contract.addresses->Array.forEach(address => {
      addresses->Array.push(address)->ignore
      contractIds->Array.push(contractId)->ignore
    })
  })
  Core.getAddon().encodeAddresses(
    ~ecosystem=(ecosystem :> string),
    ~addresses,
  )->Array.mapWithIndex((address, idx) => {
    AddressRows.chainId: chainConfig.id,
    address,
    contractId: contractIds->Array.getUnsafe(idx),
    registrationBlock: AddressRows.configRegistrationBlock,
  })
}

// Seeds an in-memory address table with every chain's config-declared
// addresses, the twin of what `Storage.initialize` writes in one insert.
let seedConfigAddresses = (
  table: AddressRows.Table.t,
  ~chainConfigs: array<Config.chain>,
  ~ecosystem: Ecosystem.name,
  ~contractMapping: ContractMapping.t,
) =>
  chainConfigs->Array.forEach(chainConfig =>
    table->AddressRows.Table.insertMany(
      chainConfig->configStorageRows(~ecosystem, ~contractMapping),
    )
  )

let validateOnEventRegistrations = (
  ~chainId: ChainId.t,
  registrations: array<Internal.onEventRegistration>,
) =>
  registrations->Array.forEachWithIndex((registration, expectedIndex) => {
    if registration.index !== expectedIndex {
      JsError.throwWithMessage(
        `Invalid onEvent registration index for chain ${chainId->ChainId.toString}: ${registration.eventConfig.contractName}.${registration.eventConfig.name} has index ${registration.index->Int.toString}, but its ChainState position is ${expectedIndex->Int.toString}.`,
      )
    }
  })

// Looks a registration up by the index Rust names it by.
let registrationByIndex = (registrations: array<'registration>, ~indexOf) => {
  let byIndex = Utils.Map.make()
  registrations->Array.forEach(registration =>
    byIndex->Utils.Map.set(registration->indexOf, registration)->ignore
  )
  index => byIndex->Utils.Map.get(index)->Option.getUnsafe
}

let makeInternal = (
  ~chainConfig: Config.chain,
  ~addressRows: AddressRows.seedRows,
  // Passed rather than read off `config`, because a resume must use the mapping
  // storage holds: the ids stored rows carry, not the ids this config derives.
  ~contractMapping: ContractMapping.t,
  ~startBlock,
  ~endBlock,
  ~firstEventBlock=None,
  ~progressBlockNumber,
  ~committedProgressBlockTime=None,
  ~config: Config.t,
  ~registrationsByChainId: HandlerRegister.registrationsByChainId,
  ~logger: Logger.t,
  ~timestampCaughtUpToHeadOrEndblock: option<Date.t>,
  ~numEventsProcessed,
  ~isInReorgThreshold,
  ~isRealtime,
  ~reorgCheckpoints: array<Internal.reorgCheckpoint>,
  ~maxReorgDepth,
  ~knownHeight=0,
  ~isResumed=false,
  ~sourceTiming=?,
): t => {
  // Handler binding + `where`-derived fetch state, and onBlock registrations,
  // are already collected by `HandlerRegister.finishRegistration`, keyed by
  // chain - this just looks up this chain's slice.
  let {onEventRegistrations, onBlockRegistrations, onTransactionRegistrations} =
    registrationsByChainId
    ->Utils.Dict.dangerouslyGetNonOption(chainConfig.id->ChainId.toString)
    ->Option.getOr({
      onEventRegistrations: [],
      onBlockRegistrations: [],
      onTransactionRegistrations: [],
    })
  validateOnEventRegistrations(~chainId=chainConfig.id, onEventRegistrations)
  // A block handler without `_gte` counts its interval from the chain's start
  // block. Spelled out here because a source matching blocks to handlers needs
  // the origin, and the chain's start block is only resolved by now.
  let onBlockRegistrations = onBlockRegistrations->Array.map(reg => {
    ...reg,
    startBlock: Some(reg.startBlock->Option.getOr(startBlock)),
  })

  chainConfig.contracts->Array.forEach(contract => {
    switch contract.startBlock {
    // Against the resolved `~startBlock`, which came from storage:
    // `chainConfig.startBlock` still says whatever config.yaml said.
    | Some(contractStartBlock) if contractStartBlock < startBlock =>
      JsError.throwWithMessage(
        `The start block for contract "${contract.name}" is less than the chain start block. This is not supported yet.`,
      )
    | _ => ()
    }
  })

  let lowercaseAddresses = config.lowercaseAddresses
  // Created before the fetch state and the sources: the runtime registers this
  // chain's addresses into it, and every source client holds the same handle.
  let addressStore = AddressStore.make(
    ~ecosystem=config.ecosystem.name,
    ~contracts=AddressStore.contractsOf(~onEventRegistrations, ~contractMapping),
  )

  // Seed chain density from whatever progress this chain already has (from a
  // resumed DB state, or 0 on a fresh chain) - refined per-batch afterwards.
  let chainDensity = switch firstEventBlock {
  | Some(firstEventBlock) if progressBlockNumber > firstEventBlock && numEventsProcessed > 0. =>
    Some(numEventsProcessed /. (progressBlockNumber - firstEventBlock)->Int.toFloat)
  | _ => None
  }

  let (fetch, addresses) = Runtime.fetchParams(
    ~maxAddrInPartition=config.maxAddrInPartition,
    ~addressRows,
    ~progressBlockNumber,
    ~startBlock,
    ~endBlock,
    ~onEventRegistrations,
    ~knownHeight,
    ~chainId=chainConfig.id,
    ~blockLag=chainConfig.blockLag,
    ~shouldRollbackOnReorg=config.shouldRollbackOnReorg,
    // The resumed depth, not the config one: the pre-threshold lag Rust keeps
    // must match the window reorg detection compares.
    ~maxReorgDepth,
    ~isInReorgThreshold,
    ~chainDensity,
    ~reorgThresholdReadyTolerance=config.reorgThresholdReadyTolerance,
    ~blockThrottle=chainConfig.blockThrottle,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
    ~firstEventBlock,
    // Fuel and SVM route through the address store like EVM does, so the
    // client-side path works for them - but their address counts are nowhere
    // near the threshold, so switching would only trade a server-side filter
    // that costs nothing today for an over-fetch. Keep them server-side until a
    // chain actually needs it.
    ~clientFilterAddressThreshold=switch config.ecosystem.name {
    | Evm => Some(config.clientFilterAddressThreshold)
    | Fuel | Svm => None
    },
    ~isResumed,
  )

  let chainReorgCheckpoints =
    reorgCheckpoints->Array.filter(reorgCheckpoint => reorgCheckpoint.chainId === chainConfig.id)

  // Before the sources, which take their compiled registrations from it.
  let chainBuffer = ChainBuffer.makeForChain(
    ~ecosystem=config.ecosystem.name,
    ~onEventRegistrations,
    ~onBlockRegistrations,
    ~onTransactionRegistrations,
    ~shouldChecksum=!lowercaseAddresses,
    ~addressStore,
  )

  // Create sources lazily here - this is where API token validation happens
  let sources = ChainSources.make(
    ~chainConfig,
    ~addressStore,
    ~chainBuffer,
    ~logger,
    ~maxAddressesPerRequest=config.maxAddrInPartition,
  )

  // Seed the stored reorg checkpoints (hash-only rows) so detection resumes
  // against the hashes scanned before the restart.
  if chainReorgCheckpoints->Utils.Array.notEmpty {
    let seedPage = BufferPage.fromBlocks(
      chainReorgCheckpoints->Array.map((cp): BufferPage.observedBlock => {
        blockNumber: cp.blockNumber,
        blockHash: cp.blockHash,
      }),
      ~ecosystem=config.ecosystem.name,
    )
    chainBuffer
    ->ChainBuffer.mergePage(seedPage, ~reorgThreshold=0, ~reportOnly=false)
    ->ignore
  }

  // The registrations Rust names by index, for a JavaScript source reading a
  // query's selection.
  let onEventRegistrationAt =
    onEventRegistrations->registrationByIndex(~indexOf=(reg: Internal.onEventRegistration) =>
      reg.index
    )
  let onBlockRegistrationAt =
    onBlockRegistrations->registrationByIndex(~indexOf=(reg: Internal.onBlockRegistration) =>
      reg.index
    )
  let onTransactionRegistrationAt =
    onTransactionRegistrations->registrationByIndex(~indexOf=(
      reg: Internal.onTransactionRegistration,
    ) => reg.index)

  {
    logger,
    entities: EntityTables.make(config.userEntities->EntityTables.perChain),
    chainBuffer,
    itemContext: {
      chainId: chainConfig.id,
      ecosystem: chainConfig.ecosystem,
      onEventRegistrations,
      onBlockRegistrations,
      onTransactionRegistrations,
    },
    addressStore,
    sourceManager: SourceManager.make(
      ~sources,
      ~logger,
      ~isRealtime,
      ~timing=?sourceTiming,
      ~resolveSelection=(
        ~onEventRegistrationIndexes,
        ~onBlockRegistrationIndexes,
        ~onTransactionRegistrationIndexes,
        ~clientFilteredContracts,
      ) =>
        FetchState.makeSelection(
          ~onEventRegistrations=onEventRegistrationIndexes->Array.map(onEventRegistrationAt),
          ~onBlockRegistrations=onBlockRegistrationIndexes->Array.map(onBlockRegistrationAt),
          ~onTransactionRegistrations=onTransactionRegistrationIndexes->Array.map(
            onTransactionRegistrationAt,
          ),
          ~clientFilteredContracts?,
        ),
    ),
    chainConfig,
    shouldChecksum: !lowercaseAddresses,
    runtimeChain: {
      fetch,
      addresses,
      boundFieldsJson: logger.boundFieldsJson,
      committedProgressBlockTime,
      numEventsProcessed,
      readyAt: timestampCaughtUpToHeadOrEndblock->Option.map(Date.getTime),
      reorgCheckpointIds: chainReorgCheckpoints->Array.map(cp => cp.checkpointId),
      reorgCheckpointBlockNumbers: chainReorgCheckpoints->Array.map(cp => cp.blockNumber),
    },
  }
}

/**
 * This function allows a chain state to be created from metadata, in particular this is useful for restarting an indexer and making sure it fetches blocks from the same place.
 */
let makeFromDbState = (
  chainConfig: Config.chain,
  ~resumedChainState: Persistence.initialChainState,
  ~reorgCheckpoints,
  ~isInReorgThreshold,
  ~isRealtime,
  ~config,
  ~contractMapping,
  ~registrationsByChainId,
  // The indexer's root logger; the chain's own adds its id.
  ~logger,
  ~sourceTiming=?,
) => {
  let logger = logger->Logger.withChainId(chainConfig.id)

  let progressBlockNumber =
    // Can be -1 when not set
    resumedChainState.progressBlockNumber >= 0
      ? resumedChainState.progressBlockNumber
      : resumedChainState.startBlock - 1

  makeInternal(
    ~addressRows=resumedChainState.addressRows,
    ~contractMapping,
    ~chainConfig,
    ~startBlock=resumedChainState.startBlock,
    ~endBlock=resumedChainState.endBlock,
    ~config,
    ~registrationsByChainId,
    ~reorgCheckpoints,
    ~maxReorgDepth=resumedChainState.maxReorgDepth,
    ~firstEventBlock=resumedChainState.firstEventBlockNumber,
    ~progressBlockNumber,
    // A block's time never changes, so the stored one stays true for the block
    // progress is at - and keeps the metric reporting from the first scrape
    // after a restart, rather than only once a batch commits.
    ~committedProgressBlockTime=resumedChainState.progressBlockTime,
    ~timestampCaughtUpToHeadOrEndblock=resumedChainState.timestampCaughtUpToHeadOrEndblock,
    ~numEventsProcessed=resumedChainState.numEventsProcessed,
    ~logger,
    ~isInReorgThreshold,
    ~isRealtime,
    ~knownHeight=resumedChainState.sourceBlockNumber,
    ~isResumed=true,
    ~sourceTiming?,
  )
}

let contractAddresses = (cs: t, ~contractName) =>
  cs.addressStore->AddressStore.contractAddresses(contractName, ~shouldChecksum=cs.shouldChecksum)

// Rollback discards every uncommitted change, so this chain's partition is
// rebuilt from scratch alongside the indexer's cross-chain one.
let resetEntities = (cs: t, ~perChainEntities) => cs.entities = EntityTables.make(perChainEntities)

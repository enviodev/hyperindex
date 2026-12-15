let indexedParamAt = (eventConfig: Internal.evmEventConfig, position) => {
  let index = switch eventConfig.sighash {
  | Some(_) => position - 1
  | None => position
  }
  eventConfig.paramsMetadata->Array.filter(param => param.indexed)->Array.get(index)
}

// The topic a log of this event carries at `position`, encoded from the
// simulated item's params with the same encoder a `where` value goes through.
// A value that doesn't encode has no topic, so it matches no filter value.
let topicAt = (eventConfig: Internal.evmEventConfig, ~params: dict<unknown>, position) =>
  switch eventConfig.sighash {
  | Some(sighash) if position === 0 => Some(sighash->EvmTypes.Hex.fromStringUnsafe)
  | _ =>
    eventConfig
    ->indexedParamAt(position)
    ->Option.flatMap(param =>
      try Some(
        EventConfigBuilder.getTopicEncoder(param.abiType)(params->Dict.getUnsafe(param.name)),
      ) catch {
      | _ => None
      }
    )
  }

// A block item for every block in [fromBlock, toBlock] a selected registration
// runs on, each carrying its block inline, the way `block_selection.rs` routes
// a real source's blocks. One the simulated chain has no block for is skipped.
let blockItems = (
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  ~fromBlock,
  ~toBlock,
  ~chainStartBlock,
  ~getBlock,
) => {
  let items = []
  if onBlockRegistrations->Utils.Array.notEmpty {
    for blockNumber in fromBlock to toBlock {
      let running =
        onBlockRegistrations->Array.filter(reg =>
          reg->BlockItem.runsOn(~blockNumber, ~chainStartBlock)
        )
      if running->Utils.Array.notEmpty {
        let block = getBlock(blockNumber)
        running->Array.forEach(onBlockRegistration =>
          items->Array.push(
            Internal.Block({
              onBlockRegistration,
              blockNumber,
              ?block,
              skipped: ?(block->Option.isNone ? Some(true) : None),
            }),
          )
        )
      }
    }
  }
  items
}

// Mirror a real backend: only the items matching would keep, in the block
// range, part of the selection, at or after the registration's own start
// block, matching one of its `where.params` alternatives, and with every
// address it is gated on (the emitter, and each param filtered by
// `chain.<Contract>.addresses`) registered for its contract at or before the
// item's block. A real query asks for less, but every item matching keeps is
// asked for by some partition, and the buffer dedups the copies overlapping
// queries return.
let eventItemsMatching = (
  items: array<Internal.item>,
  ~fromBlock,
  ~toBlock,
  ~selection: Source.selection,
  ~addressStore: AddressStore.t,
  ~ecosystem: Ecosystem.name,
) => {
  // By registration index, not by event: two registrations of the same
  // event are independent and may sit in different partitions, so matching
  // on the shared event would let a sibling's items leak into this query.
  let selectionRegistrationIndexes = Utils.Set.make()
  selection.onEventRegistrations->Array.forEach(reg =>
    selectionRegistrationIndexes->Utils.Set.add(reg.index)->ignore
  )

  let addressesAllowed = (addresses: array<(Address.t, string)>, ~blockNumber) =>
    addresses->Array.every(((address, contractName)) =>
      addressStore->AddressStore.isIndexedAt(address, contractName, blockNumber)
    )

  // The registration's own start block, which the contract-wide address gate
  // can't express. Matching applies it for every other source.
  let hasStarted = (onEventRegistration: Internal.onEventRegistration, ~blockNumber) =>
    switch onEventRegistration.startBlock {
    | Some(startBlock) => blockNumber >= startBlock
    | None => true
    }

  // Real sources select logs by topic, so an item must match one of the
  // `where.params` alternatives: a static value by its encoding, and
  // `chain.<Contract>.addresses` by the contract's registered addresses.
  let matchesAddressesAndTopics = (eventItem: Internal.eventItem) => {
    let {blockNumber, onEventRegistration} = eventItem
    let emitter = if onEventRegistration.isWildcard {
      []
    } else {
      [
        (
          eventItem.payload->Internal.getPayloadSrcAddress,
          onEventRegistration.eventConfig.contractName,
        ),
      ]
    }
    switch ecosystem {
    | Evm =>
      let registration =
        onEventRegistration->(
          Utils.magic: Internal.onEventRegistration => Internal.evmOnEventRegistration
        )
      let eventConfig =
        registration.eventConfig->(Utils.magic: Internal.eventConfig => Internal.evmEventConfig)
      let params = eventItem.payload->Internal.getPayloadParams
      registration.topicFilters->Array.some(filter => {
        let addresses = emitter->Array.copy
        let matchesAt = (topicConstraint: Internal.topicConstraint, position) =>
          switch topicConstraint {
          | Any => true
          | ContractAddresses({contractName}) =>
            switch eventConfig->indexedParamAt(position) {
            | Some(param) =>
              addresses->Array.push((
                params->Dict.getUnsafe(param.name)->(Utils.magic: unknown => Address.t),
                contractName,
              ))
              true
            | None => false
            }
          | Values(values) =>
            switch eventConfig->topicAt(~params, position) {
            | Some(topic) => values->Array.includes(topic)
            | None => false
            }
          }
        filter.topic0->matchesAt(0) &&
        filter.topic1->matchesAt(1) &&
        filter.topic2->matchesAt(2) &&
        filter.topic3->matchesAt(3) &&
        addresses->addressesAllowed(~blockNumber)
      })
    | Fuel | Svm => emitter->addressesAllowed(~blockNumber)
    }
  }

  items->Array.filter(item => {
    let eventItem = item->Internal.castUnsafeEventItem
    let {blockNumber, onEventRegistration} = eventItem
    blockNumber >= fromBlock &&
    blockNumber <= toBlock &&
    selectionRegistrationIndexes->Utils.Set.has(onEventRegistration.index) &&
    onEventRegistration->hasStarted(~blockNumber) &&
    matchesAddressesAndTopics(eventItem)
  })
}

let make = (
  ~items: array<Internal.item>,
  ~getBlock: int => option<Internal.eventBlock>,
  ~endBlock: int,
  // Where a block handler without its own start counts its interval from.
  ~chainStartBlock: int,
  // The chain's store, which exists once the indexer starts.
  ~addressStore: unit => AddressStore.t,
  ~ecosystem: Ecosystem.name=Evm,
  // Rows the items read from the buffer rather than carry: SVM transactions,
  // their account activity, and slots. Handed over with the first response.
  ~page: option<BufferPage.t>=None,
): Source.t => {
  let reportedHeight = max(endBlock, 1)

  {
    name: "SimulateSource",
    sourceFor: Sync,
    poweredByHyperSync: false,
    pollingInterval: 0,
    // At least height 1, so the engine doesn't treat 0 as "no blocks available".
    getHeight: () => Promise.resolve({Source.result: Ok(reportedHeight), requestStats: []}),
    implementation: {
      getBlockHashes: Some(
        _ => Promise.resolve({Source.result: Ok(BufferPage.empty(~ecosystem)), requestStats: []}),
      ),
      getItems: (
        ~fromBlock,
        ~toBlock,
        ~addressSet as _,
        ~reorgableFrom as _,
        ~knownHeight as _,
        ~isHeadFetching as _,
        ~partitionId as _,
        ~selection: Source.selection,
        ~retry as _,
      ) => {
        let toBlockQueried = switch toBlock {
        | Some(toBlock) => toBlock
        | None => reportedHeight
        }
        let responsePage = BufferPage.fromItems(
          items
          ->eventItemsMatching(
            ~fromBlock,
            ~toBlock=toBlockQueried,
            ~selection,
            ~addressStore=addressStore(),
            ~ecosystem,
          )
          ->Array.concat(
            selection.onBlockRegistrations->blockItems(
              ~fromBlock,
              ~toBlock=toBlockQueried,
              ~chainStartBlock,
              ~getBlock,
            ),
          ),
          ~blocks=[],
          ~ecosystem,
        )
        // Appending moves the rows, so only the first response carries them.
        switch page {
        | Some(page) => responsePage->BufferPage.append(page)
        | None => ()
        }
        Promise.resolve({
          Source.result: Ok({
            Source.knownHeight: Some(reportedHeight),
            // EVM/Fuel keep transaction and block inline. SVM simulate adds a
            // page of them so the items read them as a HyperSync page's do.
            page: responsePage,
            latestFetchedBlockNumber: toBlockQueried,
          }),
          requestStats: [],
        })
      },
    },
  }
}

// A chain's fetch state lives in Rust (`cli/src/fetching/`), inside the
// `Runtime`. This module keeps what ReScript still spells out about it: the
// selection a query hands a source. Rust holds the registrations as the plain
// records it reads and names them by index.

// What a partition fetches, one list per table a source can query: event
// registrations select logs, block registrations select blocks, transaction
// registrations select transactions. Not all of them empty.
type selection = {
  onEventRegistrations: array<Internal.onEventRegistration>,
  // Only the registrations that select block fields: a block handler reading
  // just the number is generated locally and never reaches a source.
  onBlockRegistrations: array<Internal.onBlockRegistration>,
  onTransactionRegistrations: array<Internal.onTransactionRegistration>,
  // Contract names this query fetches address-free even though their
  // registrations depend on addresses. The source passes these to the client so
  // their log selections carry no server-side address filter; the client then
  // gates each item against the chain's address store instead of the
  // partition's set. Absent for normal partitions.
  clientFilteredContracts?: array<string>,
}

let makeSelection = (
  ~onEventRegistrations: array<Internal.onEventRegistration>,
  ~onBlockRegistrations: array<Internal.onBlockRegistration>=[],
  ~onTransactionRegistrations: array<Internal.onTransactionRegistration>=[],
  ~clientFilteredContracts=?,
) => {
  onEventRegistrations,
  onBlockRegistrations,
  onTransactionRegistrations,
  ?clientFilteredContracts,
}

@send external maxChainConcurrencyNative: Core.runtimeCtor => int = "maxChainConcurrency"

// Most parallel in-flight queries a single chain may have at once, across all
// its partitions.
let maxChainConcurrency = () => Core.getAddon().runtime->maxChainConcurrencyNative

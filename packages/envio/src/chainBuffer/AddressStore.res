// A contract address a handler registered, as Rust's address store takes it.
type registration = {
  address: Address.t,
  contractName: string,
  // -1 for a config address.
  registrationBlock: int,
}

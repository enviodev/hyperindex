open Vitest

// https://github.com/enviodev/hyperindex/issues/1187

let sharedAddress = "0x1111111111111111111111111111111111111111"
let vaultOnlyAddress = "0x2222222222222222222222222222222222222222"
let transferSighash = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
let depositSighash = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c"
let fromAddress = "0x00000000000000000000000000000000000000aa"
let toAddress = "0x000000000000000000000000000000000000dead"

let log = (~address, ~logIndex, ~topic0, ~indexed=[fromAddress, toAddress]): ServedEvmChain.log => {
  blockNumber: 10,
  logIndex,
  address,
  topics: [topic0]->Array.concat(indexed->Array.map(ServedEvmChain.addressTopic)),
  data: 100n->ServedEvmChain.uintTopic,
}

let served = ServedEvmChain.serveDuringSuite(
  ~hyperSyncPort=18707,
  ~rpcPort=18708,
  ~height=20,
  ~logs=[
    log(~address=sharedAddress, ~logIndex=0, ~topic0=transferSighash),
    log(~address=sharedAddress, ~logIndex=1, ~topic0=depositSighash, ~indexed=[fromAddress]),
    log(~address=vaultOnlyAddress, ~logIndex=2, ~topic0=transferSighash),
  ],
)

let scenario = Scenario.make(
  ~configYaml=`
name: shared-address-routing
rollback_on_reorg: false
contracts:
  - name: Token
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
  - name: Vault
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Deposit(address indexed owner, uint256 amount)
chains:${served->ServedEvmChain.chainsYaml(
      ~hyperSync=[1],
      ~rpc=[],
      ~contracts=`
      - name: Token
        address: "${sharedAddress}"
      - name: Vault
        address:
          - "${sharedAddress}"
          - "${vaultOnlyAddress}"`,
    )}
`,
  ~schema=ServedEvmChain.routedSchema,
  ~handlers=ServedEvmChain.routedHandlers ++ `
const routedFrom = (event: Routable & { srcAddress: string }, name: string) =>
  routed(event, \`\${name} \${event.srcAddress}\`);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) =>
  context.Routed.set(routedFrom(event, "Token.Transfer")),
);
indexer.onEvent({ contract: "Vault", event: "Transfer" }, async ({ event, context }) =>
  context.Routed.set(routedFrom(event, "Vault.Transfer")),
);
indexer.onEvent({ contract: "Vault", event: "Deposit" }, async ({ event, context }) =>
  context.Routed.set(routedFrom(event, "Vault.Deposit")),
);
`,
)

let routed = (~logIndex, name, address) =>
  ServedEvmChain.routed(~chainId=1, ~blockNumber=10, ~logIndex, `${name} ${address}`)

describe("An address indexed by two contracts", () => {
  Async.it(
    "is asked of HyperSync in both contracts' selections, and its logs reach every contract that declares them",
    async t =>
      await served->ServedEvmChain.run(
        scenario,
        async indexer =>
          t.expect((
            served
            ->ServedEvmChain.takeHyperSyncQueries
            ->Array.map(query => query.filters),
            await indexer->ServedEvmChain.readRouted,
          )).toEqual((
            [
              [
                {
                  ServedEvmChain.address: [sharedAddress],
                  topics: [[transferSighash], [], [], []],
                },
                {
                  address: [sharedAddress, vaultOnlyAddress],
                  topics: [[transferSighash, depositSighash]->ServedEvmChain.normalize, [], [], []],
                },
              ],
            ],
            [
              routed(~logIndex=0, "Token.Transfer", sharedAddress),
              routed(~logIndex=0, "Vault.Transfer", sharedAddress),
              routed(~logIndex=1, "Vault.Deposit", sharedAddress),
              routed(~logIndex=2, "Vault.Transfer", vaultOnlyAddress),
            ]->ServedEvmChain.sorted,
          )),
      ),
  )
})

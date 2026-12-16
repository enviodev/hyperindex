open Vitest

// Covers the built onEvent registration: the handler-state fields
// (`handler`, `contractRegister`, `isWildcard`) registered via
// `indexer.onEvent` / `indexer.contractRegister` land on the built
// registration.
let parsed = InternalTestIndexer.fromUserApi(
  ~registerHandlers=true,
  ~configYaml=`
name: on-event-registration
contracts:
  - name: NftFactory
    events:
      - event: SimpleNftCreated(string name, address contractAddress)
  - name: SimpleNft
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 tokenId)
  - name: EventFiltersTest
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 amount)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: NftFactory
        address: "0xa2F6E6029638cCb484A2ccb6414499aD3e825CaC"
      - name: SimpleNft
      - name: EventFiltersTest
`,
  ~schema=`
type Token {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "SimpleNft", event: "Transfer" }, async ({ event, context }) => {
  context.Token.set({ id: event.params.tokenId.toString() });
});

indexer.contractRegister(
  { contract: "NftFactory", event: "SimpleNftCreated" },
  async ({ event, context }) => {
    context.chain.SimpleNft.add(event.params.contractAddress);
  },
);

indexer.onEvent(
  { contract: "EventFiltersTest", event: "Transfer", wildcard: true },
  async ({ event, context }) => {
    context.Token.set({ id: event.params.amount.toString() });
  },
);
`,
)

let getEvmRegistration = (~contractName, ~eventName) =>
  (parsed.registrations().compiled->Core.compiledChain(1->ChainId.fromInt)).events
  ->Array.find(registration =>
    registration.contractName === contractName && registration.eventName === eventName
  )
  ->Option.getOrThrow

describe("onEventRegistration handler-state fields", () => {
  it("propagates handler from onEvent into the event config", t => {
    let registration = getEvmRegistration(~contractName="SimpleNft", ~eventName="Transfer")
    t.expect(registration.handlerSlot->Option.isSome).toBe(true)
  })

  it("propagates contractRegister from indexer.contractRegister", t => {
    let registration = getEvmRegistration(~contractName="NftFactory", ~eventName="SimpleNftCreated")
    t.expect(registration.contractRegisterSlot->Option.isSome).toBe(true)
  })

  it("marks wildcard: true registrations as isWildcard", t => {
    let registration = getEvmRegistration(~contractName="EventFiltersTest", ~eventName="Transfer")
    t.expect(registration.isWildcard).toBe(true)
  })
})

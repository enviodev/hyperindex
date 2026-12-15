open Vitest

// Covers `HandlerRegister`'s multiple-registrations-per-event behaviour:
// every `onEvent` becomes its own registration, a `contractRegister` merges
// into a handler registration (either order) when their filters match, and
// unlimited wildcard registrations are allowed.

let config = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-register-test
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
  - name: ERC721
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
      - name: ERC721
        address: "0x2222222222222222222222222222222222222222"
`,
).config

// Single chain 137 (narrowing target). Used with `configMultichain` to verify
// that one registration resolved for the full chain set narrows to each chain.
let config137 = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-register-test-137
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 137
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
`,
).config

// The full chain set (1 + 137). Handlers register against this; a
// `finishRegistration` for either `config` (chain 1) or `config137` (chain 137)
// narrows to that chain (as a scenario registers once and narrows per run).
let configMultichain = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: handler-register-multichain
contracts:
  - name: ERC20
    events:
      - event: Transfer(address indexed from, address indexed to, uint256 value)
      - event: Approval(address indexed owner, address indexed spender, uint256 value)
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
  - id: 137
    start_block: 0
    contracts:
      - name: ERC20
        address: "0x1111111111111111111111111111111111111111"
`,
).config

// Each handler/contractRegister is a distinct function so registrations can be
// identified by reference in assertions.
let makeHandler = (): Internal.handler => %raw(`() => Promise.resolve()`)
let makeContractRegister = (): Internal.contractRegister => %raw(`() => Promise.resolve()`)

let setHandler = (~contractName="ERC20", ~eventName="Transfer", ~eventOptions=?, handler) =>
  HandlerRegister.setHandler(
    ~contractName,
    ~eventName,
    handler->(Utils.magic: Internal.handler => Internal.genericHandler<_>),
    ~eventOptions,
  )

let setContractRegister = (
  ~contractName="ERC20",
  ~eventName="Transfer",
  ~eventOptions=?,
  contractRegister,
) =>
  HandlerRegister.setContractRegister(
    ~contractName,
    ~eventName,
    contractRegister->(
      Utils.magic: Internal.contractRegister => Internal.genericContractRegister<_>
    ),
    ~eventOptions,
  )

// Registrations for the given event on chain 1, described as
// `(handlerLabel, contractRegisterLabel, index)` where labels resolve the
// stored function back to the ones registered below.
let describeRegistrations = (
  registrations: HandlerRegister.registrations,
  ~chainKey="1",
  ~contractName="ERC20",
  ~eventName="Transfer",
  ~labels: array<(Internal.handler, string)>,
  ~crLabels: array<(Internal.contractRegister, string)>,
) => {
  let handlerLabel = h =>
    labels->Array.find(((fn, _)) => fn === h)->Option.map(((_, label)) => label)->Option.getOr("?")
  let crLabel = cr =>
    crLabels
    ->Array.find(((fn, _)) => fn === cr)
    ->Option.map(((_, label)) => label)
    ->Option.getOr("?")

  (
    registrations.compiled->Core.compiledChain(
      chainKey->Int.fromString->Option.getOrThrow->ChainId.fromInt,
    )
  ).events
  ->Array.filter(reg => reg.contractName === contractName && reg.eventName === eventName)
  ->Array.map(reg => (
    reg.handlerSlot->Option.map(slot =>
      registrations->HandlerRegister.callbackAt(slot)->handlerLabel
    ),
    reg.contractRegisterSlot->Option.map(slot =>
      registrations->HandlerRegister.callbackAt(slot)->crLabel
    ),
    reg.index,
  ))
}

let register = fn => {
  HandlerRegister.resetOnEventRegistrations()
  HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
  fn()
  HandlerRegister.finishRegistration(~config)
}

describe("HandlerRegister multiple registrations", () => {
  it("keeps two onEvent handlers as separate registrations in registration order", t => {
    let h1 = makeHandler()
    let h2 = makeHandler()
    let registrations = register(
      () => {
        setHandler(h1)
        setHandler(h2)
      },
    )
    t.expect(
      registrations->describeRegistrations(~labels=[(h1, "h1"), (h2, "h2")], ~crLabels=[]),
    ).toEqual([(Some("h1"), None, 0), (Some("h2"), None, 1)])
  })

  it("merges a contractRegister into a handler with matching filter", t => {
    let h1 = makeHandler()
    let cr1 = makeContractRegister()
    let registrations = register(
      () => {
        setHandler(h1)
        setContractRegister(cr1)
      },
    )
    t.expect(
      registrations->describeRegistrations(~labels=[(h1, "h1")], ~crLabels=[(cr1, "cr1")]),
    ).toEqual([(Some("h1"), Some("cr1"), 0)])
  })

  it("merges a handler into an earlier contractRegister, keeping the handler's slot", t => {
    let h1 = makeHandler()
    let cr1 = makeContractRegister()
    let registrations = register(
      () => {
        setContractRegister(cr1)
        setHandler(h1)
      },
    )
    t.expect(
      registrations->describeRegistrations(~labels=[(h1, "h1")], ~crLabels=[(cr1, "cr1")]),
    ).toEqual([(Some("h1"), Some("cr1"), 0)])
  })

  it("does not merge a wildcard handler with a non-wildcard contractRegister", t => {
    let h1 = makeHandler()
    let cr1 = makeContractRegister()
    let registrations = register(
      () => {
        setHandler(~eventOptions={wildcard: true}, h1)
        setContractRegister(cr1)
      },
    )
    t.expect(
      registrations->describeRegistrations(~labels=[(h1, "h1")], ~crLabels=[(cr1, "cr1")]),
    ).toEqual([(Some("h1"), None, 0), (None, Some("cr1"), 1)])
  })

  it("allows multiple wildcard registrations sharing a signature", t => {
    let h1 = makeHandler()
    let h2 = makeHandler()
    let registrations = register(
      () => {
        setHandler(~contractName="ERC20", ~eventOptions={wildcard: true}, h1)
        setHandler(~contractName="ERC721", ~eventOptions={wildcard: true}, h2)
      },
    )
    t.expect((
      registrations->describeRegistrations(
        ~contractName="ERC20",
        ~labels=[(h1, "h1")],
        ~crLabels=[],
      ),
      registrations->describeRegistrations(
        ~contractName="ERC721",
        ~labels=[(h2, "h2")],
        ~crLabels=[],
      ),
    )).toEqual(([(Some("h1"), None, 0)], [(Some("h2"), None, 1)]))
  })

  it("narrows one registration to each requested chain", t => {
    // Register once against the full set (chains 1 + 137), then finish for each
    // chain separately without re-registering: both must materialize the
    // handler (the register-once, narrow-per-run case).
    let h1 = makeHandler()
    HandlerRegister.resetOnEventRegistrations()
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config=configMultichain)
    setHandler(h1)
    let registrations1 = HandlerRegister.finishRegistration(~config)
    let registrations137 = HandlerRegister.finishRegistration(~config=config137)
    t.expect((
      registrations1->describeRegistrations(~chainKey="1", ~labels=[(h1, "h1")], ~crLabels=[]),
      registrations137->describeRegistrations(~chainKey="137", ~labels=[(h1, "h1")], ~crLabels=[]),
    )).toEqual(([(Some("h1"), None, 0)], [(Some("h1"), None, 0)]))
  })

  it("replays pre-registered handlers in source order, not reversed", t => {
    // Handlers imported before `startRegistration` are queued in `preRegistered`
    // and replayed at start. That replay order is the dispatch order, so two
    // handlers on one event must keep their source order (h1 before h2).
    let h1 = makeHandler()
    let h2 = makeHandler()
    HandlerRegister.resetOnEventRegistrations()
    setHandler(h1)
    setHandler(h2)
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    let registrations = HandlerRegister.finishRegistration(~config)
    t.expect(
      registrations->describeRegistrations(~labels=[(h1, "h1"), (h2, "h2")], ~crLabels=[]),
    ).toEqual([(Some("h1"), None, 0), (Some("h2"), None, 1)])
  })

  // A queued call fails when `startRegistration` replays it, under that
  // function's stack: the error carries the stack of the call instead, which
  // leads to the line in the handler file.
  it("fails a replayed registration with the stack of the call that made it", t => {
    HandlerRegister.resetOnEventRegistrations()
    setHandler(~eventName="Nonexistent", makeHandler())
    let stack = try {
      HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
      None
    } catch {
    | JsExn(error) => error->JsExn.stack
    }
    t.expect(
      stack->Option.map(
        stack => (
          stack->String.includes("HandlerRegister_test.res.mjs"),
          stack->String.includes("startRegistration"),
        ),
      ),
    ).toEqual(Some((true, false)))
  })

  // A registration matching no configured chain can never be dispatched, so it
  // is reported at the call site instead of silently doing nothing.
  it("throws when the event is not configured on the contract", t => {
    HandlerRegister.resetOnEventRegistrations()
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    t->toThrowErrorEqual(
      () => setHandler(~eventName="Nonexistent", makeHandler()),
      `Event "Nonexistent" is not configured on contract "ERC20", so its handler would never run. Add it to your config, or remove the registration. Configured events on "ERC20": "Approval", "Transfer".`,
    )
  })

  it("throws when the contract is not configured on any chain", t => {
    HandlerRegister.resetOnEventRegistrations()
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    t->toThrowErrorEqual(
      () => setContractRegister(~contractName="Missing", makeContractRegister()),
      `Contract "Missing" is not configured on any chain, so its handler for "Transfer" would never run. Add it to your config, or remove the registration. Configured contracts: "ERC20", "ERC721".`,
    )
  })
})

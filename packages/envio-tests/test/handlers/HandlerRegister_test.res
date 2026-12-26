open Vitest

// Covers what `HandlerRegister` does in JavaScript: the order it replays
// queued calls in, and the errors it raises at the call site. How Rust compiles
// the calls into registrations (merging, wildcards, narrowing per chain) is
// tested in `packages/cli/src/indexer/registration.rs`.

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

describe("HandlerRegister", () => {
  it("replays pre-registered handlers in source order, not reversed", t => {
    // Handlers imported before `startRegistration` are queued in `preRegistered`
    // and replayed at start. That replay order is the dispatch order, so two
    // handlers on one event must keep their source order (h1 before h2).
    let h1 = makeHandler()
    let h2 = makeHandler()
    HandlerRegister.resetRegistration()
    setHandler(h1)
    setHandler(h2)
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    let registrations = HandlerRegister.finishRegistration(~config, ~readsIsPreload=false)
    t.expect(registrations.callbacks).toEqual(
      [h1, h2]->(Utils.magic: array<Internal.handler> => array<unknown>),
    )
  })

  // A queued call fails when `startRegistration` replays it, under that
  // function's stack: the error carries the stack of the call instead, which
  // leads to the line in the handler file.
  it("fails a replayed registration with the stack of the call that made it", t => {
    HandlerRegister.resetRegistration()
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
    HandlerRegister.resetRegistration()
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    t->toThrowErrorEqual(
      () => setHandler(~eventName="Nonexistent", makeHandler()),
      `Event "Nonexistent" is not configured on contract "ERC20", so its handler would never run. Add it to your config, or remove the registration. Configured events on "ERC20": "Approval", "Transfer".`,
    )
  })

  it("throws when the contract is not configured on any chain", t => {
    HandlerRegister.resetRegistration()
    HandlerRegister.startRegistration(~logger=Logger.makeInMemory(), ~config)
    t->toThrowErrorEqual(
      () => setContractRegister(~contractName="Missing", makeContractRegister()),
      `Contract "Missing" is not configured on any chain, so its handler for "Transfer" would never run. Add it to your config, or remove the registration. Configured contracts: "ERC20", "ERC721".`,
    )
  })
})

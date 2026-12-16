// A no-param EVM event config, built the way `EventConfigBuilder` builds a real
// one, for tests that need an event without an ABI behind it.

let evm = (~contractName="ERC20") => {
  let eventConfig: Internal.evmEventConfig = {
    contractName,
    name: "EventWithoutFields",
    paramsRawEventSchema: EventConfigBuilder.buildParamsSchema([]),
    sighash: Some("0xcf16a92280c1bbb43f72d31126b724d508df2877835849e8744017ab36a9b47f"),
    topicCount: 1,
    paramsMetadata: [],
  }
  (eventConfig :> Internal.eventConfig)
}

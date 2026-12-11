// Every contract past one address is client-filtered: queried address-free, so
// no partition's set holds its addresses and the chain-wide store alone decides.
// SimulateSource_test runs the same items by partition.
let _ = SimulateRouting.run(~environment=dict{"ENVIO_CLIENT_FILTER_ADDRESS_THRESHOLD": "1"})

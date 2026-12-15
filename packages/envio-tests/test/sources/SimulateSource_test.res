// One address per partition, so an item can pair addresses of two partitions.
// SimulateSourceClientFilter_test runs the same items client-filtered.
let _ = SimulateRouting.run(
  ~environment=dict{"MAX_PARTITION_SIZE": "1", "ENVIO_CLIENT_FILTER_ADDRESS_THRESHOLD": "1000"},
)

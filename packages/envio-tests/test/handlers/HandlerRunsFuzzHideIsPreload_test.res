// Random handlers that read `context.isPreload` where their source doesn't show it. See `RandomHandlerRuns`.
RandomHandlerRuns.test(
  ~basePort=18880,
  [
    {
      name: "in small batches of handlers that hide isPreload",
      number: 9,
      fullBatchSize: 4,
      maxReorgDepth: 1000,
      perChain: false,
      handlers: HideIsPreload,
      events: Mixed,
    },
    {
      name: "in large batches of rows per chain and handlers that hide isPreload",
      number: 10,
      fullBatchSize: 5000,
      maxReorgDepth: 1000,
      perChain: true,
      handlers: HideIsPreload,
      events: Mixed,
    },
  ],
)

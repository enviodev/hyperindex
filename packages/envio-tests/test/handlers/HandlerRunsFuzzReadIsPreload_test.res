// Random handlers that read `context.isPreload`. See `RandomHandlerRuns`.
RandomHandlerRuns.test(
  ~basePort=18860,
  [
    {
      name: "in small batches of handlers that read isPreload",
      number: 2,
      fullBatchSize: 4,
      maxReorgDepth: 1000,
      perChain: false,
      handlers: ReadIsPreload,
      events: Mixed,
    },
    {
      name: "in large batches of handlers that read isPreload",
      number: 4,
      fullBatchSize: 5000,
      maxReorgDepth: 1000,
      perChain: false,
      handlers: ReadIsPreload,
      events: Mixed,
    },
    {
      name: "in small batches of rows per chain and handlers that read isPreload",
      number: 6,
      fullBatchSize: 7,
      maxReorgDepth: 1000,
      perChain: true,
      handlers: ReadIsPreload,
      events: Mixed,
    },
    {
      name: "in small batches of rows per chain, pruning history",
      number: 8,
      fullBatchSize: 5,
      maxReorgDepth: 12,
      perChain: true,
      handlers: ReadIsPreload,
      events: Mixed,
    },
  ],
)

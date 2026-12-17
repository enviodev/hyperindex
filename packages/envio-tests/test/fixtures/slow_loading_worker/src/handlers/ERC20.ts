import { indexer } from "envio";

// Loading takes as long as a module that fetches what it needs before it
// registers: long enough that a supervisor can die while it is going on.
await new Promise((resolve) => setTimeout(resolve, 600_000));

indexer.onEvent({ contract: "ERC20", event: "Transfer" }, async ({ event, context }) => {
  context.Transfer.set({ id: `${event.chainId}-${event.block.number}-${event.logIndex}` });
});

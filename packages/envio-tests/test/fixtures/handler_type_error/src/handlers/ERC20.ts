import { indexer } from "envio";

indexer.onEvent({ contract: "ERC20", event: "Transfer" }, async ({ event, context }) => {
  // A number where the schema says ID: the type check rejects it.
  context.Transfer.set({ id: event.block.number });
});

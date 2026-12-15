import { indexer } from "envio";

// How many times this copy's handler ran.
export let handled = 0;

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  handled += 1;
  const total = await context.Total.get("total");
  context.Total.set({ id: "total", value: (total?.value ?? 0n) + event.params.value });
});

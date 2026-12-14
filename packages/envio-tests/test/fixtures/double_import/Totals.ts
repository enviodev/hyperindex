import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const total = await context.Total.get("total");
  context.Total.set({ id: "total", value: (total?.value ?? 0n) + event.params.value });
});

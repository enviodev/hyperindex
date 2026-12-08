import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "module" }, async ({ event, context }) => {
  context.Lazy.set({
    id: event.params.to,
    balance: event.params.value,
    kind: "open",
  });
});

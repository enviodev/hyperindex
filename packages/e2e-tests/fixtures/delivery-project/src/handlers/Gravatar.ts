import { indexer, createEffect, S } from "envio";

// Posts each new gravatar to the test's webhook, which answers 500 when it
// wants the delivery retried.
const notifyGravatar = createEffect(
  {
    name: "notifyGravatar",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { id: S.string, owner: S.string },
    rateLimit: false,
    timeout: { seconds: 5 },
    retry: {
      backoff: { initial: { milliseconds: 200 }, factor: 2, max: { seconds: 2 } },
      giveUpAfter: "never",
    },
  },
  async ({ input }) => {
    const response = await fetch(`http://127.0.0.1:${process.env.WEBHOOK_PORT}/`, {
      method: "POST",
      body: input.id,
    });
    if (!response.ok) throw new Error(`Webhook answered HTTP ${response.status}`);
  },
);

indexer.onEvent({ contract: "Gravatar", event: "NewGravatar" }, async ({ event, context }) => {
  const id = event.params.id.toString();
  context.Gravatar.set({ id, owner: event.params.owner });
  await context.effect(notifyGravatar, { id, owner: event.params.owner });
});

import { createEffect, indexer, S } from "envio";

const getPriceAtBlock = createEffect(
  { name: "getPriceAtBlock", input: S.number, output: S.bigint, rateLimit: false },
  async ({ input: blockNumber }) => {
    // Stands for a request to a price API.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return BigInt(1_000 + (blockNumber % 100));
  },
);

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const { from, value } = event.params;
  const [price, account] = await Promise.all([
    context.effect(getPriceAtBlock, event.block.number),
    context.Account.get(from),
  ]);
  context.Account.set({ id: from, spentUsd: (account?.spentUsd ?? 0n) + value * price });
});

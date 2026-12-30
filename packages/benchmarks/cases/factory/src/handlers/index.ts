import { indexer } from "envio";

indexer.contractRegister({ contract: "Factory", event: "PoolCreated" }, async ({ event, context }) => {
  context.chain.Pool.add(event.params.pool);
});

indexer.onEvent({ contract: "Factory", event: "PoolCreated" }, async ({ event, context }) => {
  const { pool, token0, token1 } = event.params;
  context.Pool.set({ id: pool, token0, token1, swaps: 0, volume0: 0n });
});

indexer.onEvent({ contract: "Pool", event: "Swap" }, async ({ event, context }) => {
  const pool = await context.Pool.getOrThrow(event.srcAddress);
  context.Pool.set({ ...pool, swaps: pool.swaps + 1, volume0: pool.volume0 + event.params.amount0 });
});

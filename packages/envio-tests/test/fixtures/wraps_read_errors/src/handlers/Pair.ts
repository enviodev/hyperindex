import { indexer, type Pool, type Token } from "envio";

indexer.onEvent({ contract: "Pair", event: "Seed" }, async ({ event, context }) => {
  for (let row = 0; row < Number(event.params.rows); row++) {
    context.Pool.set({ id: String(row), swaps: 0 });
    context.Token.set({ id: String(row), swaps: 0 });
  }
});

const loadPool = async (context: { Pool: { getOrThrow: (id: string) => Promise<Pool> } }, id: string) => {
  try {
    return await context.Pool.getOrThrow(id);
  } catch {
    throw new Error("no pool " + id);
  }
};

const loadToken = async (context: { Token: { getOrThrow: (id: string) => Promise<Token> } }, id: string) => {
  try {
    return await context.Token.getOrThrow(id);
  } catch {
    throw new Error("no token " + id);
  }
};

// Whatever fails the first leaves the second failing with nobody waiting for it.
indexer.onEvent({ contract: "Pair", event: "Swap" }, async ({ event, context }) => {
  const id = String(event.params.row);
  const readingPool = loadPool(context, id);
  const readingToken = loadToken(context, id);
  const pool = await readingPool;
  const token = await readingToken;
  context.Pool.set({ ...pool, swaps: pool.swaps + 1 });
  context.Token.set({ ...token, swaps: token.swaps + 1 });
});

// Nobody handles its error, which ends the indexer.
indexer.onEvent({ contract: "Pair", event: "Reject" }, async ({ context }) => {
  context.log.info("before the rejection");
  void Promise.reject(new Error("nobody handles this"));
  await new Promise((resolve) => setTimeout(resolve, 50));
});

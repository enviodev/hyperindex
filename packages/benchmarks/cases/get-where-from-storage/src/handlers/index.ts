import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const { from, value } = event.params;

  // An owner has 4 positions at most.
  const id = `${from}-${value % 4n}`;
  const positions = await context.Position.getWhere({ owner: { _eq: from } });
  const position = positions.find((it) => it.id === id);

  context.Position.set({ id, owner: from, amount: (position?.amount ?? 0n) + value });
  context.Owner.set({ id: from, total: positions.reduce((sum, it) => sum + it.amount, value) });
});

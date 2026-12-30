import { indexer } from "envio";

indexer.onEvent({ contract: "ERC20", event: "Transfer" }, async ({ event, context }) => {
  const { from, value } = event.params;
  const account = await context.Account.getOrCreate({ id: from, count: 0, sum: 0n });
  // Only the row above names this one, and every event of the account changes the name.
  const entry = await context.Entry.getOrCreate({ id: `${from}-${account.count}`, sum: 0n });
  context.Entry.set({ ...entry, sum: entry.sum + value });
  context.Account.set({ ...account, count: account.count + 1, sum: account.sum + entry.sum + value });
});

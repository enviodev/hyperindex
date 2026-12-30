import { indexer } from "envio";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const { from, value } = event.params;

  const global = await context.Global.getOrCreate({ id: "global", transfers: 0, volume: 0n });
  context.Global.set({ ...global, transfers: global.transfers + 1, volume: global.volume + value });

  const hour = Math.floor(event.block.timestamp / 3600);
  const hourly = await context.HourlyStats.getOrCreate({ id: `${hour}`, hour, transfers: 0, volume: 0n });
  context.HourlyStats.set({ ...hourly, transfers: hourly.transfers + 1, volume: hourly.volume + value });

  const account = await context.Account.getOrCreate({ id: from, sent: 0n, transfers: 0 });
  context.Account.set({ ...account, sent: account.sent + value, transfers: account.transfers + 1 });
});

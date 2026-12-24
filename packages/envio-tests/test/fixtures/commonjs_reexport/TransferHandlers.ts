import module from "node:module";
import { indexer } from "envio";

// Node 22.15 to 22.18 and 24.0 to 24.4 give a resolve hook the conditions of a
// `require()` as a Set, later versions as an array. The last hook registered
// runs first, so envio's sees the Set on any version.
module.registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(specifier, { ...context, conditions: new Set(context.conditions) as unknown as string[] }),
});
const { price } = await import("./reexport.cjs");

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  context.Transfer.set({ id: `${event.chainId}_${event.block.number}_${event.logIndex}`, price });
});

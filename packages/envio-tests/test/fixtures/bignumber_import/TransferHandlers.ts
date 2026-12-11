import { indexer, BigDecimal } from "envio";
// The project's own `bignumber.js`, which envio redirects to its BigDecimal.
import BigNumber from "bignumber.js";
// A dependency that imports `bignumber.js` itself, and keeps the npm package.
import { quote } from "price-feed";

indexer.onEvent({ contract: "Token", event: "Transfer" }, async ({ event, context }) => {
  const amount = new BigNumber(event.params.value.toString()).div(4);
  context.Transfer.set({
    id: `${event.chainId}_${event.block.number}_${event.logIndex}`,
    amount,
    isEnvioBigDecimal: amount instanceof BigDecimal,
    dependencyIsEnvioBigDecimal: quote("1") instanceof BigDecimal,
  });
});

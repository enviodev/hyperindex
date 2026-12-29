import { indexer } from "envio";

// Only `config.factory.yaml` has the contracts.
if (process.env.TEST_FACTORY) {
  indexer.contractRegister({ contract: "Factory", event: "Created" }, async ({ event, context }) => {
    if (context.chain.id === 137 && event.block.number === 15) {
      throw new Error("the token of block 15 is bad");
    }
    context.chain.Token.add(event.params.token);
  });
}
if (process.env.TEST_ON_ROLLBACK_THROWS) {
  indexer.onEvent({ contract: "Factory", event: "Created" }, async () => {});
}

import { indexer } from "envio";

type Unchecked = never;

indexer.onEvent(
  { contract: "Token", event: "Transfer", where: { parmas: {} } as Unchecked },
  async () => {},
);

// The fields of `indexer` a handler file sees: the public surface, listed by
// `Object.keys` and named in the error for an unknown one.
// https://github.com/enviodev/hyperindex/issues/1979
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: indexer-fields
chains:
  - id: 1
    start_block: 1
    contracts:
      - name: Noop
        address: "0x0b2F78c5Bf6d9c12EE1225d5f374Aa91204580C3"
        events:
          - event: "EmptyEvent()"
`,
  ~schema=`
type Probe {
  id: ID!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Noop", event: "EmptyEvent" }, async () => {});
`,
  ~test=`
import { describe, it } from "vitest";
import { indexer } from "envio";

describe("indexer", () => {
  it("lists its fields on EVM", (t) => {
    t.expect(Object.keys(indexer)).toEqual([
      "name",
      "description",
      "chainIds",
      "chains",
      "onEvent",
      "contractRegister",
      "onBlock",
      "onTransaction",
      "onRollback",
    ]);
  });
});
`,
)

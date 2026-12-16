// An indexed param of a dynamic type (struct, array) is only its keccak256
// topic hash on chain, and that hash, a hex string, is what a handler reads as
// `event.params.<name>` (pinned by test/handlers/EventDecodingServed_test.res:
// "An indexed struct is only its hash on chain"). The generated type has to say
// so too. Today it describes the decoded struct / array instead, so
// `event.params.indexedStruct.owner` type-checks and is `undefined` at runtime.
let _ = InternalTestIndexer.fromUserApi(
  ~configYaml=`
name: indexed-dynamic-param-type
chains:
  - id: 1
    start_block: 0
    contracts:
      - name: Shapes
        address: "0x1111111111111111111111111111111111111111"
        events:
          - event: StructEvent((address owner, uint256 amount) indexed indexedStruct, uint256[] indexed ids, uint256 plain)
`,
  ~schema=`
type Seen {
  id: ID!
  structHash: String!
  idsHash: String!
}
`,
  ~handlers=`
import { indexer } from "envio";

indexer.onEvent({ contract: "Shapes", event: "StructEvent" }, async ({ event, context }) => {
  // What the indexer delivers for an indexed struct / array: the topic hash.
  const structHash: string = event.params.indexedStruct;
  const idsHash: string = event.params.ids;
  context.Seen.set({ id: "1", structHash, idsHash });
});
`,
  ~test=`
import { describe, it } from "vitest";
import { createTestIndexer } from "envio";

const structHash = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef";
const idsHash = "0x1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8";

describe("an indexed struct and an indexed array", () => {
  it("are typed as the topic hash the handler receives", async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: "Shapes",
              event: "StructEvent",
              params: { indexedStruct: structHash, ids: idsHash, plain: 1n },
            },
          ],
        },
      },
    });
    t.expect(await indexer.Seen.getOrThrow("1")).toEqual({ id: "1", structHash, idsHash });
  });
});
`,
)

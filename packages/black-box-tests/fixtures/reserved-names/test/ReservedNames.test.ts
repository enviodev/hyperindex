import { describe, it } from "vitest";
import { createTestIndexer, type Lazy, TestHelpers } from "envio";

const { Addresses } = TestHelpers;

describe("keyword names", () => {
  it("indexes an event, entity and enum named after language keywords", async (t) => {
    const indexer = createTestIndexer();
    const to = Addresses.defaultAddress;

    await indexer.process({
      chains: {
        1: {
          simulate: [{ contract: "Token", event: "module", params: { to, value: 5n } }],
        },
      },
    });

    const expected: Lazy = { id: to, balance: 5n, kind: "open" };
    t.expect(await indexer.Lazy.getOrThrow(to)).toEqual(expected);
  });
});

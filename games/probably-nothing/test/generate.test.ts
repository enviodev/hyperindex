import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHAPTERS, chapterById, specFor } from "../shared/chapters.ts";
import { answerColumn, assertSafeSpec, ENVIO_VERSION, generateIndexer } from "../shared/generate.ts";
import type { IndexerSpec, Measure } from "../shared/types.ts";

const jpegs = specFor(chapterById("jpegs")!, { contract: 1, event: 0, measure: 1 });
const withMeasure = (measure: Measure): IndexerSpec => ({ ...jpegs, measure });

describe("generateIndexer", () => {
  it("writes a whole project", () => {
    expect(generateIndexer(jpegs)).toEqual({
      "config.yaml": `# yaml-language-server: $schema=./node_modules/envio/evm.schema.json
name: jpegs-101
contracts:
  - name: Otherdeed
    events:
      - event: "Transfer(address indexed from, address indexed to, uint256 indexed tokenId)"
chains:
  - id: 1
    start_block: 14672945
    end_block: 14690000
    contracts:
      - name: Otherdeed
        address: "0x34d85c9CDeB23FA97cb08333b511ac86E1C4E258"
`,
      "schema.graphql": `type Answer {
  id: ID!
  wallets: Int!
}

type Wallet {
  id: ID!
}
`,
      "src/handlers/handlers.ts": `import { indexer } from "envio";

indexer.onEvent(
  { contract: "Otherdeed", event: "Transfer" },
  async ({ event, context }) => {
    const id = String(event.params.to);
    const [seen, answer] = await Promise.all([
      context.Wallet.get(id),
      context.Answer.getOrCreate({ id: "answer", wallets: 0 }),
    ]);
    if (seen) return;
    context.Wallet.set({ id });
    context.Answer.set({ ...answer, wallets: answer.wallets + 1 });
  },
);
`,
      "package.json": `{
  "name": "jpegs-101",
  "type": "module",
  "private": true,
  "scripts": {
    "dev": "envio dev",
    "start": "envio start",
    "codegen": "envio codegen"
  },
  "dependencies": {
    "envio": "3.21.0"
  },
  "devDependencies": {
    "@types/node": "^26.6.12"
  }
}
`,
      "tsconfig.json": expect.stringContaining('"include": [\n    "src",\n    "envio-env.d.ts"\n  ]'),
    });
  });

  it.each([
    [{ kind: "count" }, "count", "count: Int!", "count: answer.count + 1"],
    [{ kind: "sum", param: "tokenId", decimals: 0, unit: "" }, "total", "total: BigInt!", "total: answer.total + event.params.tokenId"],
    [{ kind: "unique", param: "from" }, "wallets", "wallets: Int!", "String(event.params.from)"],
  ] satisfies [Measure, string, string, string][])("measures %o in Answer.%s", (measure, column, field, change) => {
    const spec = withMeasure(measure);
    const files = generateIndexer(spec);
    expect([answerColumn(spec), files["schema.graphql"].includes(field), files["src/handlers/handlers.ts"].includes(change)]).toEqual([column, true, true]);
  });

  it("follows the head when there is no end block", () => {
    const { endBlock: _, ...following } = jpegs;
    expect(generateIndexer(following)["config.yaml"]).toBe(generateIndexer(jpegs)["config.yaml"].replace("    end_block: 14690000\n", ""));
  });

  it("asks for the version of envio the game runs", () => {
    const { version } = JSON.parse(readFileSync(new URL("../node_modules/envio/package.json", import.meta.url), "utf8"));
    expect(ENVIO_VERSION).toBe(version);
  });
});

describe("specFor", () => {
  it("counts wallets by the parameter that is one", () => {
    const counted = CHAPTERS.flatMap((chapter) =>
      (chapter.question?.contracts ?? []).flatMap((option, contract) =>
        option.events.flatMap((_, event) =>
          chapter.question!.measures.flatMap((_, measure) => {
            const spec = specFor(chapter, { contract, event, measure });
            return spec.measure.kind === "unique" ? [`${spec.contract.name}.${spec.event.split("(")[0]} ${spec.measure.param}`] : [];
          }),
        ),
      ),
    );
    expect(counted).toMatchInlineSnapshot(`
      [
        "TheDAO.Voted voter",
        "TheDAO.CreatedToken to",
        "TheDAO.Approval _owner",
        "ReplaySafeSplit.Transfer from",
        "SaleClockAuction.AuctionCreated tokenId",
        "SaleClockAuction.AuctionSuccessful winner",
        "CryptoKitties.Transfer from",
        "CryptoKitties.Birth owner",
        "CryptoKitties.Pregnant owner",
        "YAMv1.Transfer from",
        "YAMv1.Rebase epoch",
        "YAMv1.Mint to",
        "SushiToken.Transfer from",
        "BoredApeYachtClub.Transfer to",
        "BoredApeYachtClub.Approval owner",
        "Otherdeed.Transfer to",
        "Otherdeed.ApprovalForAll owner",
        "WormholeUST.Transfer from",
        "WormholeUST.Approval owner",
        "CurveUSTPool.TokenExchangeUnderlying buyer",
        "RocketPoolETH.Transfer from",
        "DepositContract.DepositEvent pubkey",
        "WETH.Withdrawal src",
        "FTT.Transfer from",
        "FTT.Approval owner",
        "StealthKeyRegistry.StealthKeyChanged registrant",
        "Umbra.Announcement receiver",
        "Umbra.TokenWithdrawal receiver",
        "WETH.Deposit dst",
        "EntryPoint.UserOperationEvent sender",
        "EntryPoint.AccountDeployed sender",
      ]
    `);
  });

  it("starts behind the head it is given", () => {
    const head = chapterById("head")!;
    const { startBlock, endBlock } = specFor(head, head.question!.answer, 30_000_000);
    expect({ startBlock, endBlock }).toEqual({ startBlock: 29_995_000, endBlock: undefined });
  });
});

describe("assertSafeSpec", () => {
  it("lets through everything the machine and the telephone book can build", () => {
    const specs = CHAPTERS.flatMap((chapter) =>
      (chapter.question?.contracts ?? []).flatMap((option, contract) =>
        option.events.flatMap((_, event) => chapter.question!.measures.map((_, measure) => specFor(chapter, { contract, event, measure }))),
      ),
    );
    expect(specs.map(assertSafeSpec)).toEqual(specs);
  });

  const event = (signature: string) => ({ ...jpegs, event: signature, measure: { kind: "count" } });
  it.each([
    ["nothing", null, "the request is empty."],
    ["a path as id", { ...jpegs, id: "../../etc" }, "its id must be lowercase letters, digits and dashes."],
    ["SQL as id", { ...jpegs, id: 'a"; drop schema public' }, "its id must be lowercase letters, digits and dashes."],
    ["text as chain", { ...jpegs, chainId: "1\nrpc: evil" }, "the chain id must be a number."],
    ["YAML in a contract name", { ...jpegs, contract: { ...jpegs.contract, name: "A\nhandlers: /tmp" } }, "the contract name must be plain letters and digits."],
    ["code in a contract name", { ...jpegs, contract: { ...jpegs.contract, name: '" }); process.exit(); ({ a: "' } }, "the contract name must be plain letters and digits."],
    ["an address that closes its quotes", { ...jpegs, contract: { ...jpegs.contract, address: `${jpegs.contract.address}"` } }, "the address must be 0x and 40 hex digits."],
    ["a newline after an address", { ...jpegs, contract: { ...jpegs.contract, address: `${jpegs.contract.address}\n` } }, "the address must be 0x and 40 hex digits."],
    ["code in an event name", event('A", x: "(uint256 a)'), "the event signature can't be read. Events with tuples aren't supported."],
    ["a YAML escape in an event", event('A(uint256 \\u0022 a)'), "the event signature can't be read. Events with tuples aren't supported."],
    ["a tuple", event("A((uint256 a) b)"), "the event signature can't be read. Events with tuples aren't supported."],
    ["a type that isn't one", event("A(process a)"), 'the event has a parameter of type "process".'],
    ["a parameter without a name", event("A(uint256)"), "every event parameter needs a name."],
    ["a measure that isn't one", { ...jpegs, measure: { kind: "eval" } }, "pick what to measure."],
    ["code as the parameter to measure", { ...jpegs, measure: { kind: "unique", param: "to); process.exit(" } }, 'the event has no "to); process.exit(".'],
    ["YAML in a block number", { ...jpegs, startBlock: "1\nrpc: evil" }, "block numbers must be whole numbers."],
    ["a block number before the first", { ...jpegs, endBlock: -1 }, "block numbers must be whole numbers."],
  ])("refuses %s", (_, spec, reason) => {
    expect(() => assertSafeSpec(spec)).toThrow(new Error(`This indexer can't be built: ${reason}`));
  });
});

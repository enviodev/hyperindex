import { describe, expect, it } from "vitest";
import { CHAPTERS, chapterById, specFor } from "../shared/chapters.ts";
import { cleanName, shortAddress } from "../shared/clean.ts";
import { assertSafeSpec, generateIndexer } from "../shared/generate.ts";
import { chapterOfPiece, MOST_ROWS, PIECES, readPiece, rowsOf, type Piece } from "../shared/pieces.ts";
import { researchSpec } from "../shared/presets.ts";
import type { IndexerSpec } from "../shared/types.ts";

const LOOKED_UP = { name: "Frog", address: "0x6982508145454Ce325dDbE47a25d4ec3d2311933", chainId: 1, startBlock: 17_046_105, endBlock: 17_246_105, events: [{ signature: "Transfer(address indexed from, address indexed to, uint256 value)" }] };
const pieces = Object.values(PIECES);
const specOf = (piece: Piece): IndexerSpec => {
  const chapter = chapterById(chapterOfPiece(piece.id));
  return chapter?.question ? specFor(chapter, chapter.question.answer, undefined, true) : researchSpec(LOOKED_UP, 0, true);
};

describe("pieces", () => {
  it("there is one for every question, and one for whatever somebody looks up", () => {
    expect(Object.keys(PIECES).sort()).toEqual([...CHAPTERS.filter(({ question }) => question).map(({ id }) => id), "dyor"].sort());
  });

  it.each(pieces)("$name is explained in at most 20 words, and shows code it really runs", (piece) => {
    const files = Object.values(generateIndexer(specOf(piece)));
    const lines = piece.snippet.split("\n");
    expect({
      words: piece.plain.split(/\s+/).length <= 20,
      lines: lines.length >= 4 && lines.length <= 8,
      isInAFile: files.some((file) => file?.includes(piece.snippet)),
      docs: piece.docs.startsWith("https://docs.envio.dev/docs/HyperIndex/"),
    }).toEqual({ words: true, lines: true, isInAFile: true, docs: true });
  });

  it.each(pieces)("$name leaves the machine it goes into as it was", (piece) => {
    const { piece: id, ...plain } = specOf(piece);
    const [before, after] = [generateIndexer(plain), generateIndexer({ ...plain, piece: id! })];
    expect(after["src/handlers/handlers.ts"]).toBe(before["src/handlers/handlers.ts"]);
    expect(after["schema.graphql"].startsWith(before["schema.graphql"])).toBe(true);
    expect(before["config.yaml"].split("\n").filter((line) => !after["config.yaml"].includes(line))).toEqual([]);
  });

  it("the Market Bell adds the contract that opens stalls, and one without an address for the stalls", () => {
    expect(generateIndexer(specOf(PIECES.defi!))["config.yaml"]).toBe(`# yaml-language-server: $schema=./node_modules/envio/evm.schema.json
name: defi-011-stalls
contracts:
  - name: YAMv1
    events:
      - event: "Rebase(uint256 epoch, uint256 prevYamsScalingFactor, uint256 newYamsScalingFactor)"
  - name: UniswapFactory
    events:
      - event: "PairCreated(address indexed token0, address indexed token1, address pair, uint256 index)"
  - name: Stall
    events:
      - event: "Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)"
chains:
  - id: 1
    start_block: 10636560
    end_block: 10700000
    contracts:
      - name: YAMv1
        address: "0x0e2298E3B3390e3b945a5456fBf59eCc3f55DA16"
      - name: UniswapFactory
        address: "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f"
      - name: Stall
`);
  });

  it("the Junction adds four chains, from their newest blocks on", () => {
    const config = generateIndexer(specOf(PIECES.head!))["config.yaml"];
    expect(config.match(/- id: \d+\n    start_block: \w+/g)).toEqual([
      "- id: 1\n    start_block: 26694000",
      ...[8453, 42161, 10, 137].map((id) => `- id: ${id}\n    start_block: latest`),
    ]);
  });
});

describe("assertSafeSpec with a piece", () => {
  it("lets every piece into its own machine", () => {
    const specs = pieces.map(specOf);
    expect(specs.map(assertSafeSpec)).toEqual(specs);
  });

  const defi = specOf(PIECES.defi!);
  const head = specOf(PIECES.head!);
  const choir = specOf(PIECES.dyor!);
  it.each([
    ["one that doesn't exist", { ...defi, piece: "eval" }, "there is no such piece."],
    ["one that is every object's", { ...defi, piece: "constructor" }, "there is no such piece."],
    ["one that isn't text", { ...defi, piece: { id: "stalls" } }, "there is no such piece."],
    ["another chapter's", { ...defi, id: "defi-011-till", piece: "till" }, "The Till Bell doesn't fit this machine."],
    ["one under the id of a run without it", { ...defi, id: "defi-011" }, "The Market Bell doesn't fit this machine."],
    ["other blocks", { ...defi, startBlock: 1 }, "The Market Bell doesn't fit this machine."],
    ["another contract", { ...defi, contract: { ...defi.contract, name: "UniswapFactory" } }, "The Market Bell doesn't fit this machine."],
    ["anything extra", { ...defi, alsoChains: [{ id: 1 }] }, "The Market Bell doesn't fit this machine."],
    ["an end where there is none", { ...head, endBlock: 5 }, "The Junction doesn't fit this machine."],
    ["the Choir in a chapter's machine", { ...choir, id: "dao-000-choir" }, "The Choir doesn't fit this machine."],
    ["the Choir without an end", { ...choir, endBlock: undefined }, "The Choir doesn't fit this machine."],
  ])("refuses %s", (_, spec, reason) => {
    expect(() => assertSafeSpec(spec)).toThrow(new Error(`This indexer can't be built: ${reason}`));
  });

  it("lets the Junction start wherever the head is", () => {
    const spec = { ...head, startBlock: 30_000_000 };
    expect(assertSafeSpec(spec)).toEqual(spec);
  });
});

describe("readPiece", () => {
  it("reads the Dollhouse Key's entities, and nothing else gets rows from it", async () => {
    const wallet = (digit: string) => `0x${digit.repeat(40)}`;
    const houses = [{ id: wallet("a"), deeds: 9, most: 12 }, { id: wallet("b"), deeds: 0, most: 7 }];
    const asked: string[] = [];
    const found = await readPiece(specOf(PIECES.jpegs!), async ({ entity, orderBy }) => {
      asked.push(`${entity} by ${orderBy}`);
      return entity === "Street" ? [{ id: "street", lightsOn: 25743 }] : houses;
    });
    const progress = { piece: "dollhouses" as const, rows: found!.rows };
    expect({ asked, fact: found!.fact, rows: rowsOf(progress, "dollhouses"), others: rowsOf(progress, "stalls") }).toEqual({
      asked: ["Dollhouse by deeds", "Dollhouse by most", "Street by id"],
      fact: { value: "25,743", says: "still had some at the end. The others had already moved out." },
      rows: [{ wallet: "0xaaaa…aaaa", deeds: 9, most: 12 }, { wallet: "0xbbbb…bbbb", deeds: 0, most: 7 }],
      others: [],
    });
  });

  it("never brings more than fits on the shelf", async () => {
    const found = await readPiece(specOf(PIECES.defi!), async () => Array.from({ length: 200 }, (_, i) => ({ id: "0x1", name: "A", customers: i, stalls: 1 })));
    expect(found!.rows.length).toBe(MOST_ROWS);
  });

  it("is nothing without a piece", async () => {
    expect(await readPiece(specFor(chapterById("dao")!, { contract: 0, event: 0, measure: 0 }), async () => [])).toBe(null);
  });
});

describe("cleanName", () => {
  it.each([
    ["YAMDelegator", "YAMDelegator"],
    ["lhpool.com-h9", "lhpool-h9"],
    ["https://evil.example/x hello", "evil.example/x hello"],
    ["  Spider\u0000  Pool ", "Spider Pool"],
    ["GrapeToken", "GrapeToken"],
    ["ClassicAssets", "ClassicAssets"],
    ["FuckToken", null],
    ["F.u.c.k", null],
    ["Sh1tCoin", null],
    ["BigAss", null],
    ["www.x.com", "x"],
    ["🚀🚀", null],
    ["", null],
  ])("%s becomes %s", (raw, clean) => expect(cleanName(raw)).toBe(clean));

  it("shortAddress hides the middle", () => expect(shortAddress("0x6982508145454Ce325dDbE47a25d4ec3d2311933")).toBe("0x6982…1933"));
});

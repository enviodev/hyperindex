// The project a player takes home, the door the postman comes to, and the chain that changes its mind.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chapterById, specFor } from "../shared/chapters.ts";
import { Speedometer } from "../shared/speed.ts";
import type { ReorgEvent } from "../shared/types.ts";
import { Doorstep } from "../server/doorstep.ts";
import { inOrder, ToyChain } from "../server/toy-chain.ts";
import { projectToTakeHome } from "../src/data/take-home.ts";
import { zip } from "../src/data/zip.ts";

const letters = chapterById("letters")!;
const files = projectToTakeHome(specFor(letters, letters.question!.answer, undefined, true));

describe("taking it home", () => {
  it("holds the whole project, how to run it, and a place for a token", () => {
    expect(Object.keys(files)).toEqual([
      "README.md", "config.yaml", "schema.graphql", "src/handlers/handlers.ts", "src/handlers/postman.ts", "package.json", "tsconfig.json", ".env", ".gitignore",
    ]);
    expect(files["README.md"]).toContain("npm install\nnpm run dev\n");
    expect(files[".env"]!.endsWith("\nENVIO_API_TOKEN=\n")).toBe(true);
  });

  it("comes in a zip that a real unzip opens", () => {
    const folder = mkdtempSync(join(tmpdir(), "take-home-"));
    try {
      const inside = { ...files, "ünï/code.txt": "naïve\n" };
      writeFileSync(join(folder, "it.zip"), zip(inside));
      const read = "import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps({n: z.read(n).decode() for n in z.namelist()}))";
      expect(JSON.parse(execFileSync("python3", ["-I", "-c", read, join(folder, "it.zip")], { encoding: "utf8" }))).toEqual(inside);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

it("a door answers only at its own address, and only while it is open", async () => {
  const doorstep = new Doorstep();
  let isOpen = true;
  const brought: unknown[] = [];
  const door = await doorstep.open((parcel) => isOpen && brought.push(parcel) > 0);
  const knock = async (url: string, init: RequestInit = { method: "POST", body: '{"id":"1"}' }) => (await fetch(url, init)).status;
  const statuses = [await knock(door), await knock(`${door}x`), await knock(door, {}), await knock(door, { method: "POST", body: "{" })];
  isOpen = false;
  statuses.push(await knock(door));
  doorstep.close(door);
  statuses.push(await knock(door));
  expect({ statuses, brought }).toEqual({ statuses: [200, 404, 404, 400, 503, 404], brought: [{ id: "1" }] });
});

describe("the toy chain", () => {
  afterEach(() => void vi.useRealTimers());

  it("takes back four blocks once, and puts others in their place", () => {
    vi.useFakeTimers();
    const chain = new ToyChain();
    const hashes = () => (chain.answer("eth_getLogs", [{ fromBlock: "0x0", toBlock: "0xff" }]) as { blockHash: string }[]).map(({ blockHash }) => blockHash);
    chain.beginAddingBlocks();
    vi.advanceTimersByTime(900 * 9);
    const before = hashes();
    vi.advanceTimersByTime(900);
    const after = hashes();
    vi.advanceTimersByTime(900 * 50);
    chain.stop();
    expect({ before: before.length, kept: after.filter((hash) => before.includes(hash)).length, after: after.length, finalHeight: chain.height }).toEqual({
      before: 12, kept: 8, after: 13, finalHeight: 17,
    });
  });

  it("builds from the bottom, however the bricks arrive", () => {
    const events: ReorgEvent[] = [];
    const take = inOrder((event) => events.push(event));
    for (const [kind, block] of [["brick", 2], ["brick", 1], ["brick", 4], ["topple", 1], ["brick", 3], ["brick", 2], ["brick", 2]] as const) take({ kind, block });
    expect(events).toEqual([{ kind: "brick", n: 1 }, { kind: "brick", n: 2 }, { kind: "topple", to: 1 }, { kind: "brick", n: 2 }, { kind: "brick", n: 3 }]);
  });
});

it("the speedometer forgets what was more than five seconds ago", () => {
  const speedometer = new Speedometer();
  expect([speedometer.read(0, 0), speedometer.read(1000, 100), speedometer.read(6000, 5100), speedometer.read(12_000, 5100)]).toEqual([0, 100, 1000, 0]);
});

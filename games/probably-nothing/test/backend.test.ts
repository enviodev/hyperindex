// The game without its server: everything comes from public/data.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAPTERS, chapterById, specFor } from "../shared/chapters.ts";
import { PIECES, rowsOf } from "../shared/pieces.ts";
import type { Delivery } from "../shared/types.ts";
import { Backend } from "../src/data/backend.ts";

const publicFile = (url: string) => readFileSync(new URL(`../public/${url.replace("./", "")}`, import.meta.url), "utf8");
const machine = (id: string, withPiece = false) => {
  const chapter = chapterById(id)!;
  return specFor(chapter, chapter.question!.answer, undefined, withPiece);
};
let backend: Backend;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("location", { search: "?recorded" });
  vi.stubGlobal("fetch", async (url: string) => new Response(publicFile(url)));
  backend = await Backend.connect();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("asks whether there is a server, unless it was built for a host that has none", async () => {
  const asked: string[] = [];
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("fetch", async (url: string) => (asked.push(url), new Response("404", { status: 404 })));
  const usual = await Backend.connect();
  const askedByTheUsual = asked.splice(0);
  vi.stubEnv("VITE_STATIC", "1");
  const forAHost = await Backend.connect();
  expect({ askedByTheUsual, asked, haveServers: [usual.hasServer, forAHost.hasServer] }).toEqual({ askedByTheUsual: ["./api/status"], asked: [], haveServers: [false, false] });
});

it("plays a run slowly enough to watch, and still says how long it really took", async () => {
  const run = await backend.deploy(machine("defi", true));
  await vi.advanceTimersByTimeAsync(5000);
  const halfway = run.progress;
  await vi.advanceTimersByTimeAsync(20_000);
  const { progress } = run;
  expect({
    halfway: halfway.status,
    status: progress.status,
    answer: progress.answer,
    tookLessThanItsPlayback: progress.elapsed < 10_000,
    speed: progress.eventsPerSecond,
    first: rowsOf(progress, "stalls")[0],
    fact: progress.fact?.value,
  }).toEqual({
    halfway: "indexing",
    status: "done",
    answer: "16",
    tookLessThanItsPlayback: true,
    speed: Math.round((progress.events * 1000) / progress.elapsed),
    first: { name: "YAMDelegator", customers: 46397, address: "0xC358…215e", openedAtBlock: 10640476 },
    fact: "970",
  });
});

it("plays a long run faster than it was, and still says how long it really took", async () => {
  const chapter = chapterById("kitties")!;
  const run = await backend.deploy(specFor(chapter, { contract: 1, event: 0, measure: 1 }));
  await vi.advanceTimersByTimeAsync(7600);
  const { status, answer, elapsed } = run.progress;
  expect({ status, answer, tookLonger: elapsed > 10_000 }).toEqual({ status: "done", answer: "37322", tookLonger: true });
});

it("moves all through a run that was over in one look", async () => {
  const run = await backend.deploy(machine("dao"));
  const seen: [events: number, block: number, answer: string, status: string][] = [];
  for (const milliseconds of [0, 1000, 1000, 2100]) {
    await vi.advanceTimersByTimeAsync(milliseconds);
    const { events, block, answer, status } = run.progress;
    seen.push([events, block, answer, status]);
  }
  expect(seen).toEqual([[0, 1428757, "0", "starting"], [1248, 1539286, "1248", "indexing"], [2775, 1674378, "2775", "indexing"], [5550, 1920000, "5550", "done"]]);
});

it("has rows for every chapter with a piece, and the player's own once there are some", async () => {
  const found = await Promise.all(CHAPTERS.map(async ({ id }) => [id, (await backend.lastRows(id))?.source ?? null]));
  expect(Object.fromEntries(found)).toEqual(Object.fromEntries(CHAPTERS.map(({ id }) => [id, PIECES[id] ? "recorded" : null])));
  await backend.deploy(machine("peg", true));
  await vi.advanceTimersByTimeAsync(20_000);
  expect((await backend.lastRows("peg"))?.source).toBe("yours");
});

it("the postman waits at a shut door, and the run with him", async () => {
  const run = await backend.deploy(machine("letters", true));
  const letters: Delivery[] = [];
  run.shutDoor(true);
  run.onDelivery((letter) => letters.push(letter));
  await vi.advanceTimersByTimeAsync(60_000);
  const whileShut = { letters: letters.length, status: run.progress.status };
  run.shutDoor(false);
  await vi.advanceTimersByTimeAsync(200);
  expect({ whileShut, letters: letters.length, different: new Set(letters.map(({ id }) => id)).size, status: run.progress.status }).toEqual({
    whileShut: { letters: 0, status: "indexing" }, letters: 258, different: 258, status: "done",
  });
});

it("gives the machine to take home", async () => {
  const run = await backend.deploy(machine("dao"));
  const { fileName, blob, files } = backend.takeHome(run);
  const start = new Uint8Array(await blob.arrayBuffer()).slice(0, 4);
  expect({ fileName, start: [...start], hasReadme: "README.md" in files }).toEqual({ fileName: "dao-000.zip", start: [0x50, 0x4b, 3, 4], hasReadme: true });
});

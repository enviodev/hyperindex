// The page and a server that only exists here: the plug, and what happens when the live chain goes away.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chapterById, specFor } from "../shared/chapters.ts";
import type { Access, IndexerProgress } from "../shared/types.ts";
import { Backend } from "../src/data/backend.ts";

const marbles = { left: 30, of: 30, backIn: 0, isOut: false };
const READY: Access = { code: "ready", isPossible: true, reason: null, marbles };
const STALE: Access = { code: "stale-key", isPossible: false, reason: "Stale.", marbles };
const defi = specFor(chapterById("defi")!, chapterById("defi")!.question!.answer);
const running: IndexerProgress = {
  id: defi.id, status: "indexing", mode: "postgres", feed: "live", elapsed: 100, events: 5, block: defi.startBlock, startBlock: defi.startBlock, endBlock: defi.endBlock!, answer: "1", eventsPerSecond: 0, chains: [], log: [],
};

let plugged: Access;
let progress: IndexerProgress;
let asked: string[];
let streams: Map<string, { onmessage?: (message: { data: string }) => void }>;
let access = READY;

beforeEach(() => {
  vi.useFakeTimers();
  [plugged, progress, asked, streams, access] = [READY, running, [], new Map(), READY];
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("EventSource", class { onmessage?: (message: { data: string }) => void; constructor(url: string) { streams.set(url, this); } close() {} });
  vi.stubGlobal("fetch", async (url: string, { method = "GET" } = {}) => {
    if (url.startsWith("./data/")) return new Response(readFileSync(new URL(`../public/${url.slice(2)}`, import.meta.url)));
    asked.push(`${method} ${url}`);
    if (url === "./api/status") return Response.json({ postgres: true, tapes: ["weekend-011"], access });
    if (url === "./api/plug") return Response.json(plugged);
    return Response.json(progress);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks nothing of the live chain until the plug is in, even with a key", async () => {
  const backend = await Backend.connect();
  await backend.level("dao");
  await backend.head();
  await backend.deploy(defi);
  expect({ access: backend.access, asked }).toEqual({ access: { live: false, canBeLive: true, reason: null, marbles }, asked: ["GET ./api/status"] });
});

it("runs a machine for real from its tape, without the plug", async () => {
  const backend = await Backend.connect();
  await backend.deploy(specFor(chapterById("weekend")!, chapterById("weekend")!.question!.answer));
  expect(asked.slice(1, 2)).toEqual(["POST ./api/forge?feed=tape"]);
});

it("the plug pops out when the key turns out stale, and says why", async () => {
  const backend = await Backend.connect();
  const seen: unknown[] = [];
  backend.onAccess(({ live, reason }) => seen.push([live, reason]));
  plugged = STALE;
  backend.live = true;
  await vi.advanceTimersByTimeAsync(10);
  expect({ seen, live: backend.live }).toEqual({ seen: [[false, null], [true, null], [false, "Stale."]], live: false });
});

it("doesn't go in without a key, but tries whether there is one by now", async () => {
  access = plugged = STALE;
  const backend = await Backend.connect();
  backend.live = true;
  const atFirst = backend.live;
  plugged = READY;
  const { live } = await backend.plugIn();
  expect({ atFirst, live }).toEqual({ atFirst: false, live: true });
});

it("a machine that loses the live chain goes on from its recording, in the same run", async () => {
  const backend = await Backend.connect();
  await backend.plugIn();
  const run = await backend.deploy(defi);
  await vi.advanceTimersByTimeAsync(1000);
  const before = run.progress.feed;
  progress = { ...running, status: "failed", lostLine: "Stale." };
  streams.get("./api/access")!.onmessage!({ data: JSON.stringify(STALE) });
  await vi.advanceTimersByTimeAsync(10_000);
  const { status, feed, answer, lostLine } = run.progress;
  expect({ before, live: backend.live, status, feed, answer, lostLine }).toEqual({ before: "live", live: false, status: "done", feed: "tape", answer: "16", lostLine: "Stale." });
});

it("a look-up nobody recorded fails with where to go instead", async () => {
  const backend = await Backend.connect();
  await backend.plugIn();
  const run = await backend.deploy({ ...defi, id: "dyor-1-12345678-0" });
  progress = { ...running, status: "failed", lostLine: "Stale." };
  await vi.advanceTimersByTimeAsync(1000);
  expect([run.progress.status, run.progress.error]).toEqual(["failed", "Stale. There is no tape of this one either. The cassettes on the list have theirs."]);
});

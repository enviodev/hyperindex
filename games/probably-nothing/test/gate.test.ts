// The one way out to the live chain, against a HyperSync that only exists here.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Budget, DiskCache, Gate, gateVariable } from "../server/gate.ts";
import { throughTheGate } from "../server/forge.ts";

const TOKEN = "11111111-2222-4333-8444-555555555555";
let folder: string;
let hyperSync: Server;
let asked: { url: string; authorization: string | undefined }[];
let answer: { status: number; headers?: Record<string, string>; body: string };
let gate: Gate;

const query = (from: number, to?: number) => JSON.stringify({ from_block: from, to_block: to });
const makeGate = (budget = 9) =>
  new Gate({
    budget,
    cache: new DiskCache(join(folder, "cache")),
    envFile: join(folder, ".env"),
    upstream: (chainId) => `http://127.0.0.1:${(hyperSync.address() as AddressInfo).port}/${chainId}`,
  });
const questions = () => asked.filter(({ url }) => !url.endsWith("/height")).length;

beforeEach(async () => {
  vi.stubEnv("ENVIO_API_TOKEN", "");
  vi.stubEnv("PROBABLY_NOTHING_OFFLINE", "");
  folder = mkdtempSync(join(tmpdir(), "gate-"));
  asked = [];
  answer = { status: 200, body: `{"data":[]}` };
  hyperSync = createServer((request, response) => {
    asked.push({ url: request.url!, authorization: request.headers.authorization });
    if (request.url!.endsWith("/height/sse")) return void response.writeHead(200).write("event: height\ndata: 10001\n\nevent: ping\ndata: \n\nevent: height\ndata: 10002\n\n");
    if (request.url!.endsWith("/height")) return void response.end(`{"height":10000}`);
    response.writeHead(answer.status, answer.headers).end(answer.body);
  });
  await new Promise<void>((done) => hyperSync.listen(0, "127.0.0.1", done));
  writeFileSync(join(folder, ".env"), `# mine\nENVIO_API_TOKEN="${TOKEN}"\n`);
  gate = makeGate();
});
afterEach(() => {
  hyperSync.closeAllConnections();
  hyperSync.close();
  rmSync(folder, { recursive: true });
  vi.unstubAllEnvs();
});

describe("the key", () => {
  it("is noticed in .env while the game runs", async () => {
    rmSync(join(folder, ".env"));
    const before = gate.access.code;
    writeFileSync(join(folder, ".env"), `ENVIO_API_TOKEN=${TOKEN}`);
    expect({ before, after: (await gate.check()).code, asked }).toEqual({ before: "no-key", after: "ready", asked: [{ url: "/1/query", authorization: `Bearer ${TOKEN}` }] });
  });

  it.each([401, 403])("a %i means it went stale, and nobody asks again until there is a new one", async (status) => {
    answer = { status, body: "{}" };
    const reasons: string[] = [];
    gate.on("key", (reason) => reasons.push(reason));
    const access = await gate.check();
    await gate.ask("machine", 1, "query", query(0));
    const askedWithTheOldOne = questions();
    answer = { status: 200, body: "{}" };
    // Another size too: two writes can share a modification time.
    writeFileSync(join(folder, ".env"), "");
    void gate.access;
    await new Promise((done) => setTimeout(done, 20));
    writeFileSync(join(folder, ".env"), "ENVIO_API_TOKEN=another");
    expect({ code: access.code, reasons, askedWithTheOldOne, now: (await gate.check()).code }).toEqual({
      code: "stale-key",
      reasons: ["The key has gone stale. They last 14 days. So did most of 2022."],
      askedWithTheOldOne: 1,
      now: "ready",
    });
  });

  it("stays stale when an answer from before arrives late", async () => {
    let arrive = () => {};
    const isHeld = new Promise<void>((done) => (arrive = done));
    vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => {
      if (body !== query(0)) return new Response("{}", { status: 401 });
      await isHeld;
      return new Response("{}");
    });
    const late = gate.ask("level", 1, "query", query(0));
    await gate.ask("level", 1, "query", query(1));
    arrive();
    const { status } = await late;
    vi.unstubAllGlobals();
    expect({ status, code: gate.access.code }).toEqual({ status: 200, code: "stale-key" });
  });

  it("never leaves the gate", async () => {
    answer = { status: 403, body: "{}" };
    const { status, body, headers } = await gate.ask("level", 1, "query", query(0));
    expect(JSON.stringify([status, body.toString(), headers, gate.access])).not.toContain(TOKEN);
  });
});

describe("what an indexer can reach", () => {
  const go = async (url: string, init?: RequestInit) => (await fetch(url, init)).status;
  it("is HyperSync's height and query for the chains it knows, on its own address, until it is done", async () => {
    const line = await gate.openLine();
    const post = { method: "POST", body: query(0), headers: { authorization: "Bearer dummy" } };
    const statuses = {
      query: await go(`${line.url}/1/query/arrow-ipc`, post),
      height: await go(`${line.url}/1/height`),
      otherPath: await go(`${line.url}/1/stats`, post),
      upwards: await go(`${line.url}/1/query/%2e%2e/stats`, post),
      unknownChain: await go(`${line.url}/999/query`, post),
      otherAddress: await go(`${line.url.replace(line.path, "x")}/1/query`, post),
      notAQuestion: await go(`${line.url}/1/query`, { ...post, body: "" }),
    };
    gate.closeLine(line);
    expect({ ...statuses, afterwards: await go(`${line.url}/1/height`), asked }).toEqual({
      query: 200, height: 200, otherPath: 404, upwards: 404, unknownChain: 404, otherAddress: 404, notAQuestion: 400, afterwards: 404,
      asked: [{ url: "/1/query/arrow-ipc", authorization: `Bearer ${TOKEN}` }, { url: "/1/height", authorization: undefined }],
    });
  });

  it("has an end, for look-ups", async () => {
    const onSpent = vi.fn();
    const line = await gate.openLine({ mostRequests: 2, onSpent });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await gate.ask("machine", 1, "query", query(i), { line })).status);
    expect({ statuses, spent: onSpent.mock.calls.length }).toEqual({ statuses: [200, 200, 429], spent: 1 });
  });

  it("is the tape alone, for a machine that plays from one, and needs no key", async () => {
    const tape = join(folder, "tape");
    const recording = await gate.openLine({ recordTo: tape });
    await gate.ask("machine", 1, "height", "", { line: recording });
    await gate.ask("machine", 1, "query", query(0, 5), { line: recording });
    rmSync(join(folder, ".env"));
    asked = [];
    const onMissing = vi.fn();
    const line = await gate.openLine({ tape, onMissing });
    const known = await gate.ask("machine", 1, "query", query(0, 5), { line });
    const height = await gate.ask("machine", 1, "height", "", { line });
    const missed = onMissing.mock.calls.length;
    const unknown = await gate.ask("machine", 1, "query", query(1, 5), { line });
    expect({ known: known.body.toString(), height: height.body.toString(), missed, unknown: unknown.status, missedThen: onMissing.mock.calls.length, asked }).toEqual({
      known: `{"data":[]}`, height: `{"height":10000}`, missed: 0, unknown: 404, missedThen: 1, asked: [],
    });
  });
});

it("asks for old blocks once, and for blocks near the head every time", async () => {
  for (let i = 0; i < 2; i++) {
    await gate.ask("level", 1, "query", query(0, 9000));
    await gate.ask("level", 1, "query", query(0, 9001));
    await gate.ask("level", 1, "query", query(0));
  }
  expect({ questions: questions(), marbles: gate.access.marbles.left }).toEqual({ questions: 5, marbles: 4 });
});

it("out of marbles, it says when to come back the way HyperSync does, and keeps a third for the levels", async () => {
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await gate.ask("machine", 1, "query", query(i))).status);
  const refused = await gate.ask("machine", 1, "query", query(8));
  const { marbles } = gate.access;
  const level = await gate.ask("level", 1, "query", query(9));
  expect({ statuses, reset: Number(refused.headers["x-ratelimit-reset"]) > 50, marbles: { ...marbles, backIn: marbles.backIn > 50 }, level: level.status }).toEqual({
    statuses: [200, 200, 200, 200, 200, 200, 429], reset: true, marbles: { left: 3, of: 9, backIn: true, isOut: true }, level: 200,
  });
});

it("told to wait by HyperSync, everybody waits, and then asks half as much for ten minutes", () => {
  let now = 0;
  const budget = new Budget(30, () => now);
  budget.refused(20);
  const paused = [budget.take("level"), budget.marbles];
  now = 20_000;
  const after = [budget.take("level").isTaken, budget.size];
  now = 600_000;
  expect({ paused, after, later: budget.size }).toEqual({
    paused: [{ isTaken: false, seconds: 20 }, { left: 0, of: 15, backIn: 20, isOut: true }],
    after: [true, 15],
    later: 30,
  });
});

it("throws out what was not read for longest", () => {
  const cache = new DiskCache(join(folder, "small"), 1000);
  mkdirSync(join(folder, "small"));
  vi.useFakeTimers();
  for (const name of ["a", "b", "c", "d"]) {
    cache.write(name, Buffer.alloc(240));
  }
  vi.useRealTimers();
  cache.write("e", Buffer.alloc(240));
  expect(readdirSync(join(folder, "small")).length).toBe(3);
});

it("follows the height from one stream for everybody, without the key", async () => {
  const heard: number[][] = [[], []];
  await new Promise<void>((done) => {
    const stops = heard.map((heights) =>
      gate.followHeight(1, (height) => {
        heights.push(height);
        if (heard.every(({ length }) => length === 2)) {
          for (const stop of stops) stop();
          done();
        }
      }),
    );
  });
  expect({ heard, asked }).toEqual({ heard: [[10001, 10002], [10001, 10002]], asked: [{ url: "/1/height/sse", authorization: undefined }] });
});

it("a project that runs here reads through the gate, and anywhere else from HyperSync itself", () => {
  const files = throughTheGate({ "config.yaml": "chains:\n  - id: 1\n    start_block: 5\n  - id: 8453\n    start_block: 6\n", "schema.graphql": "" });
  expect(files).toEqual({
    "config.yaml": `chains:
  - id: 1
    hypersync_config:
      url: \${${gateVariable(1)}:-https://1.hypersync.xyz}
    start_block: 5
  - id: 8453
    hypersync_config:
      url: \${${gateVariable(8453)}:-https://8453.hypersync.xyz}
    start_block: 6
`,
    "schema.graphql": "",
  });
});

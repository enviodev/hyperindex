// One process serves the game, live levels, and the Forge.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { chapterById, rangeOf } from "../shared/chapters.ts";
import { assertSafeSpec, UnsafeSpecError } from "../shared/generate.ts";
import type { Access, LevelBlock, LevelData } from "../shared/types.ts";
import { research, ResearchError } from "./dyor.ts";
import { Forge, LostLineError } from "./forge.ts";
import { DiskCache, gate } from "./gate.ts";
import { chainHeight, readBlocks } from "./hypersync.ts";
import { buildLevel } from "./level.ts";
import { POLICY } from "./policy.ts";
import { listTapes } from "./tapes.ts";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const PORT = Number(process.env.PORT ?? 2140);
const dev = process.argv.includes("--dev");

const forge = new Forge();
/** Levels are built once. Building them another way makes it another name. */
const levels = new DiskCache(join(ROOT, ".cache", "levels"));
const howLevelsAreBuilt = readFileSync(join(import.meta.dirname, "level.ts"));
const levelFile = (range: string) => `${createHash("sha256").update(howLevelsAreBuilt).update(range).digest("hex").slice(0, 24)}.json`;

// ---- The head of the chain, followed only while somebody is listening ----

const listeners = new Set<ServerResponse>();
let stopFollowing: (() => void) | null = null;

/** The stream says when there is a new block, so each is asked for once. */
function followHead(): void {
  let next = 0;
  let isReading = false;
  let height = 0;
  const read = async () => {
    if (isReading) return;
    isReading = true;
    try {
      while (next <= height && listeners.size > 0) {
        const range = await readBlocks(1, Math.max(next, height - 3), height + 1);
        const { blocks } = buildLevel(range, { chapter: "head", chainId: 1, chainName: "Ethereum", source: "live" });
        // The range can end short of the height. What is missing comes with the next block.
        if (blocks.length === 0) break;
        for (const block of blocks) announce(block);
        next = blocks.at(-1)!.number + 1;
      }
    } catch (error) {
      console.warn(`Couldn't read the head, trying again with the next block: ${error}`);
    }
    isReading = false;
  };
  stopFollowing ??= gate.followHeight(1, (newest) => {
    next ||= newest;
    height = newest;
    void read();
  });
}

function stopListening(listener: ServerResponse): void {
  listeners.delete(listener);
  if (listeners.size > 0) return;
  stopFollowing?.();
  stopFollowing = null;
}
gate.on("key", () => {
  // The page comes back, is told there is no live chain, and plays the recording.
  for (const listener of listeners) listener.end();
});

function announce(block: LevelBlock): void {
  for (const listener of listeners) listener.write(`data: ${JSON.stringify(block)}\n\n`);
}

// ---- How many questions are left ----

const MARBLES_MILLISECONDS = 500;
function watchAccess(response: ServerResponse): void {
  const emit = openStream(response);
  let last = "";
  const tell = () => {
    const access: Access = gate.access;
    if (JSON.stringify(access) === last) return;
    last = JSON.stringify(access);
    emit(access);
  };
  tell();
  // Marbles also roll back by themselves, and somebody may put a key in .env.
  const timer = setInterval(tell, MARBLES_MILLISECONDS);
  response.on("close", () => clearInterval(timer));
}

// ---- HTTP ----

const send = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
};

/** A stream of events for the page. Returns how to send one. */
function openStream(response: ServerResponse): (event: unknown) => void {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  response.write(": hello\n\n");
  return (event) => response.write(`data: ${JSON.stringify(event)}\n\n`);
}

class BadRequestError extends Error {}

const MAX_BODY_BYTES = 10_000;
async function readJson(request: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) throw new BadRequestError("That request is too large for an indexer.");
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new BadRequestError("That request isn't JSON. Send the indexer as a JSON object.");
  }
}

/**
 * Deploying runs a process on this machine, so only a page this server served may ask for it:
 * the Host check stops DNS rebinding, the others stop other sites, whose pictures send no Origin.
 */
function isOurPage(request: IncomingMessage): boolean {
  const host = request.headers.host ?? "";
  const origin = request.headers.origin;
  return /^(localhost|127\.0\.0\.1):\d+$/.test(host) && (origin === undefined || origin === `http://${host}`) && request.headers["sec-fetch-site"] !== "cross-site";
}

async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const [, , resource, id] = url.pathname.split("/");
  if (!isOurPage(request)) return send(response, 403, { error: `Open the game at http://localhost:${PORT}.` });
  if (resource === "status") return send(response, 200, { postgres: forge.hasPostgres, tapes: forge.hasPostgres ? listTapes() : [], access: gate.access });
  if (resource === "access") return watchAccess(response);
  if (resource === "heartbeat") {
    const emit = openStream(response);
    response.on("close", gate.followHeight(1, (height) => emit({ height })));
    return;
  }
  if (resource === "plug" && request.method === "POST") return send(response, 200, await gate.check());

  if (["level", "head", "height", "dyor"].includes(resource ?? "") && !gate.access.isPossible) return send(response, 503, { error: gate.access.reason });
  if (resource === "level" && id) {
    const chapter = chapterById(id);
    if (!chapter) return send(response, 404, { error: `There is no chapter called ${id}.` });
    const file = levelFile(`${id} ${chapter.chainId} ${chapter.fromBlock} ${chapter.boxes.join()}`);
    const kept = id === "head" ? null : levels.read(file);
    if (kept) return send(response, 200, JSON.parse(kept.toString()));
    const from = id === "head" ? (await chainHeight(chapter.chainId)) - rangeOf(chapter) - 1 : chapter.fromBlock;
    const range = await readBlocks(chapter.chainId, from, from + rangeOf(chapter));
    const level: LevelData = buildLevel(range, { chapter: id, chainId: chapter.chainId, chainName: chapter.chainId === 1 ? "Ethereum" : "Base", source: "live", boxes: chapter.boxes });
    if (id !== "head") levels.write(file, Buffer.from(JSON.stringify(level)));
    return send(response, 200, level);
  }
  if (resource === "head") {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    response.write(": wen block\n\n");
    listeners.add(response);
    response.on("close", () => stopListening(response));
    followHead();
    return;
  }
  if (resource === "height") return send(response, 200, { height: await chainHeight(1) });
  if (resource === "forge" && request.method === "POST") {
    if (!request.headers["content-type"]?.startsWith("application/json")) return send(response, 415, { error: "Send JSON." });
    const spec = assertSafeSpec(await readJson(request));
    const feed = url.searchParams.get("feed") === "tape" ? "tape" : "live";
    if (feed === "tape" && !(forge.hasPostgres && listTapes().includes(spec.id))) return send(response, 404, { error: "There is no tape of that machine." });
    return send(response, 200, await forge.deploy(spec, { feed }));
  }
  if (resource === "deliveries" && id) {
    if (request.method === "POST") {
      const { isShut } = (await readJson(request)) as { isShut?: unknown };
      return forge.shutDoor(id, isShut === true) ? send(response, 200, { isShut: isShut === true }) : send(response, 404, { error: `Nothing is delivered by ${id}.` });
    }
    const stream = openStream(response);
    const stop = forge.onDelivery(id, stream);
    if (!stop) response.end();
    response.on("close", () => stop?.());
    return;
  }
  if (resource === "forge" && id) {
    const progress = forge.progress(id);
    return progress ? send(response, 200, progress) : send(response, 404, { error: `No indexer called ${id} is running.` });
  }
  if (resource === "dyor") {
    const result = await research(Number(url.searchParams.get("chain") ?? 1), url.searchParams.get("address") ?? "");
    return send(response, 200, result);
  }
  send(response, 404, { error: "404. Like most roadmaps." });
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary",
};

function serveBuild(response: ServerResponse, pathname: string): void {
  const asked = resolve(DIST, `.${pathname === "/" ? "/index.html" : decodeURIComponent(pathname)}`);
  // A card is at /tin, and its page is tin.html.
  const file = [asked, `${asked}.html`].find((path) => path.startsWith(DIST + sep) && existsSync(path) && statSync(path).isFile());
  if (!file) {
    response.writeHead(404).end("404");
    return;
  }
  response.writeHead(200, { "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream", ...(file.endsWith(".html") && { "content-security-policy": POLICY }) });
  createReadStream(file).pipe(response);
}

if (!dev && !existsSync(join(DIST, "index.html"))) {
  console.error("The game isn't built yet. Run `pnpm build` first, or `pnpm dev` to play straight from source.");
  process.exit(1);
}
/** Where the build expects to be. One made for a website, with VITE_PLAY_URL, is served under the path it has there. */
const base = dev ? "/" : (/<base href="([^"]+)">/.exec(readFileSync(join(DIST, "index.html"), "utf8"))?.[1] ?? "/");

/** `null` for an address nobody could have typed, such as `/%`. */
function readUrl(request: IncomingMessage): URL | null {
  try {
    const url = new URL(`http://localhost${request.url}`);
    decodeURIComponent(url.pathname);
    return url;
  } catch {
    return null;
  }
}

const hasPostgres = await forge.connect();

const server = createServer((request, response) => {
  const url = readUrl(request);
  if (!url) return void response.writeHead(400).end("400");
  if (!`${url.pathname}/`.startsWith(base)) return void response.writeHead(302, { location: base }).end();
  url.pathname = url.pathname.slice(base.length - 1) || "/";
  if (url.pathname.startsWith("/api/")) {
    api(request, response, url).catch((error: Error) => {
      const isTheirs = [ResearchError, UnsafeSpecError, BadRequestError].some((kind) => error instanceof kind);
      const isOffline = error instanceof LostLineError;
      if (!isTheirs && !isOffline) console.error(error);
      if (!response.headersSent) send(response, isTheirs ? 400 : isOffline ? 503 : 500, { error: error.message });
    });
  } else if (vite) vite.middlewares(request, response);
  else serveBuild(response, url.pathname);
});
const vite = dev
  ? await (await import("vite")).createServer({ root: ROOT, server: { middlewareMode: true, hmr: { server } }, appType: "spa" })
  : null;

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${PORT} is taken, maybe by another copy of the game. Set PORT to a free one, such as PORT=${PORT + 1}.` : error);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`\n  PROBABLY NOTHING  →  http://localhost:${PORT}${base === "/" ? "" : base}\n`);
  console.log(gate.access.isPossible ? "  There is a key for the live chain. The game stays on tape until you push the plug in." : `  ${gate.access.reason}`);
  console.log(hasPostgres ? "  Machines run into Postgres." : "  Machines run in memory (no Postgres on ENVIO_PG_PORT).");
});
// Also after a crash, so no indexer outlives the game.
process.on("exit", () => forge.stopAll());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));

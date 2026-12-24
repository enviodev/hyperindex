// The one way out to the live chain. Levels, look-ups and `envio start` all go through here, so the
// token stays in this process, a minute costs no more than the budget, and nothing is asked twice.
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import type { Access, Marbles } from "../shared/types.ts";

const ROOT = resolve(import.meta.dirname, "..");
export const KNOWN_CHAINS = [1, 10, 100, 137, 8453, 42161];
/** Where an indexer finds HyperSync for a chain. Without it, as in a project somebody took home, it is HyperSync itself. */
export const gateVariable = (chainId: number) => `HYPERSYNC_URL_${chainId}`;
/** What indexers get instead of the token. It only has to look like one. */
export const DUMMY_TOKEN = "00000000-0000-4000-8000-000000000000";

const MINUTE = 60_000;
const DEFAULT_BUDGET = 30;
const HALVED_FOR = 10 * MINUTE;
const CACHE_BYTES = 200 * 1024 * 1024;
/** Blocks this far behind the head are not going to change. */
const SETTLED_BLOCKS = 1000;
const KEY_IS_GOOD_FOR = MINUTE;
const MAX_BODY_BYTES = 1_000_000;
const PING_MILLISECONDS = 5000;

const REASONS = {
  "no-key": "There is no key for the live chain here, so this is the tape. The README knows where a key goes.",
  "stale-key": "The key has gone stale. They last 14 days. So did most of 2022.",
  unreachable: "The live chain doesn't answer. It might be the internet. It is usually the internet.",
  "switched-off": "The live chain is switched off for this copy, so this is the tape.",
} satisfies Record<Exclude<Access["code"], "ready">, string>;

/** Who is asking. Machines have to leave a third for the levels and the head. */
export type Lane = "level" | "machine";
type Path = "height" | "query" | "query/arrow-ipc";

export interface GateAnswer {
  status: number;
  body: Buffer;
  headers: Record<string, string>;
}
const answerWith = (status: number, body: unknown = {}, headers: Record<string, string> = {}): GateAnswer => ({
  status,
  body: Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)),
  headers: { "content-type": "application/json", ...headers },
});

interface LineOptions {
  /** After this many questions the line goes quiet. */
  mostRequests?: number;
  onSpent?: () => void;
  /** Answers only from this folder. */
  tape?: string;
  /** Asked for something that isn't on the tape. */
  onMissing?: () => void;
  /** Also writes every answer there. */
  recordTo?: string;
}

/** An address of its own for one indexer. */
export class Line {
  requests = 0;
  lastAnswerAt = Date.now();
  /** Until then it was told to wait. */
  limitedUntil = 0;
  isClosed = false;
  readonly url: string;
  readonly path: string;
  readonly options: LineOptions;
  constructor(url: string, path: string, options: LineOptions) {
    this.url = url;
    this.path = path;
    this.options = options;
  }
}

/** Requests of the last minute, by lane. */
export class Budget {
  private spent: { at: number; cost: number; lane: Lane }[] = [];
  private halvedUntil = 0;
  private pausedUntil = 0;
  private readonly full: number;
  private readonly now: () => number;

  constructor(full: number, now: () => number = Date.now) {
    this.full = full;
    this.now = now;
  }
  get size(): number {
    return this.now() < this.halvedUntil ? Math.max(3, Math.floor(this.full / 2)) : this.full;
  }
  private used(lane?: Lane): number {
    const since = this.now() - MINUTE;
    this.spent = this.spent.filter(({ at }) => at > since);
    return this.spent.reduce((total, one) => total + (lane === undefined || one.lane === lane ? one.cost : 0), 0);
  }
  /** Takes one, or says how many seconds until there is one. */
  take(lane: Lane): { isTaken: true; spend: { cost: number } } | { isTaken: false; seconds: number } {
    const now = this.now();
    if (now < this.pausedUntil) return { isTaken: false, seconds: Math.ceil((this.pausedUntil - now) / 1000) };
    const forMachines = this.size - Math.floor(this.size / 3);
    const isAllSpent = this.used() >= this.size;
    if (isAllSpent || (lane === "machine" && this.used("machine") >= forMachines)) {
      const next = this.spent.find((one) => isAllSpent || one.lane === "machine")!;
      return { isTaken: false, seconds: Math.max(1, Math.ceil((next.at + MINUTE - now) / 1000)) };
    }
    const spend = { at: now, cost: 1, lane };
    this.spent.push(spend);
    return { isTaken: true, spend };
  }
  /** HyperSync itself said no: somebody else uses the same key. */
  refused(seconds: number): void {
    this.pausedUntil = this.now() + seconds * 1000;
    this.halvedUntil = this.now() + HALVED_FOR;
  }
  get marbles(): Marbles {
    const now = this.now();
    const used = this.used();
    const isPaused = now < this.pausedUntil;
    const backAt = isPaused ? this.pausedUntil : used > 0 ? this.spent[0]!.at + MINUTE : now;
    const forMachines = this.size - Math.floor(this.size / 3);
    return {
      left: isPaused ? 0 : Math.max(0, this.size - used),
      of: this.size,
      backIn: Math.ceil((backAt - now) / 1000),
      isOut: isPaused || used >= this.size || this.used("machine") >= forMachines,
    };
  }
}

/** Answers on disk, the longest unused thrown out first. */
export class DiskCache {
  private readonly folder: string;
  private readonly most: number;
  private bytes: number | null = null;
  constructor(folder: string, most = CACHE_BYTES) {
    this.folder = folder;
    this.most = most;
  }
  read(name: string): Buffer | null {
    const file = join(this.folder, name);
    try {
      const body = readFileSync(file);
      const now = new Date();
      utimesSync(file, now, now);
      return body;
    } catch {
      return null;
    }
  }
  write(name: string, body: Buffer): void {
    if (body.length > this.most / 4) return;
    try {
      mkdirSync(this.folder, { recursive: true });
      // Written aside first, so a crash can't leave half an answer.
      const aside = join(this.folder, `${name}.part`);
      writeFileSync(aside, body);
      renameSync(aside, join(this.folder, name));
      this.bytes = this.bytes === null ? this.measure() : this.bytes + body.length;
      if (this.bytes > this.most) this.makeRoom();
    } catch (error) {
      console.warn(`Couldn't keep an answer in ${this.folder}: ${error}`);
    }
  }
  private files() {
    return readdirSync(this.folder).map((name) => {
      const { size, mtimeMs } = statSync(join(this.folder, name));
      return { name, size, usedAt: mtimeMs };
    });
  }
  private measure = () => this.files().reduce((total, { size }) => total + size, 0);
  private makeRoom(): void {
    this.bytes = this.measure();
    for (const { name, size } of this.files().sort((a, b) => a.usedAt - b.usedAt)) {
      if (this.bytes <= this.most * 0.9) return;
      rmSync(join(this.folder, name), { force: true });
      this.bytes -= size;
    }
  }
}

const nameOf = (chainId: number, path: string, body: string) => createHash("sha256").update(`${chainId} ${path} ${body}`).digest("hex").slice(0, 40);

interface HeightFeed {
  listeners: Set<(height: number) => void>;
  stop(): void;
}

/** `key`: the token stopped working. `access`: something the page shows has changed. */
export class Gate extends EventEmitter<{ key: [reason: string]; access: [] }> {
  private readonly budget: Budget;
  private readonly cache: DiskCache | null;
  private readonly isSwitchedOff = process.env.PROBABLY_NOTHING_OFFLINE === "1";
  private readonly upstream: (chainId: number) => string;
  private readonly envFile: string;
  private token: string | null = null;
  private envFileReadAt = -1;
  private trouble: Exclude<Access["code"], "ready" | "no-key" | "switched-off"> | null = null;
  private checkedAt = 0;
  private readonly heights = new Map<number, number>();
  private readonly feeds = new Map<number, HeightFeed>();
  private readonly lines = new Map<string, Line>();
  private server: Promise<Server> | null = null;

  constructor(options: { budget?: number; cache?: DiskCache | null; upstream?: (chainId: number) => string; envFile?: string } = {}) {
    super();
    const asked = Number(process.env.PROBABLY_NOTHING_REQUESTS_PER_MINUTE);
    this.budget = new Budget(options.budget ?? (asked >= 3 ? Math.floor(asked) : DEFAULT_BUDGET));
    this.cache = options.cache === undefined ? new DiskCache(join(ROOT, ".cache", "answers")) : options.cache;
    this.upstream = options.upstream ?? ((chainId) => `https://${chainId}.hypersync.xyz`);
    this.envFile = options.envFile ?? join(ROOT, ".env");
  }

  // ---- The key ----

  /** The environment's, or the one in .env, which may be put there while the game runs. */
  private findToken(): string | null {
    let found = process.env.ENVIO_API_TOKEN?.trim() || null;
    if (!found) {
      const writtenAt = statSync(this.envFile, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (writtenAt === this.envFileReadAt) return this.token;
      this.envFileReadAt = writtenAt;
      if (writtenAt > 0) found = /^\s*(?:export\s+)?ENVIO_API_TOKEN\s*=\s*["']?([^\s"'#]+)/m.exec(readFileSync(this.envFile, "utf8"))?.[1] ?? null;
    }
    if (found !== this.token) {
      this.token = found;
      this.trouble = null;
      this.checkedAt = 0;
    }
    return found;
  }

  get access(): Access {
    const code = this.isSwitchedOff ? "switched-off" : !this.findToken() ? "no-key" : (this.trouble ?? "ready");
    return { code, isPossible: code === "ready", reason: code === "ready" ? null : REASONS[code], marbles: this.budget.marbles };
  }

  /** One small question, to find out whether the key still works before anything depends on it. */
  async check(): Promise<Access> {
    if (this.isSwitchedOff || !this.findToken()) return this.access;
    if (this.trouble === null && Date.now() - this.checkedAt < KEY_IS_GOOD_FOR) return this.access;
    this.trouble = null;
    const { status } = await this.ask("level", 1, "query", JSON.stringify({ from_block: 0, to_block: 1, include_all_blocks: true, field_selection: { block: ["number"] } }), { isFresh: true });
    if (status >= 500) this.setTrouble("unreachable");
    return this.access;
  }

  private setTrouble(trouble: "stale-key" | "unreachable"): void {
    if (this.trouble === trouble) return;
    this.trouble = trouble;
    this.emit("access");
    if (trouble === "stale-key") this.emit("key", REASONS[trouble]);
  }

  // ---- Asking ----

  async ask(lane: Lane, chainId: number, path: Path, body = "", options: { line?: Line; /** Neither from the disk nor to it. */ isFresh?: boolean } = {}): Promise<GateAnswer> {
    if (!KNOWN_CHAINS.includes(chainId)) return answerWith(404, { error: `Chain ${chainId} isn't on the map.` });
    const { line } = options;
    if (path === "height") return this.askHeight(chainId, line);
    if (body === "") return answerWith(400, { error: "That question is empty." });

    const name = nameOf(chainId, path, body);
    const contentType = { "content-type": path === "query" ? "application/json" : "application/octet-stream" };
    if (line?.options.tape) {
      const kept = new DiskCache(line.options.tape).read(name);
      if (kept) line.lastAnswerAt = Date.now();
      else line.options.onMissing?.();
      return kept ? answerWith(200, kept, contentType) : answerWith(404, { error: "That isn't on the tape." });
    }
    const canKeep = !options.isFresh && this.cache !== null && (await this.isSettled(chainId, body));
    const kept = canKeep ? this.cache!.read(name) : null;
    if (kept) {
      if (line) line.lastAnswerAt = Date.now();
      if (line?.options.recordTo) new DiskCache(line.options.recordTo).write(name, kept);
      return answerWith(200, kept, contentType);
    }

    const token = this.isSwitchedOff ? null : this.findToken();
    if (!token || this.trouble === "stale-key") return answerWith(401, { error: this.access.reason });
    if (line?.options.mostRequests !== undefined && line.requests >= line.options.mostRequests) {
      line.options.onSpent?.();
      return answerWith(429, { error: "That is as much as this machine may ask." }, { "x-ratelimit-reset": "60" });
    }
    const taken = this.budget.take(lane);
    this.emit("access");
    if (!taken.isTaken) return this.tellToWait(taken.seconds, line);
    if (line) line.requests++;
    let response: Response;
    let answer: Buffer;
    try {
      response = await fetch(`${this.upstream(chainId)}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(30_000),
      });
      answer = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      return answerWith(502, { error: `HyperSync didn't answer: ${error}` });
    }
    taken.spend.cost = Math.max(1, Number(response.headers.get("x-ratelimit-cost")) || 1);
    if (response.status === 401 || response.status === 403) {
      this.setTrouble("stale-key");
      return answerWith(401, { error: this.access.reason });
    }
    if (response.status === 429) {
      const seconds = Math.min(300, Math.max(1, Number(response.headers.get("x-ratelimit-reset")) || 60));
      this.budget.refused(seconds);
      this.emit("access");
      return this.tellToWait(seconds, line);
    }
    if (!response.ok) return answerWith(response.status, answer);
    this.checkedAt = Date.now();
    // Not a stale key: this may be the answer to something asked before it went stale.
    if (this.trouble === "unreachable") this.trouble = null;
    if (line) line.lastAnswerAt = Date.now();
    if (canKeep) this.cache!.write(name, answer);
    if (line?.options.recordTo) new DiskCache(line.options.recordTo).write(name, answer);
    return answerWith(200, answer, contentType);
  }

  private tellToWait(seconds: number, line: Line | undefined): GateAnswer {
    if (line) line.limitedUntil = Date.now() + seconds * 1000;
    return answerWith(429, { error: `Out of marbles. Back in ${seconds} seconds. This is called a rate limit.` }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(seconds) });
  }

  /** The height is free, and needs no token. */
  private async askHeight(chainId: number, line: Line | undefined): Promise<GateAnswer> {
    if (line?.options.tape) return answerWith(200, readFileSync(join(line.options.tape, "height.json")));
    if (this.isSwitchedOff) return answerWith(503, { error: REASONS["switched-off"] });
    try {
      const response = await fetch(`${this.upstream(chainId)}/height`, { signal: AbortSignal.timeout(10_000) });
      const body = Buffer.from(await response.arrayBuffer());
      if (!response.ok) return answerWith(response.status, body);
      this.sawHeight(chainId, JSON.parse(body.toString()).height);
      if (line?.options.recordTo) new DiskCache(line.options.recordTo).write("height.json", body);
      return answerWith(200, body);
    } catch (error) {
      return answerWith(502, { error: `HyperSync didn't say how high the chain is: ${error}` });
    }
  }

  private sawHeight(chainId: number, height: number): void {
    this.heights.set(chainId, Math.max(height, this.heights.get(chainId) ?? 0));
  }

  /** Whether the answer will be the same tomorrow. */
  private async isSettled(chainId: number, body: string): Promise<boolean> {
    const { to_block: end } = JSON.parse(body) as { to_block?: number };
    if (typeof end !== "number") return false;
    if (end + SETTLED_BLOCKS > (this.heights.get(chainId) ?? 0)) await this.askHeight(chainId, undefined);
    return end + SETTLED_BLOCKS <= (this.heights.get(chainId) ?? 0);
  }

  // ---- The heartbeat ----

  /** Every new height of a chain, from one stream however many listen. It needs no token. Returns how to stop. */
  followHeight(chainId: number, listener: (height: number) => void): () => void {
    if (this.isSwitchedOff) return () => {};
    const feed = this.feeds.get(chainId) ?? this.openFeed(chainId);
    feed.listeners.add(listener);
    return () => {
      feed.listeners.delete(listener);
      if (feed.listeners.size > 0) return;
      feed.stop();
      if (this.feeds.get(chainId) === feed) this.feeds.delete(chainId);
    };
  }

  private openFeed(chainId: number): HeightFeed {
    const hangUp = new AbortController();
    const feed: HeightFeed = { listeners: new Set(), stop: () => hangUp.abort() };
    this.feeds.set(chainId, feed);
    void (async () => {
      for (let failures = 0; !hangUp.signal.aborted; failures++) {
        try {
          const response = await fetch(`${this.upstream(chainId)}/height/sse`, { headers: { accept: "text/event-stream" }, signal: hangUp.signal });
          if (!response.ok || !response.body) throw new Error(`HyperSync answered ${response.status}.`);
          let text = "";
          for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
            text += chunk;
            const events = text.split(/\r?\n\r?\n/);
            text = events.pop()!;
            for (const event of events) {
              const height = Number(/^event: ?height\r?\ndata: ?(\d+)/m.exec(event)?.[1]);
              if (!height) continue;
              failures = 0;
              this.sawHeight(chainId, height);
              for (const listener of feed.listeners) listener(height);
            }
          }
        } catch {
          // Hung up, or the stream broke. It is opened again below.
        }
        if (!hangUp.signal.aborted) await new Promise((done) => setTimeout(done, Math.min(30_000, 1000 * 2 ** failures)));
      }
    })();
    return feed;
  }

  // ---- Lines, for indexers ----

  async openLine(options: LineOptions = {}): Promise<Line> {
    this.server ??= this.listen();
    const { port } = (await this.server).address() as AddressInfo;
    const path = randomUUID();
    const line = new Line(`http://127.0.0.1:${port}/${path}`, path, options);
    this.lines.set(path, line);
    return line;
  }
  closeLine(line: Line): void {
    line.isClosed = true;
    this.lines.delete(line.path);
  }

  private listen(): Promise<Server> {
    const server = createServer((request, response) => {
      this.serve(request, response).catch((error) => {
        console.error(error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    server.unref();
    return new Promise((done, fail) => {
      server.once("error", fail);
      server.listen(0, "127.0.0.1", () => done(server));
    });
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [, secret = "", chain, ...rest] = (request.url ?? "").split("/");
    const line = this.lines.get(secret);
    const path = rest.join("/");
    const chainId = Number(chain);
    const send = ({ status, body, headers }: GateAnswer) => void response.writeHead(status, { ...headers, "content-length": body.length }).end(body);
    const isKnown = line && KNOWN_CHAINS.includes(chainId);
    if (isKnown && request.method === "GET" && path === "height") return send(await this.ask("machine", chainId, "height", "", { line }));
    if (isKnown && request.method === "GET" && path === "height/sse") return this.streamHeight(line, chainId, response);
    if (!isKnown || request.method !== "POST" || (path !== "query" && path !== "query/arrow-ipc")) return send(answerWith(404, { error: "This gate only goes to HyperSync." }));
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > MAX_BODY_BYTES) return send(answerWith(413));
    }
    send(await this.ask("machine", chainId, path, body, { line }));
  }

  /** Each height an indexer hears of is a question it will ask, so it hears no more of them than it may ask. */
  private streamHeight(line: Line, chainId: number, response: ServerResponse): void {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write("event: ping\ndata: \n\n");
    const ping = setInterval(() => response.write("event: ping\ndata: \n\n"), PING_MILLISECONDS);
    let toldAt = 0;
    const stop = line.options.tape
      ? () => {}
      : this.followHeight(chainId, (height) => {
          const between = (this.feeds.size * MINUTE) / Math.max(1, this.budget.size - Math.floor(this.budget.size / 3));
          if (Date.now() - toldAt < between) return;
          toldAt = Date.now();
          response.write(`event: height\ndata: ${height}\n\n`);
        });
    response.on("close", () => {
      clearInterval(ping);
      stop();
    });
  }
}

export const gate = new Gate();

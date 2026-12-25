import type { ChapterId, EventOption } from "../../shared/chapters.ts";
import { chapterOfPiece, PIECES, type PieceFact, type PieceId, type PieceRow } from "../../shared/pieces.ts";
import type { DaoDolls, Frame, RecordedReorg, RecordedRun } from "../../shared/recording.ts";
import { averageSpeed, Speedometer } from "../../shared/speed.ts";
import type { Access, Delivery, IndexerProgress, IndexerSpec, LevelBlock, LevelData, ReorgEvent } from "../../shared/types.ts";
import { projectToTakeHome } from "./take-home.ts";
import { zip } from "./zip.ts";

const SLOT_MILLISECONDS = 12_000;
/** Most runs are over in a second or two. A recording is played slowly enough to see it happen, and never so slowly that somebody small walks off. */
const REPLAY_MILLISECONDS = { plain: { shortest: 4000, longest: 7000 }, withPiece: { shortest: 10_000, longest: Infinity } };

export interface Research {
  name: string;
  address: string;
  chainId: number;
  events: EventOption[];
  startBlock: number;
  endBlock: number;
  level: LevelData;
}

/** What a piece found, for furnishing a ride. */
export interface Found {
  piece: PieceId;
  rows: PieceRow[];
  fact: PieceFact | null;
  /** From a machine this player ran, or from the recording. */
  source: "yours" | "recorded";
}

export interface ReorgDemo {
  label: "staged chain, real rollback";
  source: "live" | "recorded";
  /** Resolves after the last brick, or once stopped. */
  finished: Promise<void>;
  stop(): void;
}

export interface TakeHome {
  fileName: string;
  files: Record<string, string>;
  blob: Blob;
  /** Has the browser save it. */
  save(): void;
}

/** What the plug on the skirting board shows. */
export interface LiveAccess {
  /** The plug is in, and machines and levels ask today's chain. */
  live: boolean;
  /** The bulb: there is a key that works, as far as anybody knows. */
  canBeLive: boolean;
  /** Why it can't, or why the plug popped out. Written for the player. */
  reason: string | null;
  marbles: Access["marbles"];
}

const WITHOUT_SERVER: Access = {
  code: "switched-off",
  isPossible: false,
  reason: "This copy came without its own server, so everything is from the tape. Nothing is missing.",
  marbles: { left: 0, of: 0, backIn: 0, isOut: false },
};

/** An indexer the player deployed. It keeps going while they play. */
export class IndexerRun {
  readonly spec: IndexerSpec;
  progress: IndexerProgress;
  private stopped = false;
  private readonly settledListeners: ((run: IndexerRun) => void)[] = [];
  private settledAlready = false;
  private readonly deliveries = new Map<string, Delivery>();
  private readonly deliveryListeners = new Set<(delivery: Delivery) => void>();
  /** How to tell whoever runs it about the door. */
  onDoor: ((isShut: boolean) => void) | null = null;

  constructor(spec: IndexerSpec, progress: IndexerProgress) {
    this.spec = spec;
    this.progress = progress;
  }
  /** Has the answer: finished, or caught up with the head. */
  get settled(): boolean {
    return ["done", "realtime", "failed"].includes(this.progress.status);
  }
  whenSettled(listener: (run: IndexerRun) => void): void {
    if (this.settledAlready) listener(this);
    else this.settledListeners.push(listener);
  }
  update(progress: IndexerProgress): void {
    if (this.stopped) return;
    this.progress = progress;
    if (this.settled && !this.settledAlready) {
      this.settledAlready = true;
      for (const listener of this.settledListeners.splice(0)) listener(this);
    }
  }
  /** What The Postman brings: everything so far, and then the rest as it comes. Returns how to stop. */
  onDelivery(listener: (delivery: Delivery) => void): () => void {
    for (const delivery of this.deliveries.values()) listener(delivery);
    this.deliveryListeners.add(listener);
    return () => this.deliveryListeners.delete(listener);
  }
  /** Shut the door and he keeps coming back. The run isn't done until he got rid of everything. */
  shutDoor(isShut: boolean): void {
    this.onDoor?.(isShut);
  }
  deliver(delivery: Delivery): void {
    if (this.stopped || this.deliveries.has(delivery.id)) return;
    this.deliveries.set(delivery.id, delivery);
    for (const listener of this.deliveryListeners) listener(delivery);
  }
  stop(): void {
    this.stopped = true;
    this.settledListeners.length = 0;
    this.deliveryListeners.clear();
  }
  get isStopped(): boolean {
    return this.stopped;
  }
}

const NOTHING_YET = { status: "starting", mode: "recorded", feed: "tape", elapsed: 0, events: 0, answer: "0", eventsPerSecond: 0, chains: [], log: [] } satisfies Partial<IndexerProgress>;

/** Where levels and indexers come from: the game's server, or recordings of what it once said. */
export class Backend {
  readonly postgres: boolean;
  private isPluggedIn = false;
  private serverAccess: Access;
  readonly hasServer: boolean;
  /** Machines the server can run for real from a tape. */
  private readonly tapes: ReadonlySet<string>;
  private readonly accessListeners = new Set<(access: LiveAccess) => void>();
  /** The one on the HUD. */
  run: IndexerRun | null = null;
  private readonly recordings = new Map<string, Promise<Record<string, RecordedRun>>>();
  private readonly found = new Map<ChapterId, IndexerRun>();

  private constructor(server: { postgres: boolean; tapes: string[]; access: Access } | null) {
    this.hasServer = server !== null;
    this.postgres = server?.postgres ?? false;
    this.tapes = new Set(server?.tapes);
    this.serverAccess = server?.access ?? WITHOUT_SERVER;
    if (server) new EventSource("./api/access").onmessage = (message) => this.takeAccess(JSON.parse(message.data));
  }

  static async connect(): Promise<Backend> {
    if (!new URLSearchParams(location.search).has("recorded")) {
      try {
        const response = await fetch("./api/status", { signal: AbortSignal.timeout(2500) });
        const status = response.ok ? await response.json() : null;
        if (status?.access) return new Backend(status);
      } catch {
        // No server: this copy of the game is a static page.
      }
    }
    return Backend.fromTape();
  }
  /** Only what was recorded, whatever is running here. */
  static fromTape(): Backend {
    return new Backend(null);
  }

  // ---- The plug ----

  /** Off until the player says so, even with a key. */
  get live(): boolean {
    return this.isPluggedIn;
  }
  /** Pushes the plug in, or pulls it. In, it may pop out again at once: `onAccess` tells, and why. */
  set live(isWanted: boolean) {
    const isIn = isWanted && this.serverAccess.isPossible;
    if (isIn !== this.isPluggedIn) {
      this.isPluggedIn = isIn;
      this.tellAccess();
    }
    // Also with a key that failed: it may be another one by now, or the internet may be back.
    if (isWanted) void this.plugIn();
  }
  /** The same, but waits until the key was tried. */
  async plugIn(): Promise<LiveAccess> {
    if (!this.hasServer) return this.access;
    try {
      const response = await fetch("./api/plug", { method: "POST" });
      const access = (await response.json()) as Access;
      this.isPluggedIn = access.isPossible;
      this.serverAccess = access;
      this.tellAccess();
    } catch (error) {
      console.warn("The socket doesn't answer.", error);
    }
    return this.access;
  }
  get access(): LiveAccess {
    const { isPossible, reason, marbles } = this.serverAccess;
    return { live: this.isPluggedIn, canBeLive: isPossible, reason, marbles };
  }
  /** Calls back now, and with every change: the plug, the reason, or a marble. Returns how to stop. */
  onAccess(listener: (access: LiveAccess) => void): () => void {
    listener(this.access);
    this.accessListeners.add(listener);
    return () => this.accessListeners.delete(listener);
  }
  private takeAccess(access: Access): void {
    this.serverAccess = access;
    if (!access.isPossible) this.isPluggedIn = false;
    this.tellAccess();
  }
  private tellAccess(): void {
    for (const listener of this.accessListeners) listener(this.access);
  }

  /** Each new Ethereum block, just now, for real, without a key. Never calls back in a copy without its server. Returns how to stop. */
  onHeartbeat(listener: (height: number) => void): () => void {
    if (!this.hasServer) return () => {};
    const beats = new EventSource("./api/heartbeat");
    beats.onmessage = (message) => listener(JSON.parse(message.data).height);
    return () => beats.close();
  }

  async level(id: ChapterId): Promise<LevelData> {
    if (this.live) {
      try {
        return await getJson<LevelData>(`./api/level/${id}`);
      } catch (error) {
        console.warn("Playing the recorded level instead.", error);
      }
    }
    return getJson<LevelData>(`./data/level-${id}.json`);
  }

  async head(): Promise<number> {
    if (this.live) {
      try {
        return (await getJson<{ height: number }>("./api/height")).height;
      } catch {
        // Falls through to the height the recording was made at.
      }
    }
    return (await getJson<LevelData>("./data/level-head.json")).blocks.at(-1)!.number;
  }

  /** Calls back with each new block, as Ethereum makes them. Returns how to stop. */
  followHead(level: LevelData, onBlock: (block: LevelBlock) => void): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let next = Math.floor(level.blocks.length / 2);
    const replay = () => {
      if (stopped) return;
      timer = setTimeout(() => {
        onBlock(level.blocks[next++ % level.blocks.length]!);
        replay();
      }, SLOT_MILLISECONDS);
    };
    const stopReplay = () => {
      stopped = true;
      clearTimeout(timer);
    };
    if (!this.live) {
      replay();
      return stopReplay;
    }
    const events = new EventSource("./api/head");
    events.onmessage = (message) => onBlock(JSON.parse(message.data));
    // It comes back by itself after a hiccup. Turned away for good, the recording goes on.
    events.onerror = () => {
      if (events.readyState === EventSource.CLOSED) replay();
    };
    return () => {
      events.close();
      stopReplay();
    };
  }

  async deploy(spec: IndexerSpec): Promise<IndexerRun> {
    this.run?.stop();
    const run = await this.start(spec);
    this.run = run;
    if (spec.piece) this.found.set(chapterOfPiece(spec.piece), run);
    return run;
  }

  private async start(spec: IndexerSpec): Promise<IndexerRun> {
    if (this.live) {
      const run = await this.deployToServer(spec, "live");
      if (run) return run;
    } else if (this.tapes.has(spec.id)) {
      const run = await this.deployToServer(spec, "tape").catch((error) => (console.warn("The tape is stuck. Playing the recording instead.", error), null));
      if (run) return run;
    }
    return this.deployRecorded(spec, this.live ? (this.access.reason ?? undefined) : undefined);
  }

  /** What the player's latest machine for this chapter found with its piece, or else what the recorded one did. */
  async lastRows(chapter: ChapterId): Promise<Found | null> {
    const piece = PIECES[chapter];
    if (!piece) return null;
    const run = this.found.get(chapter);
    if (run?.progress.rows?.length) return { piece: piece.id, rows: run.progress.rows, fact: run.progress.fact ?? null, source: "yours" };
    // Somebody else's contract would only confuse.
    if (chapter === "dyor") return null;
    const recordings = await this.recorded("pieces");
    const [, rows, fact] = Object.entries(recordings).find(([id]) => id.endsWith(`-${piece.id}`))?.[1].rows?.at(-1) ?? [];
    return rows ? { piece: piece.id, rows, fact: fact ?? null, source: "recorded" } : null;
  }

  /** Builds a tower on a chain that then changes its mind. Without Postgres there is nothing to roll back, so then it is the recording. */
  async reorg(onEvent: (event: ReorgEvent) => void): Promise<ReorgDemo> {
    const label = "staged chain, real rollback";
    let isStopped = false;
    let finish = () => {};
    const finished = new Promise<void>((done) => (finish = done));
    const replay = async () => {
      const { events } = await getJson<RecordedReorg>("./data/reorg.json");
      const [first = 0] = events[0] ?? [];
      const started = performance.now();
      for (const [at, event] of events) {
        await wait(at - first - (performance.now() - started));
        if (isStopped) return;
        onEvent(event);
      }
      finish();
    };
    if (!this.postgres) {
      void replay().catch((error) => {
        console.warn("The toy chain didn't load.", error);
        finish();
      });
      return { label, source: "recorded", finished, stop: () => ((isStopped = true), finish()) };
    }
    const events = new EventSource("./api/reorg");
    // The server hangs up after the last brick.
    events.onerror = () => {
      events.close();
      finish();
    };
    events.onmessage = (message) => onEvent(JSON.parse(message.data));
    return { label, source: "live", finished, stop: () => events.onerror!(new Event("stopped")) };
  }

  /** The payouts inside payouts that emptied The DAO. */
  dolls(): Promise<DaoDolls> {
    return getJson<DaoDolls>("./data/dao-dolls.json");
  }

  /** The machine as a project of its own, that runs without the game. */
  takeHome(run: IndexerRun): TakeHome {
    const files = projectToTakeHome(run.spec);
    const folder = Object.fromEntries(Object.entries(files).map(([path, content]) => [`${run.spec.id}/${path}`, content]));
    const blob = new Blob([zip(folder)], { type: "application/zip" });
    const fileName = `${run.spec.id}.zip`;
    const save = () => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    };
    return { fileName, files, blob, save };
  }

  private recorded(file: "indexers" | "pieces"): Promise<Record<string, RecordedRun>> {
    const known = this.recordings.get(file) ?? getJson<Record<string, RecordedRun>>(`./data/${file}.json`);
    this.recordings.set(file, known);
    // One that didn't arrive may the next time.
    known.catch(() => this.recordings.delete(file));
    return known;
  }

  /** `null` when the live chain isn't there after all. */
  private async deployToServer(spec: IndexerSpec, feed: IndexerProgress["feed"]): Promise<IndexerRun | null> {
    const response = await fetch(`./api/forge?feed=${feed}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(spec) });
    const body = await response.json();
    if (response.status === 503) return null;
    if (!response.ok) throw new Error(body.error);
    const run = new IndexerRun(spec, body);
    const poll = async () => {
      if (run.isStopped) return;
      try {
        const progress = await getJson<IndexerProgress>(`./api/forge/${spec.id}`);
        if (progress.lostLine) return await this.goOnFromTape(run, progress);
        run.update(progress);
      } catch (error) {
        console.warn("Lost sight of the indexer for a moment.", error);
      }
      if (run.progress.status !== "done" && run.progress.status !== "failed") setTimeout(poll, run.progress.status === "realtime" ? 1000 : 250);
    };
    void poll();
    if (spec.piece === "postman") this.waitForPostman(run);
    return run;
  }

  /** The live chain went away under a machine. */
  private async goOnFromTape(run: IndexerRun, lost: IndexerProgress): Promise<void> {
    const lostLine = lost.lostLine!;
    // It had its answer already, and keeps it.
    if (run.settled) return run.update({ ...run.progress, lostLine });
    const recording = await this.findRecording(run.spec);
    if (recording) this.play(run, recording, lostLine);
    else run.update({ ...lost, error: `${lostLine} There is no tape of this one either. The cassettes on the list have theirs.` });
  }

  private waitForPostman(run: IndexerRun): void {
    const url = `./api/deliveries/${run.spec.id}`;
    const letters = new EventSource(url);
    letters.onmessage = (message) => {
      if (run.isStopped) letters.close();
      else run.deliver(JSON.parse(message.data));
    };
    // By the time it is done he has brought everything, and the page has it a moment later.
    run.whenSettled(() => setTimeout(() => letters.close(), 1000));
    run.onDoor = (isShut) =>
      void fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ isShut }) }).catch((error) => console.warn("The door is stuck.", error));
  }

  private async findRecording(spec: IndexerSpec): Promise<RecordedRun | undefined> {
    return (await this.recorded(spec.piece ? "pieces" : "indexers"))[spec.id];
  }

  private async deployRecorded(spec: IndexerSpec, lostLine?: string): Promise<IndexerRun> {
    const recording = await this.findRecording(spec);
    if (!recording) throw new Error(`${lostLine ? `${lostLine} ` : ""}There is no tape of that one. The cassettes on the list have theirs.`);
    const run = new IndexerRun(spec, { ...NOTHING_YET, id: spec.id, startBlock: recording.startBlock, endBlock: recording.endBlock, block: recording.startBlock });
    this.play(run, recording, lostLine);
    return run;
  }

  /** Plays a recording into a run, from its beginning. */
  private play(run: IndexerRun, recording: RecordedRun, lostLine?: string): void {
    const { spec } = run;
    const { rows, chains, deliveries = [], log, startBlock, endBlock } = recording;
    const last = recording.frames.at(-1)!;
    const isFinite = last[4] === "done";
    const frames = isFinite && !spec.piece && !chains ? evenly(recording.frames, startBlock) : recording.frames;
    const { shortest, longest } = REPLAY_MILLISECONDS[spec.piece ? "withPiece" : "plain"];
    /** Real milliseconds for each one played. */
    const pace = isFinite ? last[0] / Math.min(longest, Math.max(shortest, last[0])) : 1;
    const speedometer = new Speedometer();
    let eventsPerSecond = 0;
    let index = -1;
    const at = (elapsed: number): IndexerProgress => {
      while (index + 1 < frames.length && frames[index + 1]![0] <= elapsed) {
        index++;
        const [frameElapsed, frameEvents, , , frameStatus] = frames[index]!;
        eventsPerSecond = frameStatus === "done" ? averageSpeed(frameEvents, frameElapsed) : speedometer.read(frameElapsed, frameEvents);
      }
      const [, events = 0, block = startBlock, answer = "0", status = "starting" as const] = frames[index] ?? [];
      const found = rows?.findLast(([from]) => from <= elapsed);
      return {
        id: spec.id,
        mode: "recorded",
        feed: "tape",
        recordedAt: recording.recordedAt,
        ...(lostLine ? { lostLine } : {}),
        ...(recording.stoppedEarly ? { stoppedEarly: true } : {}),
        startBlock,
        endBlock,
        elapsed: Math.min(elapsed, isFinite ? last[0] : Infinity),
        events,
        block,
        answer,
        status,
        eventsPerSecond,
        chains: chains?.[index] ?? [{ id: spec.chainId, startBlock, block, head: endBlock, events, isReady: status === "done" || status === "realtime" }],
        // The log came in over the run, so it is played back over the run.
        log: log.slice(0, 2 + Math.ceil((log.length - 2) * Math.min(1, elapsed / Math.max(1, last[0])))),
        ...(spec.piece ? { piece: spec.piece, rows: found?.[1] ?? [], fact: found?.[2] ?? null } : {}),
      };
    };
    let isDoorShut = false;
    if (spec.piece === "postman") run.onDoor = (isShut) => (isDoorShut = isShut);
    const started = performance.now();
    let brought = 0;
    const tick = () => {
      if (run.isStopped) return;
      const elapsed = (performance.now() - started) * pace;
      while (!isDoorShut && brought < deliveries.length && deliveries[brought]!.at <= elapsed) run.deliver(deliveries[brought++]!);
      const progress = at(elapsed);
      const isWaitingAtTheDoor = progress.status === "done" && brought < deliveries.length;
      run.update(isWaitingAtTheDoor ? { ...progress, status: "indexing" } : progress);
      if (index < frames.length - 1 || isWaitingAtTheDoor) setTimeout(tick, 80);
    };
    tick();
  }

  async research(chainId: number, address: string): Promise<Research> {
    const known = async () => (await getJson<Research[]>("./data/research.json")).find((entry) => entry.chainId === chainId && entry.address.toLowerCase() === address.toLowerCase());
    if (!this.live) {
      const found = await known();
      if (found) return found;
      throw new Error("There is no tape of that one. Pick one from the list, or run the game on your own computer with a key of your own: the README knows how.");
    }
    // The ones on the list are the same live and recorded, so they cost nothing.
    const found = await known().catch(() => undefined);
    if (found) return found;
    return getJson<Research>(`./api/dyor?chain=${chainId}&address=${encodeURIComponent(address)}`);
  }
}

/** The most of a replay that goes by with nothing new, before it is filled in. */
const LONGEST_GAP = 1 / 40;
/**
 * Many runs were over before they had been looked at twice: a recording of those is one long wait, and then all of it at
 * once. What came between two looks is spread evenly over the time between them, from the start. The totals stay as they were.
 */
function evenly(frames: Frame[], startBlock: number): Frame[] {
  const end = frames.at(-1)!;
  let from: Frame = [0, 0, startBlock, "0", "indexing"];
  return frames.filter((frame) => frame[1] > 0 || frame === end).flatMap((to) => {
    const steps = Math.max(1, Math.ceil((to[0] - from[0]) / end[0] / LONGEST_GAP));
    const [elapsed, events, block, answer] = from;
    from = to;
    const filled = Array.from({ length: steps - 1 }, (_, i): Frame => {
      const share = (i + 1) / steps;
      return [elapsed + (to[0] - elapsed) * share, Math.floor(events + (to[1] - events) * share), Math.floor(block + (to[2] - block) * share), String(BigInt(answer) + ((BigInt(to[3]) - BigInt(answer)) * BigInt(i + 1)) / BigInt(steps)), "indexing"];
    });
    return [...filled, to];
  });
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Expected JSON from ${url} and got something else (${response.status}).`);
  }
  if (!response.ok) throw new Error(body?.error ?? `${response.status} from ${url}`);
  return body as T;
}

const wait = (milliseconds: number) => new Promise((done) => setTimeout(done, Math.max(0, milliseconds)));

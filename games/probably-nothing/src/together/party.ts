import { HANGS_UP, readFromRelay, writeToRelay, type Presence, type Read, type Said, type ToRelay, type Who } from "./protocol.ts";

const HERE_EVERY = 125;
/** For somebody who stands still or has the brake on. */
const STILL_HERE_EVERY = 1000;
/** Others are shown this far in the past, so there is nearly always a step on both sides to draw between. */
const DELAY = 260;
/** A step that is missing is made up for this long. */
const GUESSES_FOR = 700;
const QUIET_AFTER = 3000;
const KEPT_STEPS = 12;
const TRIES = 5;

/** Somebody else, and where they have lately been. */
export class Companion {
  readonly seat: number;
  readonly who: Who;
  private steps: Presence[] = [];
  /** How far our clock is ahead of theirs, journey of the message included: the quickest one tells best. */
  private ahead = Infinity;
  private heardAt = -Infinity;

  constructor(seat: number, who: Who) {
    this.seat = seat;
    this.who = who;
  }
  hear(here: Presence, now: number): void {
    const last = this.steps.at(-1);
    // Their page was opened again, or a step overtook another.
    if (last && here.at <= last.at) {
      if (last.at - here.at < 5000) return;
      this.steps = [];
      this.ahead = Infinity;
    }
    if (last && (last.ride !== here.ride || last.block !== here.block)) this.steps = [];
    // Clocks drift apart by a few milliseconds a minute, so the best guess slowly gives way.
    this.ahead = Math.min(this.ahead + 0.05, now - here.at);
    this.heardAt = now;
    this.steps.push(here);
    if (this.steps.length > KEPT_STEPS) this.steps.shift();
  }
  get latest(): Presence | null {
    return this.steps.at(-1) ?? null;
  }
  /** Nothing from them for a while: their page is in the background, or their line is bad. */
  isQuiet(now: number): boolean {
    return now - this.heardAt > QUIET_AFTER;
  }
  /** Where to draw them. */
  at(now: number): Presence | null {
    const last = this.steps.at(-1);
    if (!last) return null;
    const time = now - this.ahead - DELAY;
    if (time >= last.at) return { ...last, z: last.z - (last.isPaused ? 0 : (last.speed * Math.min(time - last.at, GUESSES_FOR)) / 1000) };
    const i = this.steps.findIndex((step) => step.at > time);
    const [before, after] = [this.steps[i - 1], this.steps[i]!];
    if (!before) return after;
    const t = (time - before.at) / (after.at - before.at);
    const between = (a: number, b: number) => a + (b - a) * t;
    return { ...after, at: time, z: between(before.z, after.z), aim: [between(before.aim[0], after.aim[0]), between(before.aim[1], after.aim[1]), between(before.aim[2], after.aim[2])] };
  }
}

export interface PartyEvents {
  joined?(companion: Companion): void;
  left?(companion: Companion): void;
  read?(companion: Companion, read: Read): void;
  whistled?(companion: Companion): void;
}
type Socket = Pick<WebSocket, "send" | "close" | "readyState" | "onopen" | "onmessage" | "onclose">;
interface Joining {
  /** Where the relay is. */
  address: string;
  id: string;
  who: Who;
  open?: (address: string) => Socket;
  now?: () => number;
}

/** A few lamps on the same line. If the relay is away or goes away, the player is simply alone: nothing here ever throws or tells. */
export class Party {
  readonly id: string;
  readonly companions = new Map<number, Companion>();
  events: PartyEvents = {};
  private readonly joining: Required<Joining>;
  private socket: Socket | null = null;
  private failures = 0;
  private hasLeft = false;
  private isWelcome = false;
  private saidAt = -Infinity;
  private last: Presence | null = null;

  constructor(joining: Joining) {
    this.joining = { open: (address) => new WebSocket(address), now: () => performance.now(), ...joining };
    this.id = joining.id;
    this.connect();
  }
  get isOver(): boolean {
    return this.hasLeft;
  }
  get now(): number {
    return this.joining.now();
  }

  private connect(): void {
    const { address, id, who, open } = this.joining;
    let socket: Socket;
    try {
      socket = open(address);
    } catch {
      // An address that isn't one, or a page whose rules forbid it. Trying again would change nothing.
      this.hasLeft = true;
      return;
    }
    this.socket = socket;
    socket.onopen = () => this.send({ kind: "hello", party: id, who });
    socket.onmessage = ({ data }) => typeof data === "string" && this.hear(data);
    socket.onclose = ({ code }) => {
      for (const companion of [...this.companions.values()]) this.forget(companion);
      this.isWelcome = false;
      if (this.hasLeft) return;
      const isFinal = ([HANGS_UP.full, HANGS_UP.over, HANGS_UP.outdated, HANGS_UP.rude, HANGS_UP.unreadable] as number[]).includes(code);
      if (isFinal || ++this.failures > TRIES) return void (this.hasLeft = true);
      setTimeout(() => this.hasLeft || this.connect(), 1000 * 2 ** (this.failures - 1) * (0.7 + Math.random() * 0.6));
    };
  }
  private send(message: ToRelay): void {
    if (this.socket?.readyState === 1) this.socket.send(writeToRelay(message));
  }
  private forget(companion: Companion): void {
    this.companions.delete(companion.seat);
    this.events.left?.(companion);
  }
  private hear(text: string): void {
    const message = readFromRelay(text);
    if (!message) return;
    if (message.kind === "welcome") {
      this.failures = 0;
      this.isWelcome = true;
      for (const { seat, who } of message.others) this.meet(seat, who);
      return;
    }
    if (message.kind === "joined") return this.meet(message.seat, message.who);
    const companion = this.companions.get(message.seat);
    if (!companion) return;
    if (message.kind === "left") return this.forget(companion);
    const { said } = message;
    if (said.kind === "here") companion.hear(said.here, this.now);
    else if (said.kind === "read") this.events.read?.(companion, said.read);
    else this.events.whistled?.(companion);
  }
  private meet(seat: number, who: Who): void {
    const companion = new Companion(seat, who);
    this.companions.set(seat, companion);
    this.events.joined?.(companion);
    // Whoever is new sees everybody at once, also those standing still.
    this.saidAt = -Infinity;
  }

  /** Call it every frame with where the player is. It says so only as often as needed. */
  here(here: Omit<Presence, "at">): void {
    const { now, last } = this;
    if (!this.isWelcome || this.companions.size === 0) return;
    const isSame = last !== null && last.z === here.z && last.isPaused === here.isPaused && last.aim.every((value, i) => Math.abs(value - here.aim[i]!) < 5);
    if (now - this.saidAt < (isSame ? STILL_HERE_EVERY : HERE_EVERY)) return;
    this.saidAt = now;
    this.last = { ...here, at: Math.round(now) };
    this.send({ kind: "here", here: this.last });
  }
  say(said: Exclude<Said, { kind: "here" }>): void {
    if (this.isWelcome && this.companions.size > 0) this.send(said);
  }
  leave(): void {
    this.hasLeft = true;
    this.socket?.close();
  }
  /** The ride somebody is on right now, and how far they've got: the last of them, so that nobody is overtaken by a newcomer. */
  get meeting(): { ride: number; block: number; z: number } | null {
    const riding = [...this.companions.values()].filter((companion) => !companion.isQuiet(this.now)).flatMap(({ latest }) => latest ?? []);
    const [first] = riding;
    if (!first) return null;
    return { ride: first.ride, block: first.block, z: Math.max(...riding.filter(({ ride, block }) => ride === first.ride && block === first.block).map(({ z }) => z)) / 100 };
  }
}

/** Where a relay would be: the one this copy was built with, or this copy's own server. */
export function relayAddress({ configured, hasOwnServer, page }: { configured: string | undefined; hasOwnServer: boolean; page: string }): string | null {
  if (configured) return configured;
  if (!hasOwnServer) return null;
  const { protocol, host } = new URL(page);
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/together`;
}

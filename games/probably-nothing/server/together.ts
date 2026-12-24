// Passes lamps on between the few people of one party. It keeps nothing, writes nothing down, and knows
// nobody: `node server/together.ts` runs it alone. docs/HOSTING.md says how to host it.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { HANGS_UP, MOST_BYTES, MOST_IN_PARTY, readToRelay, type Who, writeFromRelay, type FromRelay } from "../src/together/protocol.ts";

export const RELAY_PATH = "/together";

const LIMITS = {
  /** A page says where it is eight times a second. */
  messagesPerSecond: 20,
  burst: 40,
  /** Messages over that are dropped. After this many of them it is no longer a page of ours. */
  patience: 200,
  helloMilliseconds: 5000,
  pingMilliseconds: 20_000,
  /** Without a word, or an answer to a ping. */
  silenceMilliseconds: 50_000,
  partyMilliseconds: 3 * 60 * 60 * 1000,
  guests: 2000,
  /** Bytes waiting for somebody with a slow line, after which they miss a few steps of the others. */
  behind: 16_000,
  farBehind: 128_000,
};
export type RelayLimits = typeof LIMITS;

const WEBSOCKET_ID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE = { text: 1, close: 8, ping: 9, pong: 10 };

/** One end of a WebSocket: RFC 6455 for messages that are short and come in one piece, which is all a page of ours sends. */
class Line {
  onText: ((text: string) => void) | null = null;
  onEnd: (() => void) | null = null;
  heardAt = Date.now();
  private waiting: Buffer = Buffer.alloc(0);
  private hasEnded = false;
  private readonly socket: Duplex;

  constructor(socket: Duplex) {
    this.socket = socket;
    socket.on("data", (data: Buffer) => this.take(data));
    // A lost line gives an error first. "close" always follows.
    socket.on("error", () => {});
    socket.on("close", () => this.end());
  }
  get behind(): number {
    return this.socket.writableLength;
  }
  say(text: string): void {
    this.frame(OPCODE.text, Buffer.from(text));
  }
  ping(): void {
    this.frame(OPCODE.ping, Buffer.alloc(0));
  }
  hangUp(code: number): void {
    if (this.hasEnded) return;
    const reason = Buffer.alloc(2);
    reason.writeUInt16BE(code);
    this.frame(OPCODE.close, reason);
    this.end();
    this.socket.end();
    // For whoever never hangs up on their side.
    setTimeout(() => this.socket.destroy(), 2000).unref();
  }
  drop(): void {
    this.end();
    this.socket.destroy();
  }
  private end(): void {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.waiting = Buffer.alloc(0);
    this.onEnd?.();
  }
  private frame(opcode: number, body: Buffer): void {
    if (this.hasEnded || !this.socket.writable) return;
    const header = body.length < 126 ? Buffer.from([0x80 | opcode, body.length]) : Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255]);
    this.socket.write(Buffer.concat([header, body]));
  }
  take(data: Buffer): void {
    this.heardAt = Date.now();
    this.waiting = this.waiting.length ? Buffer.concat([this.waiting, data]) : data;
    while (!this.hasEnded && this.waiting.length >= 2) {
      const [first, second] = [this.waiting[0]!, this.waiting[1]!];
      const opcode = first & 15;
      // In one piece, no extensions, and masked, as everything from a browser is.
      if ((first & 0xf0) !== 0x80 || (second & 0x80) === 0) return this.hangUp(1002);
      const short = second & 127;
      // Refused by its header, before any of it is kept.
      if (short === 127 || (opcode >= 8 && short > 125)) return this.hangUp(HANGS_UP.tooLong);
      const bodyAt = short === 126 ? 8 : 6;
      if (this.waiting.length < bodyAt) return;
      const length = short === 126 ? this.waiting.readUInt16BE(2) : short;
      if (length > MOST_BYTES) return this.hangUp(HANGS_UP.tooLong);
      if (this.waiting.length < bodyAt + length) return;
      const body = Buffer.from(this.waiting.subarray(bodyAt, bodyAt + length));
      for (let i = 0; i < length; i++) body[i]! ^= this.waiting[bodyAt - 4 + (i % 4)]!;
      this.waiting = this.waiting.subarray(bodyAt + length);
      if (opcode === OPCODE.text) this.onText?.(body.toString());
      else if (opcode === OPCODE.ping) this.frame(OPCODE.pong, body);
      else if (opcode === OPCODE.close) return this.hangUp(1000);
      else if (opcode !== OPCODE.pong) return this.hangUp(1003);
    }
  }
}

interface Guest {
  line: Line;
  party: Party | null;
  seat: number;
  who: Who | null;
  tokens: number;
  countedAt: number;
  dropped: number;
}
interface Party {
  id: string;
  guests: Map<number, Guest>;
  endsAt: number;
}

/** Whose pages may join: the game on this computer, and the origins it is told about. */
export const originCheck = (allowed: readonly string[]) => (origin: string | undefined): boolean =>
  origin !== undefined && (allowed.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));

export class Relay {
  private readonly limits: RelayLimits;
  private readonly isWelcome: (origin: string | undefined) => boolean;
  private readonly parties = new Map<string, Party>();
  private readonly guests = new Set<Guest>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor({ isWelcome = originCheck([]), limits = {} }: { isWelcome?: (origin: string | undefined) => boolean; limits?: Partial<RelayLimits> } = {}) {
    this.isWelcome = isWelcome;
    this.limits = { ...LIMITS, ...limits };
    this.timer = setInterval(() => this.lookRound(), Math.min(5000, this.limits.pingMilliseconds));
    this.timer.unref();
  }
  /** How many there are. The only thing it can tell anybody. */
  get count(): { parties: number; guests: number } {
    return { parties: this.parties.size, guests: this.guests.size };
  }

  /** Answers on a server that is already there. Upgrades to other paths are left to whoever else listens. */
  attachTo(server: Server): void {
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (request.url?.split("?")[0] === RELAY_PATH) this.answer(request, socket, head);
      // Nobody else listens, and Node would leave the line open for ever.
      else if (server.listenerCount("upgrade") === 1) socket.destroy();
    });
  }
  private answer(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const key = request.headers["sec-websocket-key"];
    if (request.method !== "GET" || request.headers.upgrade?.toLowerCase() !== "websocket" || request.headers["sec-websocket-version"] !== "13" || !/^[\w+/]{22}==$/.test(key ?? "")) return void refuse("400 Bad Request");
    if (!this.isWelcome(request.headers.origin)) return void refuse("403 Forbidden");
    if (this.guests.size >= this.limits.guests) return void refuse("503 Service Unavailable");
    const accept = createHash("sha1").update(key + WEBSOCKET_ID).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    if ("setNoDelay" in socket) (socket as Duplex & { setNoDelay(on: boolean): void }).setNoDelay(true);

    const line = new Line(socket);
    const guest: Guest = { line, party: null, seat: -1, who: null, tokens: this.limits.burst, countedAt: Date.now(), dropped: 0 };
    this.guests.add(guest);
    const sayHello = setTimeout(() => guest.party ?? line.hangUp(HANGS_UP.rude), this.limits.helloMilliseconds);
    sayHello.unref();
    line.onEnd = () => {
      clearTimeout(sayHello);
      this.leave(guest);
    };
    line.onText = (text) => this.hear(guest, text);
    if (head.length) line.take(head);
  }

  private hear(guest: Guest, text: string): void {
    const now = Date.now();
    guest.tokens = Math.min(this.limits.burst, guest.tokens + ((now - guest.countedAt) / 1000) * this.limits.messagesPerSecond);
    guest.countedAt = now;
    if (guest.tokens < 1) {
      if (++guest.dropped > this.limits.patience) guest.line.hangUp(HANGS_UP.rude);
      return;
    }
    guest.tokens--;
    const message = readToRelay(text);
    if (message === "outdated") return guest.line.hangUp(HANGS_UP.outdated);
    if (!message || (message.kind === "hello") !== (guest.party === null)) return guest.line.hangUp(HANGS_UP.unreadable);
    if (message.kind === "hello") return this.join(guest, message.party, message.who);
    this.tell(guest, { kind: "said", seat: guest.seat, said: message });
  }

  private join(guest: Guest, id: string, who: Who): void {
    const party = this.parties.get(id) ?? { id, guests: new Map<number, Guest>(), endsAt: Date.now() + this.limits.partyMilliseconds };
    if (party.guests.size >= MOST_IN_PARTY) return guest.line.hangUp(HANGS_UP.full);
    this.parties.set(id, party);
    const others = [...party.guests.values()].map((other) => ({ seat: other.seat, who: other.who! }));
    let seat = 0;
    while (party.guests.has(seat)) seat++;
    Object.assign(guest, { party, seat, who });
    party.guests.set(seat, guest);
    guest.line.say(writeFromRelay({ kind: "welcome", seat, others }));
    this.tell(guest, { kind: "joined", seat, who });
  }
  private leave(guest: Guest): void {
    this.guests.delete(guest);
    const { party, seat } = guest;
    if (!party) return;
    guest.party = null;
    party.guests.delete(seat);
    if (party.guests.size === 0) return void this.parties.delete(party.id);
    const goodbye = writeFromRelay({ kind: "left", seat });
    for (const other of party.guests.values()) other.line.say(goodbye);
  }
  private tell(from: Guest, message: FromRelay): void {
    const text = writeFromRelay(message);
    const isMissable = message.kind === "said" && message.said.kind === "here";
    for (const other of [...(from.party?.guests.values() ?? [])]) {
      if (other === from) continue;
      if (other.line.behind > this.limits.farBehind) other.line.drop();
      else if (!isMissable || other.line.behind < this.limits.behind) other.line.say(text);
    }
  }

  private pingIn = 0;
  private lookRound(): void {
    const now = Date.now();
    for (const { line } of [...this.guests]) if (now - line.heardAt > this.limits.silenceMilliseconds) line.drop();
    for (const party of [...this.parties.values()]) if (now > party.endsAt) for (const { line } of [...party.guests.values()]) line.hangUp(HANGS_UP.over);
    if (now < this.pingIn) return;
    this.pingIn = now + this.limits.pingMilliseconds;
    for (const { line } of this.guests) line.ping();
  }
  close(): void {
    clearInterval(this.timer);
    for (const { line } of [...this.guests]) line.hangUp(1001);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const origins = (process.env.TOGETHER_ORIGINS ?? "").split(",").map((origin) => origin.trim().replace(/\/$/, "")).filter(Boolean);
  const port = Number(process.env.PORT ?? 2141);
  const host = process.env.HOST ?? "127.0.0.1";
  const relay = new Relay({ isWelcome: originCheck(origins) });
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 5000 }, (request, response) => {
    // For whoever keeps it running to see that it does.
    response.writeHead(request.url === "/" ? 200 : 404, { "content-type": "text/plain", "cache-control": "no-store" }).end(request.url === "/" ? "ok" : "404");
  });
  relay.attachTo(server);
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is taken. Set PORT to a free one, such as PORT=${port + 1}.` : error);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`Lamps are passed on at ws://${host}:${port}${RELAY_PATH}`);
    console.log(origins.length ? `Pages from ${origins.join(", ")} may join.` : "Only pages on this computer may join. Set TOGETHER_ORIGINS to where the game is hosted, such as TOGETHER_ORIGINS=https://envio.dev");
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
    relay.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}

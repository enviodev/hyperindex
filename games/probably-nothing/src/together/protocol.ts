import { isPartyId, type Lamp } from "./lamp-code.ts";
import { LAMP_COLORS, LAMP_NAMES, RIDES } from "./lamp-list.ts";

/**
 * What lamps on the same line tell each other. Both ends read a message with the same functions, and
 * the relay writes it out again from what it understood: numbers within bounds, and never any text.
 */
export const PROTOCOL = 1;
export const MOST_IN_PARTY = 8;
/** No message is near this. In bytes. */
export const MOST_BYTES = 256;
/** Why the relay hangs up, and whether it's worth coming back. */
export const HANGS_UP = { full: 4001, over: 4002, outdated: 4003, rude: 1008, tooLong: 1009, unreadable: 1007 } as const;

export type Who = Pick<Lamp, "color" | "name" | "serial">;
/** Where somebody is. Lengths are in centimetres, in line space: `line.ts` bends it. */
export interface Presence {
  /** Milliseconds on the sender's own clock, which is nobody else's business but tells the order and the pace. */
  at: number;
  /** A place in `RIDES`. */
  ride: number;
  /** The first block, since the head of the chain is somewhere else for everybody. */
  block: number;
  z: number;
  /** Centimetres a second. */
  speed: number;
  aim: [x: number, y: number, ahead: number];
  isPaused: boolean;
}
export interface Read {
  ride: number;
  block: number;
  hall: number;
  /** Its place in the hall. */
  record: number;
}
export type Said = { kind: "here"; here: Presence } | { kind: "read"; read: Read } | { kind: "whistle" };
export type ToRelay = { kind: "hello"; party: string; who: Who } | Said;
export type FromRelay =
  | { kind: "welcome"; seat: number; others: { seat: number; who: Who }[] }
  | { kind: "joined"; seat: number; who: Who }
  | { kind: "left"; seat: number }
  | { kind: "said"; seat: number; said: Said };

const isWhole = (value: unknown, least: number, most: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
const isSeat = (value: unknown): value is number => isWhole(value, 0, MOST_IN_PARTY - 1);
const list = (text: string): unknown[] | null => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

const writeWho = ({ color, name, serial }: Who) => [color, name, serial];
function readWho(values: unknown[]): Who | null {
  const [color, name, serial] = values;
  return values.length === 3 && isWhole(color, 0, LAMP_COLORS.length - 1) && isWhole(name, 0, LAMP_NAMES.length - 1) && isWhole(serial, 0, 255) ? { color, name, serial } : null;
}

function saidAsList(said: Said): unknown[] {
  if (said.kind === "whistle") return ["w"];
  if (said.kind === "read") return ["r", said.read.ride, said.read.block, said.read.hall, said.read.record];
  const { at, ride, block, z, speed, aim, isPaused } = said.here;
  return ["h", at, ride, block, z, speed, ...aim, Number(isPaused)];
}
function readSaid([kind, ...values]: unknown[]): Said | null {
  if (kind === "w") return values.length === 0 ? { kind: "whistle" } : null;
  if (kind === "r") {
    const [ride, block, hall, record] = values;
    if (values.length !== 4 || !isWhole(ride, 0, RIDES.length - 1) || !isWhole(block, 0, 1e10) || !isWhole(hall, 0, 99) || !isWhole(record, 0, 99)) return null;
    return { kind: "read", read: { ride, block, hall, record } };
  }
  if (kind !== "h" || values.length !== 9) return null;
  const [at, ride, block, z, speed, x, y, ahead, isPaused] = values;
  if (!isWhole(at, 0, 1e12) || !isWhole(ride, 0, RIDES.length - 1) || !isWhole(block, 0, 1e10) || !isWhole(z, -100_000, 10_000) || !isWhole(speed, 0, 3000)) return null;
  if (!isWhole(x, -400, 400) || !isWhole(y, -100, 600) || !isWhole(ahead, -1000, 4000) || !isWhole(isPaused, 0, 1)) return null;
  return { kind: "here", here: { at, ride, block, z, speed, aim: [x, y, ahead], isPaused: isPaused === 1 } };
}

export const writeToRelay = (message: ToRelay): string =>
  JSON.stringify(message.kind === "hello" ? ["hello", PROTOCOL, message.party, ...writeWho(message.who)] : saidAsList(message));

export function readToRelay(text: string): ToRelay | "outdated" | null {
  const values = list(text);
  if (!values) return null;
  const [kind, version, party, ...rest] = values;
  if (kind !== "hello") return readSaid(values);
  if (version !== PROTOCOL) return "outdated";
  const who = readWho(rest);
  return who && isPartyId(party) ? { kind: "hello", party, who } : null;
}

export function writeFromRelay(message: FromRelay): string {
  switch (message.kind) {
    case "welcome":
      return JSON.stringify(["welcome", message.seat, message.others.map(({ seat, who }) => [seat, ...writeWho(who)])]);
    case "joined":
      return JSON.stringify(["joined", message.seat, ...writeWho(message.who)]);
    case "left":
      return JSON.stringify(["left", message.seat]);
    case "said":
      return JSON.stringify(["said", message.seat, ...saidAsList(message.said)]);
  }
}

/** The page doesn't trust the relay any more than the relay trusts the page. */
export function readFromRelay(text: string): FromRelay | null {
  if (text.length > 2 * MOST_BYTES) return null;
  const [kind, seat, ...rest] = list(text) ?? [];
  if (!isSeat(seat)) return null;
  if (kind === "left") return { kind, seat };
  if (kind === "joined") {
    const who = readWho(rest);
    return who && { kind, seat, who };
  }
  if (kind === "said") {
    const said = readSaid(rest);
    return said && { kind, seat, said };
  }
  if (kind !== "welcome" || !Array.isArray(rest[0]) || rest[0].length >= MOST_IN_PARTY) return null;
  const others = rest[0].map((entry: unknown) => {
    const [other, ...values] = Array.isArray(entry) ? entry : [];
    const who = readWho(values);
    return isSeat(other) && who ? { seat: other, who } : null;
  });
  return others.every((other) => other !== null) ? { kind, seat, others } : null;
}

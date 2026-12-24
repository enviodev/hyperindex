import { KEEPSAKES, LAMP_COLORS, LAMP_NAMES, RIDES } from "./lamp-list.ts";

/** One lamp somebody lit. Everything is a small number, most of them places in `lamp-list.ts`. */
export interface Lamp {
  color: number;
  name: number;
  /** Stamped on its foot, 0 to 255: two people may both have a green Otto. */
  serial: number;
  keepsake: number;
  ride: number;
  /** Whoever lit it had found the answer of that ride. Which answer that is, the game knows by itself. */
  answered: boolean;
  /** How many people have had it, the one who lit it included. */
  hands: number;
}

export const MOST_LAMPS = 8;
export const MOST_HANDS = 31;
const VERSION = 1;
const BYTES = 4;

const checksum = (bytes: Uint8Array): number => {
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return ((hash >>> 16) ^ hash) & 0xffff;
};
const isPossible = ({ color, name, keepsake, ride, hands }: Lamp): boolean =>
  color < LAMP_COLORS.length && name < LAMP_NAMES.length && keepsake < KEEPSAKES.length && ride < RIDES.length && hands >= 1;

/** 10 to 47 letters. The first lamp is the sender's own. */
export function encodeLamps(lamps: readonly Lamp[]): string {
  if (lamps.length < 1 || lamps.length > MOST_LAMPS) throw new Error(`A link holds 1 to ${MOST_LAMPS} lamps, not ${lamps.length}.`);
  const bytes = new Uint8Array(1 + lamps.length * BYTES + 2);
  const view = new DataView(bytes.buffer);
  bytes[0] = (VERSION << 4) | (lamps.length - 1);
  for (const [i, { color, name, serial, keepsake, ride, answered, hands }] of lamps.entries()) {
    view.setUint32(1 + i * BYTES, ((color << 28) | (name << 22) | (serial << 14) | (keepsake << 10) | (ride << 6) | (Number(answered) << 5) | Math.min(hands, MOST_HANDS)) >>> 0);
  }
  view.setUint16(bytes.length - 2, checksum(bytes.subarray(0, -2)));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** `null` for anything that `encodeLamps` wouldn't have written. */
export function decodeLamps(code: string): Lamp[] | null {
  if (!/^[\w-]{10,47}$/.test(code)) return null;
  let text: string;
  try {
    text = atob(code.replaceAll("-", "+").replaceAll("_", "/"));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(text, (letter) => letter.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const count = (bytes[0]! & 15) + 1;
  if (bytes[0]! >> 4 !== VERSION || count > MOST_LAMPS || bytes.length !== 1 + count * BYTES + 2) return null;
  const lamps = Array.from({ length: count }, (_, i): Lamp => {
    const bits = view.getUint32(1 + i * BYTES);
    return { color: bits >>> 28, name: (bits >>> 22) & 63, serial: (bits >>> 14) & 255, keepsake: (bits >>> 10) & 15, ride: (bits >>> 6) & 15, answered: ((bits >>> 5) & 1) === 1, hands: bits & 31 };
  });
  // Also turns down the few other spellings base64 allows for the same bytes.
  return lamps.every(isPossible) && encodeLamps(lamps) === code ? lamps : null;
}

/** What is after the # in the address. A server never sees that part. */
export interface Fragment {
  lamps: Lamp[] | null;
  party: string | null;
}
export function readFragment(hash: string): Fragment {
  const fragment: Fragment = { lamps: null, party: null };
  if (hash.length > 200) return fragment;
  for (const part of hash.replace(/^#/, "").split("&")) {
    const [key, value = ""] = part.split("=");
    if (key === "lamp") fragment.lamps = decodeLamps(value);
    if (key === "party" && isPartyId(value)) fragment.party = value;
  }
  return fragment;
}

/** 128 bits that nobody can guess: having the link is the whole invitation. */
export const isPartyId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{22}$/.test(id);
export function newPartyId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

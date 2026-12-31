import { type Room, TIPS_FROM, WAYS } from "../../life/tumble.ts";

// Which way a duck in a scene can fall without anybody or anything in the way, at every second of it, and how far she can rock.
// Found by trying it out: `test/tumble-in-scenes.test.ts` does that, and says what to write here once a scene has changed.

/** Radians, by the numbers that are used below. */
export const ROCKS = [0, 0.08, 0.15, 0.3, 0.45, TIPS_FROM] as const;
/** By ride and by `duckKey`: how far along each of the first four of `WAYS`, and then those of all eight that are free to lie down in. */
const ROOM: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  genesis: { "1 right 0": "4225", "1 right 1": "5222", "2 left 0": "5000 04" },
  dao: { "1 right 0": "5323", "1 right 1": "2322 012", "2 right 0": "0000", "6 right 0": "0211 01", "7 right 0": "1221", "7 right 1": "5323 03", "2 left 0": "4222 0" },
  kitties: { "1 right 0": "3113 4", "2 right 0": "3233", "7 right 0": "0110" },
  defi: { "6 left 0": "0000", "8 right 0": "2321 1", "8 right 1": "5111 067", "8 left 0": "5000" },
  jpegs: { "1 right 0": "1222", "2 right 0": "2222", "2 right 1": "5323 0", "7 left 0": "2000", "1 left 0": "2212 0", "7 right 0": "2212", "7 right 1": "3252 017", "7 right 2": "2212" },
  peg: { "1 right 0": "1231", "3 right 0": "1232", "6 left 0": "2000", "7 right 0": "2332", "7 right 1": "4000" },
  merge: { "1 right 0": "4000 7", "2 right 0": "0000", "2 right 1": "5000 0", "6 right 0": "5000 04", "6 right 1": "2300 4", "6 right 2": "5000 067", "8 left 0": "2111", "8 left 1": "5000", "8 left 2": "2211" },
  halt: { "1 right 0": "3433 0", "2 left 0": "5543", "2 left 1": "2322 012", "7 left 0": "2322 0", "7 left 1": "0002", "7 left 2": "5434" },
  weekend: { "1 right 0": "5223 034", "1 right 1": "5000 04567", "5 right 0": "2222 34", "5 right 1": "0000 4", "8 right 0": "3321", "8 right 1": "2000" },
  letters: { "1 left 0": "5101", "2 right 0": "1452", "6 right 0": "2212 067", "6 right 1": "2322" },
  head: { "5 right 0": "3222", "5 right 1": "3222 0567", "9 left 0": "0020", "5 left 0": "2000 3", "9 right 0": "0320 0" },
  locks: { "2 left 0": "1000", "6 left 0": "2212", "6 left 1": "4323 0", "2 right 0": "1511 01", "2 right 1": "1520 5", "2 right 2": "4000 0", "6 right 0": "1145 34", "6 right 1": "5222 0" },
  morning: { "1 right 0": "5222 034", "1 right 1": "5000 7", "3 right 0": "5212", "3 right 1": "5555", "3 right 2": "5555", "3 right 3": "5555", "3 right 4": "5555", "3 right 5": "5555", "3 right 6": "5555", "4 left 0": "3000", "4 left 1": "2112 0" },
  "envelope kitties": { "0 right 0": "5434 04" },
  "envelope halt": { "6 right 0": "5545 04", "7 right 0": "1000" },
};
/** Of whom nobody has found it out. */
const UNKNOWN = "1111";
export function roomToTumble(look: string, key: string): Room {
  const [rocks, free = ""] = (ROOM[look]?.[key] ?? UNKNOWN).split(" ") as [string, string?];
  return { rocks: [...rocks].map((nth) => ROCKS[Number(nth)]!), free: [...free].map((nth) => WAYS[Number(nth)]!) };
}
export const saysRoom = ({ rocks, free }: Room): string => [rocks.map((most) => ROCKS.indexOf(most as (typeof ROCKS)[number])).join(""), free.map((way) => WAYS.indexOf(way)).join("")].join(" ").trim();

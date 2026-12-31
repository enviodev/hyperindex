import type { SongId } from "../engine/audio.ts";
import type { DaylightChapter } from "../world/daylight-hours.ts";
import type { StyleId } from "../world/tunnel.ts";

/** `fog` is how thick the air is, and `air` its colour at the end of the tunnel. */
export const LOOKS: Record<DaylightChapter, { style: StyleId; song: SongId; fog: number; air: string }> = {
  genesis: { style: "nursery", song: "bright", fog: 0.024, air: "#755228" },
  dao: { style: "courthouse", song: "grand", fog: 0.028, air: "#6b4b40" },
  kitties: { style: "wool", song: "silly", fog: 0.028, air: "#62592b" },
  defi: { style: "market", song: "silly", fog: 0.028, air: "#734022" },
  jpegs: { style: "theatre", song: "grand", fog: 0.026, air: "#843a4c" },
  peg: { style: "towers", song: "grief", fog: 0.036, air: "#563e71" },
  merge: { style: "winter", song: "engine", fog: 0.034, air: "#51608c" },
  halt: { style: "makeBelieve", song: "grief", fog: 0.03, air: "#355259" },
  weekend: { style: "bank", song: "uneasy", fog: 0.03, air: "#4f574a" },
  letters: { style: "cutouts", song: "uneasy", fog: 0.034, air: "#244e6d" },
  head: { style: "unfinished", song: "engine", fog: 0.036, air: "#424485" },
  locks: { style: "lightsOn", song: "uneasy", fog: 0.03, air: "#452349" },
  dyor: { style: "denim", song: "cabin", fog: 0.028, air: "#755228" },
  morning: { style: "morning", song: "together", fog: 0.012, air: "#9d8259" },
};
/** Rides on which people lost what they had, and the hall from which it gets frightening. */
export const QUIET_RIDES: readonly string[] = ["peg", "halt", "weekend"];
export const FRIGHTENING_FROM: Partial<Record<string, number>> = { letters: 4, head: 20 };

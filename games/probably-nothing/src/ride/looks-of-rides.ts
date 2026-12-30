import type { SongId } from "../engine/audio.ts";
import type { DaylightChapter } from "../world/daylight-hours.ts";
import type { StyleId } from "../world/tunnel.ts";

export const LOOKS: Record<DaylightChapter, { style: StyleId; song: SongId; fog: number }> = {
  genesis: { style: "nursery", song: "bright", fog: 0.024 },
  dao: { style: "courthouse", song: "grand", fog: 0.028 },
  kitties: { style: "wool", song: "silly", fog: 0.028 },
  defi: { style: "market", song: "silly", fog: 0.028 },
  jpegs: { style: "theatre", song: "grand", fog: 0.026 },
  peg: { style: "towers", song: "grief", fog: 0.036 },
  merge: { style: "winter", song: "engine", fog: 0.034 },
  halt: { style: "makeBelieve", song: "grief", fog: 0.03 },
  weekend: { style: "bank", song: "uneasy", fog: 0.03 },
  letters: { style: "cutouts", song: "uneasy", fog: 0.034 },
  head: { style: "unfinished", song: "engine", fog: 0.036 },
  locks: { style: "lightsOn", song: "uneasy", fog: 0.03 },
  dyor: { style: "denim", song: "cabin", fog: 0.028 },
  morning: { style: "morning", song: "together", fog: 0.012 },
};
/** Rides on which people lost what they had, and the hall from which it gets frightening. */
export const QUIET_RIDES: readonly string[] = ["peg", "halt", "weekend"];
export const FRIGHTENING_FROM: Partial<Record<string, number>> = { letters: 4, head: 20 };

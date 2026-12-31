// The train is the drummer: what the wheels do in one beat of the band. Numbers only. The band leads, and the speed only says how many knocks there are.
import type { WheelState } from "../world/wagon.ts";
import { MADE_FROM, type RoomId } from "./room.ts";
import type { ToySound } from "./toy-sounds.ts";

/** What the rails lie on. A rug under them is no rug under the wheels. */
export type Bed = "boards" | "felt" | "paper";
export function bedOf(room: RoomId): Bed {
  const floor = room in MADE_FROM ? MADE_FROM[room as keyof typeof MADE_FROM].floor : "boards";
  return floor === "felt" || floor === "paper" ? floor : "boards";
}

/** Beats from one pair of knocks to the next, from slow to fast. 0: none at all. */
export type Every = 0 | 4 | 2 | 1 | 0.5;
/** Metres a second from which on there are so many. */
const FROM: readonly (readonly [speed: number, every: Every])[] = [[4, 0.5], [2, 1], [1, 2], [0.15, 4]];
/** Metres a second that it has to be past a border, and seconds that it then stays there: or the beat would stutter. */
const HOLDS = { past: 0.15, seconds: 2 };
export const everyAt = (speed: number): Every => FROM.find(([from]) => speed > from)?.[1] ?? 0;

/** How many knocks there are now. Whoever stands makes none, whatever was a moment ago. */
export class HowOften {
  private every: Every = 0;
  private since = -Infinity;
  at(speed: number, now: number): Every {
    const wants = everyAt(speed);
    if (wants === 0 || this.every === 0) return this.goTo(wants, now);
    if (now - this.since < HOLDS.seconds) return this.every;
    // Past the border, and not only on it.
    const surely = everyAt(speed + (wants < this.every ? -HOLDS.past : HOLDS.past));
    return wants !== this.every && Math.sign(surely - this.every) === Math.sign(wants - this.every) && surely !== 0 ? this.goTo(surely, now) : this.every;
  }
  private goTo(every: Every, now: number): Every {
    if (every !== this.every) [this.every, this.since] = [every, now];
    return every;
  }
}

export interface Beat {
  at: number;
  seconds: number;
  /** Since the song began. */
  nth: number;
}
export interface Hit {
  at: number;
  sound: ToySound;
  volume: number;
  pitch: number;
  below: number;
  seconds?: number;
}
/** Beats from the front axle to the back one. At the usual speed that is what the wagon needs from one to the other. */
const BACK_AXLE = 1 / 3;
/** The front axle, the back one, and the wooden track that answers both an octave lower. */
const AXLES = [0.82, 0.74] as const;
const TRACK = { pitch: 0.5, volume: 0.25 };
const BEDS: Record<Bed, { sound: ToySound; volume: number; below: number }> = {
  boards: { sound: "box", volume: 1, below: 1400 },
  felt: { sound: "felt", volume: 0.63, below: 1400 },
  paper: { sound: "box", volume: 1, below: 700 },
};
/** Paper gives a little under each wheel. */
const RUSTLE = { volume: 0.05, seconds: 0.02, pitch: 1, below: 0 };
/** A bun is no wheel: it comes down late, and lets out some air. */
const BUN = { late: 1 / 3, squeak: { volume: 0.05, pitch: 1.5, below: 2400 } };
const inShare = (decibels: number) => 10 ** (decibels / 20);
/** In dB: every fourth pair, what one bar is off the next, and under a voice. */
const LEVELS = { fourth: 2, bars: [0, -0.7, 0.3, -0.3, 0.3, -0.7, 0, -0.5], underAVoice: -3 };

/** One pair: both axles over one joint. */
export function pairAt(at: number, beat: number, volume: number, { wheel = "fine", bed = "boards", isFast = false }: { wheel?: WheelState; bed?: Bed; isFast?: boolean } = {}): Hit[] {
  const { sound, volume: share, below } = BEDS[bed];
  const limps = wheel === "bun" && !isFast;
  return AXLES.flatMap((pitch, axle): Hit[] => {
    const second = at + axle * beat * (BACK_AXLE + (limps ? BUN.late : 0));
    return [
      { at: second, sound, volume: volume * share, pitch, below },
      { at: second, sound: "tock", volume: volume * share * TRACK.volume, pitch: TRACK.pitch, below },
      ...(bed === "paper" ? [{ at: second, sound: "tear" as const, ...RUSTLE, volume: volume * RUSTLE.volume }] : []),
      ...(wheel === "bun" && axle === 1 ? [{ at: second, sound: "squeak" as const, ...BUN.squeak, volume: volume * BUN.squeak.volume }] : []),
    ];
  });
}
/** All that the wheels do from one beat to the next. */
export function wheelsIn({ at, seconds, nth }: Beat, every: Every, { wheel = "fine", bed = "boards", hasVoice = false, first = 0 }: { wheel?: WheelState; bed?: Bed; /** Words come first: half as many, and softer. */ hasVoice?: boolean; /** The beat that they set off on. */ first?: number } = {}): Hit[] {
  // Three wheels and an axle only scrape.
  if (every === 0 || wheel === "off") return [];
  const starts = every === 0.5 ? [0, 0.5] : (nth - first) % every === 0 ? [0] : [];
  return starts.flatMap((part) => {
    const pair = Math.floor((nth - first + part) / every);
    if (hasVoice && pair % 2 === 1) return [];
    const bar = Math.floor(nth / 4);
    const decibels = (pair % 4 === 0 ? LEVELS.fourth : 0) + LEVELS.bars[bar % LEVELS.bars.length]! + (hasVoice ? LEVELS.underAVoice : 0);
    return pairAt(at + part * seconds, seconds, inShare(decibels), { wheel, bed, isFast: every === 0.5 });
  });
}

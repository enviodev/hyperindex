import { clamp } from "../../engine/math.ts";
import { ACTS, type ActId, ARMS_OPEN, BALL_IS_DOWN, BALL_IS_HELD, BUMP_AT, KICK_LANDS } from "../whole-child.ts";
import type { Knock } from "./nine-towers.ts";

// What happens when, in seconds, without a picture of it.

type Spot = readonly [x: number, z: number, turn: number];
/** Where the child does things, in the metres of the den. A turn of 0 is towards the wagon, and a quarter turn is to the right of whoever sits in it. */
const SPOTS = { arrives: [-0.05, -17.3, 0.12], tips: [-0.15, -17.35, 1.4], kicks: [-0.35, -18.5, 1.57], gives: [-0.22, -17.75, 0.9] } as const satisfies Record<string, Spot>;
interface Shot {
  at: number;
  act: ActId;
  spot: Spot;
  /** What they did before, where that isn't what comes before it in the story. */
  after?: ActId;
}
/** Seconds that somebody small needs to get to where they do the next thing. */
const STEPS_OVER = 0.45;

/** One go at knocking it all down: until the ball lies there and waits, and once it has been let go of. */
export interface Go {
  shots: readonly Shot[];
  /** They let go of everything, and it lands as towers. Before the start of every go but the first. */
  opens: number;
  /** All nine stand: this is as far as everything runs backwards. */
  standsAgain: number;
  /** The pigeon is walked into the first tower, or never. */
  tips: number;
  /** The sock goes on without the foot, or never. */
  kicks: number;
  ball: { held: number; down: number; hits: number; comes: number; touches: number };
  waits: number;
  /** The row of boxes has stood still again, and one button falls. */
  stands: number;
  again: number;
  ends: number;
  /** For each of the nine. The one that is left for the leg is hit later than the others. */
  knocks: readonly Knock[];
  pigeonRides: boolean;
}
const ROLLS_FOR = 0.95;
/** In metres a second: as hard as somebody would who has waited fifteen years. */
const HARD = { tipped: 1.1, kicked: 3.1, struck: 3.4 } as const;
/** Seconds after the first of the six when the ball gets to the others. */
const STRIKE = [0, 0.13, 0.15, 0.25, 0.27, 0.29] as const;
const STRUCK_WAYS = [[0.1, -1], [-0.5, -0.8], [0.6, -0.7], [-0.75, -0.6], [0.05, -1], [0.7, -0.55]] as const;
const before = (number: number): Pick<Go, "shots" | "opens" | "standsAgain" | "tips" | "kicks" | "waits"> & { gives: number } => {
  if (number > 1) return { shots: [{ at: 0, act: "putsDown", spot: SPOTS.gives }], opens: -10, standsAgain: 0, tips: Infinity, kicks: Infinity, waits: ACTS.putsDown.lasts, gives: 0 };
  const [arrives, bends, opens] = [0.5, 3.3, 5];
  const tips = opens + 1.9;
  const kicks = tips + ACTS.tips.lasts;
  const gives = kicks + ACTS.kicks.lasts;
  return {
    shots: [{ at: arrives, act: "arrives", spot: SPOTS.arrives }, { at: bends, act: "bends", spot: SPOTS.arrives }, { at: opens, act: "opens", spot: SPOTS.arrives }, { at: tips, act: "tips", spot: SPOTS.tips }, { at: kicks, act: "kicks", spot: SPOTS.kicks }, { at: gives, act: "putsDown", spot: SPOTS.gives }],
    opens: opens + ARMS_OPEN, standsAgain: tips - 0.05, tips: tips + 2.35, kicks: kicks + KICK_LANDS, waits: gives + ACTS.putsDown.lasts, gives,
  };
};
/** The first is told in full. From the second on there is only the ball, and something else each time. */
export function goOf(number: number): Go {
  const { gives, shots, ...first } = before(number);
  const { waits } = first;
  /** Every other time there is one left for the leg. */
  const leavesOne = number > 1 && number % 2 === 1;
  const hits = waits + ROLLS_FOR;
  const kicksLast = hits + 2.4;
  const late = leavesOne ? 1.5 : 0;
  const [comes, touches] = [hits + 1.9 + late, hits + 3.5 + late];
  const stands = touches + 1.7;
  const sits = stands + 0.35;
  const laughs = sits + ACTS.sits.lasts;
  const again = laughs + (number > 1 ? ACTS.lies.lasts : 1.5);
  const lastKick = kicksLast + KICK_LANDS;
  const kicked = (tower: number): Knock => (first.kicks < Infinity ? { at: first.kicks + tower * 0.08, way: tower ? [0.75, -0.65] : [1, -0.15], hard: HARD.kicked } : tower || !leavesOne ? { at: hits + 0.2 + tower * 0.12, way: [-0.55, -0.8], hard: HARD.struck } : { at: lastKick, way: [1, -0.25], hard: HARD.kicked });
  return {
    ...first,
    shots: [
      ...shots,
      { at: waits, act: "holdsBreath", spot: SPOTS.gives },
      ...(leavesOne ? [{ at: kicksLast, act: "kicks", spot: SPOTS.kicks, after: "holdsBreath" }, { at: kicksLast + ACTS.kicks.lasts, act: "holdsBreath", spot: SPOTS.gives, after: "kicks" }] as const : []),
      { at: sits, act: "sits", spot: SPOTS.gives },
      { at: laughs, act: number > 1 ? "lies" : "laughs", spot: SPOTS.gives },
      ...(number > 1 ? [] : [{ at: again, act: "shouts", spot: SPOTS.gives } as const]),
    ],
    ball: { held: gives + BALL_IS_HELD, down: gives + BALL_IS_DOWN, hits, comes, touches },
    stands, again, ends: again + ACTS.shouts.lasts,
    knocks: [
      first.tips < Infinity ? { at: first.tips, way: [0.8, -0.5], hard: HARD.tipped } : { at: hits - 0.1, way: [-0.7, -0.6], hard: HARD.struck },
      kicked(0), kicked(1),
      ...STRIKE.map((late, i): Knock => ({ at: hits + late, way: STRUCK_WAYS[i]!, hard: HARD.struck })),
    ],
    pigeonRides: number > 1,
  };
}
/** Seconds after they begin to sit that they are down. */
export const BUMPS_AFTER = BUMP_AT;

/** What the child does at a moment, where, and which way round. */
export function shotAt({ shots }: Go, now: number): { act: ActId; seconds: number; after: ActId | undefined; x: number; z: number; turn: number } {
  const i = Math.max(0, shots.findLastIndex(({ at }) => at <= now));
  const { at, act, spot, after } = shots[i]!;
  const [fromX, fromZ, fromTurn] = shots[Math.max(0, i - 1)]!.spot;
  const seconds = Math.max(0, now - at);
  const share = clamp(seconds / STEPS_OVER, 0, 1) ** 2 * (3 - 2 * clamp(seconds / STEPS_OVER, 0, 1));
  const between = (from: number, to: number) => from + (to - from) * share;
  return { act, seconds, after, x: between(fromX, spot[0]), z: between(fromZ, spot[1]), turn: between(fromTurn, spot[2]) };
}
/** Enough for somebody who would rather have nothing move: the child, the towers, the towers down, and the row that is still up. */
export const stillsOf = (go: Go, number: number): { first: readonly number[]; then: readonly number[] } => ({
  first: number > 1 ? [go.waits] : [go.shots[1]!.at + ACTS.bends.lasts, go.standsAgain, go.waits],
  then: [go.ball.comes - 0.2, go.ends - 0.4],
});

import { approach } from "../engine/math.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { line } from "../world/line.ts";

/** Metres a second. */
export const CRUISE = 6.4;
const FAST = 13;
/** Metres a second while the driver reaches for something beside the line, or hears about something that is still ahead. */
const LINGERING = 1.5;
/** Before a stop the cart brakes over this many metres, and arrives at this share of its speed. */
const BRAKING = { metres: 9, floor: 0.12 };
/** The fast gear is out of the way this long before a stop. */
const FAST_GEAR_ENDS = 2 * HALL_LENGTH;
/** What the fast gear may turn in a second. More makes people ill. */
const MOST_TURN = (21 * Math.PI) / 180;
/** Metres it looks ahead for a bend: enough to have slowed down by the time it is there. */
const LOOKS_AHEAD = 20;

export interface Driving {
  z: number;
  speed: number;
  fast: boolean;
}
export interface Orders {
  /** Where to stand, in line space. Never past it. */
  stopAt: number;
  /** The brake is on. */
  braked: boolean;
  isLingering: boolean;
  /** Everything that holds the cart back, each a share of its speed. */
  brakes: Iterable<number>;
}

/** Moves the cart on by one step. */
export function drive({ z, speed, fast }: Driving, { stopAt, braked, isLingering, brakes }: Orders, dt: number): Driving {
  const left = z - stopAt;
  if (left <= 0.02) return { z: Math.min(z, stopAt), speed: 0, fast: false };
  const inFastGear = fast && !braked && left > FAST_GEAR_ENDS;
  let wanted = inFastGear ? Math.min(FAST, MOST_TURN / line.sharpest(z, LOOKS_AHEAD)) : CRUISE;
  let share = braked ? 0 : 1;
  for (const brake of brakes) share *= brake;
  const nearly = left < BRAKING.metres;
  if (nearly) share *= BRAKING.floor + (left / BRAKING.metres) * (1 - BRAKING.floor);
  wanted *= share;
  if (isLingering) wanted = Math.min(wanted, LINGERING);
  const isSlowing = braked || share < 0.5 || nearly || isLingering || (inFastGear && wanted < speed);
  const next = approach(speed, wanted, isSlowing ? 3.2 : 1.1, dt);
  return { z: Math.max(stopAt, z - next * dt), speed: next, fast: inFastGear };
}

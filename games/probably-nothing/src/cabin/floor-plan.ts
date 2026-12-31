/** The inside of the room, in metres. src/world/bounce-plan.ts has the same numbers: change both, then run `pnpm bake:light`. */
export const HALF = 2.7;
export const BACK = -1.5;
export const FRONT = 2.3;
export const CEILING = 2.62;
export const DESK = 0.79;
/** The hole in the back wall that the sun comes in through, and most of the light with it. */
export const WINDOW = { width: 0.92, height: 0.82, x: -1.83, y: 1.62 };
/** A slat of the bed has gone, and there is a tear in the mattress above it. */
export const TEAR = { x: -0.95, z: BACK + (1.5 * (FRONT - BACK)) / 11, along: 0.8, deep: 0.44 };
/** The fridge, on its feet, and how high it is without them. */
export const FRIDGE_STANDS = { x: 1.76, y: 0.045, z: BACK + 0.29, turn: -0.35, high: 0.76 };
/** GM-9's pig lies on the fridge, before the shelf that the telephone is on: whoever looks at that has both in the picture. */
export const PIG_STANDS = { x: 1.805, y: FRIDGE_STANDS.y + FRIDGE_STANDS.high, z: BACK + 0.415, turn: FRIDGE_STANDS.turn };

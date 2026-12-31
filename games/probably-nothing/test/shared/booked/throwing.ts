import { RIDES } from "../../../src/together/rides.ts";
import type { Booked } from "../booked.ts";

/** Not a second: whoever throws something does it while the story goes on. */
export default {
  // Five toys on nearly every ride, where most had none.
  costs: RIDES.map((ride) => ({ ride, triangles: 8600, draws: 5, programs: 2, bodies: 3, geometryKb: 512, movingThings: 1, filesKb: 17 })),
} satisfies Booked;

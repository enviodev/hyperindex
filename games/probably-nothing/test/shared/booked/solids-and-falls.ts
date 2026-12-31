import { QUIET_RIDES } from "../../../src/ride/looks-of-rides.ts";
import { RIDES } from "../../../src/together/rides.ts";
import type { Booked } from "../booked.ts";

/** What one sees under a duck who lies on her side is drawn while she does. The eyes of all of them cost less than before, and nothing takes longer. */
export default {
  costs: RIDES.filter((ride) => !QUIET_RIDES.includes(ride)).map((ride) => ({ ride, draws: 1 })),
} satisfies Booked;

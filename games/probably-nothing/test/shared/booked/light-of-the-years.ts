import { RIDES } from "../../../src/together/rides.ts";
import { BEATS } from "../../../src/world/daylight-hours.ts";
import type { Booked } from "../booked.ts";

/** Nobody waits for any of it, and nothing more is drawn. */
export default {
  looks: [
    ...RIDES.map((ride) => ({ ride, what: "the end of the tunnel", why: "It fades into the air of its year and no longer into dark plum. Whatever is less than a hall away is as before." })),
    ...RIDES.flatMap((ride) => BEATS[ride].slice(1).map(({ hall }) => ({ ride, hall, what: "the sun", why: "It goes on from here with the story: a cloud comes or goes, or it is later." }))),
  ],
} satisfies Booked;

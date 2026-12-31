import { RIDES } from "../../../src/together/rides.ts";
import type { Booked } from "../booked.ts";

export default {
  looks: RIDES.map((ride) => ({ ride, what: "the tags on the shelves", why: "A tag shows its title alone, and large. It swings out, turns over for its punchline, and keeps that side up. Then the thing does its own trick." })),
} satisfies Booked;

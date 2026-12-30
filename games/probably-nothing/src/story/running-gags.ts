import type { RideId } from "../together/rides.ts";

/**
 * What comes back from ride to ride, and in which hall of each: the places are `NEW_THINGS` in src/ride/hall-book.ts. There are four, and no
 * more. Whoever wants another takes one of these out.
 *
 * Ines's envelopes come back too, and are no gag but her story: `ENVELOPES` in script.ts. They end on the telephone, before the last ride.
 */
export interface RunningGag {
  /** How the book of halls calls it, wherever it stands. */
  called: RegExp;
  /** Rides without it between two that have it, at the most. Any longer, and nobody knows it again. */
  mostWithout: number;
  halls: Partial<Record<RideId, number>>;
}
/** The last one of each is where it ends. Nobody is laughed at in the ride in which people lost their savings. */
export const RUNNING_GAGS = {
  grandad: { called: /Grandad/, mostWithout: 2, halls: { genesis: 6, dao: 5, defi: 1, jpegs: 2, halt: 2, letters: 2, head: 0, morning: 6 } },
  snail: { called: /snail/, mostWithout: 3, halls: { genesis: 7, kitties: 6, merge: 2, weekend: 2, locks: 3, morning: 5 } },
  plant: { called: /plant/, mostWithout: 3, halls: { genesis: 0, kitties: 1, merge: 1, head: 6, morning: 6 } },
} as const satisfies Record<string, RunningGag>;

/**
 * The fourth: the telephone wire. It hangs along the wall of every hall and does nothing, so it takes nobody's place and has no hall of its own.
 * It is in the sad rides too, for it is no joke there. Whoever follows it knows in the end who was listening.
 */
export const WIRE = { from: "genesis", to: "morning" } as const satisfies Record<"from" | "to", RideId>;

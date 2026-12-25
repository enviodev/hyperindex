import { jobsFor } from "../play/jobs/index.ts";
import type { SaveData } from "../save.ts";
import { ENVELOPES } from "../story/script.ts";
import { type RideId, RIDES } from "../together/lamp-list.ts";
import type { Deeds } from "./score.ts";

/** Rides with something to do, and those of them in which doing it is what gets the envelope through. */
let work: { rides: readonly RideId[]; envelopes: ReadonlySet<string> } | undefined;
function workOnTheLine(): NonNullable<typeof work> {
  return (work ??= {
    rides: RIDES.filter((ride) => jobsFor(ride).length > 0),
    envelopes: new Set(
      Object.entries(ENVELOPES).flatMap(([ride, { hall }]) => (jobsFor(ride).some((make) => ((claims) => hall >= claims[0] && hall <= claims[1])(make().claims)) ? [ride] : [])),
    ),
  });
}

/** Everything in a save that counts towards the score. */
export function deedsOf({ byHand, cards, stamps, oddOnes, hasAsked }: Pick<SaveData, "byHand" | "cards" | "stamps" | "oddOnes" | "hasAsked">, { rides, envelopes } = workOnTheLine()): Deeds {
  // A job is named after its ride first: `dao-lever`.
  const helped = new Set(byHand.map((job) => job.split("-")[0]!));
  const all = Object.keys(ENVELOPES);
  return {
    jobs: rides.filter((ride) => helped.has(ride)).length,
    ofJobs: rides.length,
    cards,
    stamps: all.filter((ride) => stamps.includes(ride) || (envelopes.has(ride) && helped.has(ride))).length,
    ofStamps: all.length,
    oddOnes: RIDES.filter((ride) => oddOnes.includes(ride)).length,
    ofOddOnes: RIDES.length,
    hasAsked,
  };
}

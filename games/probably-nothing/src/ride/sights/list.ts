import type { Outfit } from "./outfits.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";

/** The scenes of one ride, in the order of their halls. At least one empty hall between two of them. */
export interface SightList {
  /** What its dolls have on, besides a coat. */
  wears?: readonly Outfit[];
  sights: readonly (Spot & { load: (host: SightHost, spot: Spot) => Promise<Sight> })[];
}

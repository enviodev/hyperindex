import type { Sight, SightHost, Spot } from "./sight.ts";

/** The scenes of one ride, in the order of their halls. At least one empty hall between two of them. */
export interface SightList {
  sights: readonly (Spot & { load: (host: SightHost, spot: Spot) => Promise<Sight> })[];
}

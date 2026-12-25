import type { BodyId } from "../../life/bodies.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";

/** The scenes of one ride, in the order of their halls. At least one empty hall between two of them. */
export interface SightList {
  /** What its people have on or in their hands, besides themselves. */
  wears?: readonly BodyId[];
  /** `halls` is how many it needs, if more than one. */
  sights: readonly (Spot & { load: (host: SightHost, spot: Spot) => Promise<Sight>; halls?: number })[];
}

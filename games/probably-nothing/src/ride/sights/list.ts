import type { BuiltIn } from "../../world/hall-plan.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";

/** A place for a scene whose front is part of the wall. */
export interface SpotInTheWall extends Spot {
  builtIn?: BuiltIn;
}
/** The scenes of one ride, in the order of their halls. At least one empty hall between two of them. */
export interface SightList {
  sights: readonly (SpotInTheWall & { load: (host: SightHost, spot: SpotInTheWall) => Promise<Sight> })[];
}

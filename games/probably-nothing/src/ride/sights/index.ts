import { flapsOf } from "../../story/flap-words.ts";
import type { RideId } from "../../together/rides.ts";
import type { Ride } from "../ride.ts";
import { People } from "../rooms/people.ts";
import { dao } from "./in-dao.ts";
import { defi } from "./in-defi.ts";
import { genesis } from "./in-genesis.ts";
import { halt } from "./in-halt.ts";
import { head } from "./in-head.ts";
import { jpegs } from "./in-jpegs.ts";
import { kitties } from "./in-kitties.ts";
import { letters } from "./in-letters.ts";
import { locks } from "./in-locks.ts";
import { merge } from "./in-merge.ts";
import { morning } from "./in-morning.ts";
import { peg } from "./in-peg.ts";
import { weekend } from "./in-weekend.ts";
import type { SightList } from "./list.ts";
import { shapesOf } from "./outfits.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";

const SIGHTS: Partial<Record<string, SightList>> = { genesis, dao, kitties, defi, jpegs, peg, merge, halt, weekend, letters, head, locks, morning };

/** Where the scenes of a ride are, in the order of their halls. */
export const sightSpots = (look: string): readonly Spot[] => SIGHTS[look]?.sights ?? [];
export const sightHalls = (look: string): number[] => (SIGHTS[look]?.sights ?? []).flatMap(({ hall, halls = 1 }) => Array.from({ length: halls }, (_, i) => hall + i));
/** On which sides of each hall something is that nothing may stand in front of: a scene, or a board with a flap. */
export function sightSides(look: string): Map<number, (-1 | 1)[]> {
  const sides = new Map<number, (-1 | 1)[]>();
  for (const { hall, halls = 1, side } of [...sightSpots(look), ...flapsOf(look)] as readonly Pick<Spot, "hall" | "halls" | "side">[]) for (let i = 0; i < halls; i++) sides.set(hall + i, [...(sides.get(hall + i) ?? []), side]);
  return sides;
}
/** Years in which people lost what they had, or are about to: nobody is dressed up. */
const SERIOUS: ReadonlySet<string> = new Set<RideId>(["peg", "halt", "weekend", "letters", "locks"]);
/** Everybody in the scenes of a ride, drawn together. Whoever loads them begins and ends each picture of them. */
export const loadPeople = (look: string, quality: Ride["services"]["gfx"]["quality"]): Promise<People> => People.load(shapesOf(SIGHTS[look]?.wears ?? []), { isPlain: quality === "low", isPlainlyDressed: SERIOUS.has(look), moveTheirArms: true });
export const loadSights = (look: string, host: SightHost): Promise<Sight[]> => Promise.all((SIGHTS[look]?.sights ?? []).map(({ load, ...spot }) => load(host, spot)));

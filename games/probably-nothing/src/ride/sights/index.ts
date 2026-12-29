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
import { STREET } from "../street.ts";
import type { Tale } from "../tale.ts";
import type { SightList } from "./list.ts";
import type { Sight, SightHost, Spot } from "./sight.ts";

const SIGHTS: Partial<Record<string, SightList>> = { genesis, dao, kitties, defi, jpegs, peg, merge, halt, weekend, letters, head, locks, morning };

const withEnd = (look: string, tale?: Tale): SightList["sights"] => [...sightsOn(look, tale), ...(tale?.end ? [tale.end.scene] : [])];
/** Where the scenes of a ride are, in the order of their halls, without the one at the end of a tale, where the wagon stops anyway. */
export const sightSpots = (look: string, tale?: Tale): readonly Spot[] => sightsOn(look, tale);
function sightsOn(look: string, tale?: Tale): SightList["sights"] {
  const own = SIGHTS[look]?.sights ?? [];
  return tale ? [...own.filter(({ hall }) => !tale.without.includes(hall)), ...tale.sights] : own;
}
export const sightHalls = (look: string, tale?: Tale): number[] => withEnd(look, tale).flatMap(({ hall, halls = 1 }) => Array.from({ length: halls }, (_, i) => hall + i));
/** On which sides of each hall something is that nothing may stand in front of, or behind: a scene, and the shops of the street. */
export function sightSides(look: string, tale?: Tale): Map<number, (-1 | 1)[]> {
  const sides = new Map<number, (-1 | 1)[]>();
  for (const { hall, halls = 1, side } of withEnd(look, tale)) for (let i = 0; i < halls; i++) sides.set(hall + i, [...(sides.get(hall + i) ?? []), side]);
  if (look === "head") for (let hall = STREET[0]; hall <= STREET[1]; hall++) sides.set(hall, [...(sides.get(hall) ?? []), 1]);
  return sides;
}
/** Years in which people lost what they had, or are about to: every duck is a plain yellow one. */
const SERIOUS: ReadonlySet<string> = new Set<RideId>(["peg", "halt", "weekend", "letters", "locks"]);
/** Everybody in the scenes of a ride, drawn together. Whoever loads them begins and ends each picture of them. */
export const loadPeople = (look: string, quality: Ride["services"]["gfx"]["quality"]): Promise<People> => People.load({ isPlain: quality === "low", areAllYellow: SERIOUS.has(look), moveTheirArms: true });
export const loadSights = (look: string, host: SightHost, tale?: Tale): Promise<Sight[]> => Promise.all(withEnd(look, tale).map(({ load, ...spot }) => load(host, spot)));

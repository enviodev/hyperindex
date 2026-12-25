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
import type { Sight, SightHost } from "./sight.ts";

const SIGHTS: Partial<Record<string, SightList>> = { genesis, dao, kitties, defi, jpegs, peg, merge, halt, weekend, letters, head, locks, morning };

export const sightHalls = (look: string): number[] => (SIGHTS[look]?.sights ?? []).flatMap(({ hall, halls = 1 }) => Array.from({ length: halls }, (_, i) => hall + i));
/** Everybody in the scenes of a ride, drawn together. Whoever loads them begins and ends each picture of them. */
export const loadPeople = (look: string, quality: Ride["services"]["gfx"]["quality"]): Promise<People> => People.load(SIGHTS[look]?.wears ?? [], { isPlain: quality === "low", moveTheirArms: true });
export const loadSights = (look: string, host: SightHost): Promise<Sight[]> => Promise.all((SIGHTS[look]?.sights ?? []).map(({ load, ...spot }) => load(host, spot)));

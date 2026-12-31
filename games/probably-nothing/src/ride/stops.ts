import { type Fork, FORKS } from "../collapse/forks.ts";
import { jobsFor } from "../play/jobs/index.ts";
import { TEMPTING_INTO } from "../play/temptations/where.ts";
import { MORNING, type RideLines, STORY } from "../story/script.ts";
import { STOPS_BEFORE as BEFORE_MIRROR } from "../toys/mask-stop.ts";
import { MASK_STOP } from "../toys/where.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { MIRROR_INTO } from "./dressing-up.ts";
import { roomHalls } from "./rooms/index.ts";
import { PEOPLE_AT } from "./rooms/market.ts";
import { sightSpots } from "./sights/index.ts";
import { shopsAt, STREET } from "./street.ts";
import type { Tale } from "./tale.ts";

/**
 * `scene` is one of src/ride/sights, `job` what there is to do, `tempting` what is better left alone, `street` a pair
 * of its shops, and `place` whatever else a line of the story is about.
 */
export type StopKind = "scene" | "job" | "tempting" | "mirror" | "street" | "place";
export interface Stop {
  /** `scene 3`: its kind and its hall. The shops are `street 6`, `street 7` and so on. */
  id: string;
  kind: StopKind;
  /** The hall of what it is about. The wagon may still stand in the one before. */
  hall: number;
  /** Where the wagon stands, in line space: less is further on. */
  z: number;
  /** Metres before that from which GM-9 may tell of it, so that the wagon need not dawdle there until all is said, and past it. */
  toldFrom: number;
}

/** Metres from the wagon to what it stands for: near enough to be large, and far enough to be clear of the desk. */
const BEFORE: Record<Exclude<StopKind, "job" | "mirror">, number> = { scene: 4.4, tempting: 3.2, street: 2.8, place: 4 };
const TOLD_FROM = 13;
/** Halls in which nobody makes out from as far away as that what he means, and the metres from the thing itself at which they can. test/model/told.late.ts measures it. */
const TOLD_WITHIN: Record<string, Record<number, number>> = { dao: { 1: 15.3 }, kitties: { 1: 15 }, defi: { 2: 14.8, 6: 8, 8: 16 }, head: { 10: 13.5 }, locks: { 8: 15.5 }, morning: { 1: 14.8, 6: 16.5 } };
const toldFrom = (look: string, hall: number, metresBefore: number): number => Math.min(TOLD_FROM, (TOLD_WITHIN[look]?.[hall] ?? Infinity) - metresBefore);
/** A place that is nearer than this to another stop is seen from there. */
const SEEN_FROM_NEXT = 9;

const at = (kind: StopKind, hall: number, z: number): Stop => ({ id: `${kind} ${hall}`, kind, hall, z, toldFrom: TOLD_FROM });
const before = (kind: keyof typeof BEFORE, hall: number, into: number, metres = BEFORE[kind]): Stop => at(kind, hall, -hall * HALL_LENGTH - into + metres);

function linesOn(look: string): readonly RideLines[] {
  return look === "morning" ? MORNING.ride : (STORY[look as keyof typeof STORY]?.ride ?? []);
}

/**
 * Where the wagon stands on a ride, from its start to its end. It is worked out from what there is beside the line and
 * from the lines of the story: a line about a place in a hall makes a stop there. `look` is a chapter's, or "morning".
 * The end of the line is one more, and each ending says where that is.
 * A tale has its own lines and jobs, and nothing that tempts anybody.
 */
export function stopsOf(look: string, tale?: Tale): Stop[] {
  const stops: Stop[] = sightSpots(look, tale).map(({ hall, halls = 1, into = 6.4, seenFrom = BEFORE.scene }) => ({ ...before("scene", hall + Math.floor(halls / 2), into, seenFrom), toldFrom: toldFrom(look, hall, seenFrom) }));
  for (const hall of roomHalls(look)) stops.push({ ...before("place", hall, PEOPLE_AT), toldFrom: toldFrom(look, hall, BEFORE.place) });
  for (const { stopAt, claims } of tale?.jobs ?? jobsFor(look).map((make) => make())) if (stopAt !== null) stops.push(at("job", claims[1], stopAt));
  if (!tale) for (const [card, into] of Object.entries(TEMPTING_INTO)) {
    const fork: Fork | null = FORKS[card as keyof typeof TEMPTING_INTO];
    if (fork && "ride" in fork && fork.ride === look) stops.push(before("tempting", fork.hall, into));
  }
  if (look === MASK_STOP.ride) stops.push(at("mirror", MASK_STOP.hall, -(MASK_STOP.hall + MIRROR_INTO) * HALL_LENGTH + BEFORE_MIRROR));
  if (look === "head") for (const [i, z] of shopsAt().entries()) if (i % 2 === 0) stops.push({ id: `street ${STREET[0] + i / 2}`, kind: "street", hall: Math.floor(-z / HALL_LENGTH), z: z + BEFORE.street, toldFrom: TOLD_FROM });
  for (const { hall, about } of tale?.lines ?? linesOn(look)) {
    if (!Array.isArray(about)) continue;
    const place = { ...before("place", hall, about[2]), toldFrom: toldFrom(look, hall, BEFORE.place) };
    if (stops.every(({ z }) => Math.abs(z - place.z) >= SEEN_FROM_NEXT)) stops.push(place);
  }
  return byTheWay(stops);
}
/** The same for a short line of another day: wherever something is said. */
export const stopsOnTrip = (lines: readonly RideLines[]): Stop[] => byTheWay(lines.filter(({ hall }) => hall > 0).map(({ hall }) => before("place", hall, BEFORE.place + 1)));
/** Two scenes face to face are one stop. */
const byTheWay = (stops: Stop[]): Stop[] => stops.sort((one, other) => other.z - one.z).filter(({ id }, i, all) => all.findIndex((stop) => stop.id === id) === i);
/** Where the wagon stands for whatever is at `z`: the stop that is nearest to the place it is seen best from. */
export const stopFor = (stops: readonly Stop[], z: number): Stop | undefined => [...stops].sort((one, other) => Math.abs(one.z - z - BEFORE.scene) - Math.abs(other.z - z - BEFORE.scene))[0];

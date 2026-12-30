// Where the wagon stands on each ride: one list for the driving, the story and the checks.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { jobsFor } from "../src/play/jobs/index.ts";
import { sightSpots } from "../src/ride/sights/index.ts";
import { isRiddenPast, type StopKind, stopsOf } from "../src/ride/stops.ts";
import { RIDES } from "../src/together/rides.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** Metres. Nearer than this, and whoever presses GO has hardly moved. Two scenes across from each other may be a little nearer. */
const APART = 6;

test("every ride has four to twelve stops, far enough from each other, and each job and each scene has its own, but for the one that is ridden past", () => {
  const wrong = [...RIDES, "morning"].flatMap((look) => {
    const stops = stopsOf(look);
    const has = (kind: StopKind, hall: number) => stops.some((stop) => stop.kind === kind && Math.abs(stop.hall - hall) <= 1);
    return [
      ...(stops.length < 4 || stops.length > 12 ? [`${look}: ${stops.length} stops`] : []),
      ...stops.flatMap(({ id, z }, i) => (i > 0 && stops[i - 1]!.z - z < APART ? [`${look}: ${id} is ${(stops[i - 1]!.z - z).toFixed(1)} m from ${stops[i - 1]!.id}`] : [])),
      ...sightSpots(look).flatMap(({ hall, halls = 1 }) => (has("scene", hall + Math.floor(halls / 2)) === isRiddenPast(look, hall) ? [`${look}: ${isRiddenPast(look, hall) ? "somebody" : "nobody"} stands at the scene of hall ${hall}`] : [])),
      ...jobsFor(look).map((make) => make()).flatMap(({ id, claims, stopAt }) => (stopAt === null || has("job", claims[1]) ? [] : [`${look}: nobody stands at ${id}`])),
    ];
  });
  expect(wrong).toEqual([]);
});

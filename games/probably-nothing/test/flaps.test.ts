import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORKS } from "../src/collapse/forks.ts";
import type { Grip } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { loadFlaps } from "../src/ride/flap-board.ts";
import { lyingHall } from "../src/ride/lying-toys.ts";
import { LOOKS } from "../src/ride/ride.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { sightHalls } from "../src/ride/sights/index.ts";
import { stopsOf } from "../src/ride/stops.ts";
import { STREET } from "../src/ride/street.ts";
import { FLAPS } from "../src/story/flap-words.ts";
import { ENVELOPES, STORY } from "../src/story/script.ts";
import { RIDES } from "../src/together/rides.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

test("a flap opens once, over the top, and GM-9 says what is behind it", async () => {
  const [grips, heard]: [Grip[], unknown[]] = [[], []];
  const host = {
    scene: new THREE.Scene(), z: -11 * HALL_LENGTH - 2, fast: false, isNarrow: false, glanceAt: null, brakes: new Map<string, number>(), tunnel: { falls: null },
    hands: { add: (grip: Grip) => grips.push(grip), remove: (grip: Grip) => grips.splice(grips.indexOf(grip), 1) },
    services: { input: { held: new Set() }, audio: { creak: () => heard.push("creak"), tock: () => heard.push("tock") }, talk: { busy: false }, gfx: { quality: "high", reducedMotion: false } },
    answer: (line: unknown) => heard.push(line),
  };
  const [flap] = (await loadFlaps("genesis", host as unknown as Parameters<typeof loadFlaps>[1])) as [Awaited<ReturnType<typeof loadFlaps>>[number]];
  const [grip] = grips as [Extract<Grip, { verb: "press" }>];
  flap.update(0.1);
  const seen = [{ canBeLifted: grip.enabled, turned: grip.object.rotation.x }];
  grip.onPress();
  const stands = [host.brakes.size];
  for (let i = 0; i < 80; i++) flap.update(0.1);
  stands.push(host.brakes.size);
  seen.push({ canBeLifted: grip.enabled, turned: Math.round(grip.object.rotation.x * 10) / 10 });
  flap.dispose();
  expect({ seen, heard, stands, left: grips.length }).toEqual({
    seen: [{ canBeLifted: true, turned: 0 }, { canBeLifted: false, turned: -2.7 }], heard: ["creak", FLAPS.boss.line, "tock"], stands: [1, 0], left: 1,
  });
});

test("each board has a hall that nobody else wants", () => {
  const wanted = Object.entries(FLAPS).flatMap(([id, { ride, hall }]) => [
    ...jobsFor(ride).flatMap((make) => (hall >= make().claims[0] && hall <= make().claims[1] ? ["job"] : [])),
    ...Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === ride && fork.hall === hall ? ["fork"] : [])),
    ...STORY[ride].ride.flatMap((said) => (said.hall === hall ? ["line"] : [])),
    ...(ENVELOPES[ride]?.hall === hall ? ["envelope"] : []),
    ...[littleHall(ride), lyingHall(ride), mirrorHall(ride), ...roomHalls(ride), ...sightHalls(ride)].flatMap((other) => (other === hall ? ["sight, room or toy"] : [])),
    ...(ride === "head" && hall >= STREET[0] && hall <= STREET[1] ? ["the street"] : []),
    ...STYLES[LOOKS[ride].style].keptBays(hall).map(() => "sign"),
  ].map((what) => `${id}: ${what}`));
  expect(wanted).toEqual([]);
});

test("nobody rolls for more than fourteen halls without anything to stop for, except to an end", () => {
  const empty = RIDES.flatMap((look) => {
    const at = [0, ...stopsOf(look).map(({ z }) => -z / HALL_LENGTH)];
    return at.slice(1).flatMap((hall, i) => (hall - at[i]! > 14 ? [`${look}: ${Math.round(at[i]!)} to ${Math.round(hall)}`] : []));
  });
  expect(empty).toEqual([]);
});

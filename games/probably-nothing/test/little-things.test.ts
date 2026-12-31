// Something beside the line that is funny when it is touched. It is never in the way of anything, and the quiet rides have none.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORKS } from "../src/collapse/forks.ts";
import type { Grip } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { type LittleHost, littleHall, littlePlace, loadLittleThing } from "../src/play/little-things.ts";
import { STREET } from "../src/ride/street.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { TOYS } from "../src/toys/toys.ts";
import { STORY } from "../src/story/script.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

const RIDES = { genesis: STYLES.nursery, kitties: STYLES.wool, merge: STYLES.winter, head: STYLES.unfinished } as const;
type Look = keyof typeof RIDES;
const LOOKS = Object.keys(RIDES) as Look[];
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function beside(look: Look) {
  const grips: Grip[] = [];
  const heard: string[] = [];
  const audio = new Proxy({}, { get: (_, name) => () => heard.push(String(name)) });
  const ride = { scene: new THREE.Scene(), brakes: new Map<string, number>(), fast: false, z: -littleHall(look)! * HALL_LENGTH, hands: { add: (grip: Grip) => grips.push(grip), remove: (grip: Grip) => grips.splice(grips.indexOf(grip), 1) }, services: { audio, gfx: { reducedMotion: false } } };
  const thing = (await loadLittleThing(look, ride as unknown as LittleHost))!;
  const wait = (seconds: number) => {
    for (let time = 0; time < seconds; time += 1 / 30) thing.update(1 / 30);
  };
  /** Where everything is and which of it can be seen. */
  const pose = () => {
    const parts: string[] = [];
    ride.scene.traverse(({ position, rotation, scale, visible }) => parts.push([...position.toArray(), rotation.x, rotation.y, rotation.z, ...scale.toArray()].map((value) => value.toFixed(1)).join() + visible));
    return parts.join(" ");
  };
  return { ride, grips, heard, thing, wait, pose };
}

test.each(LOOKS)("the little thing of %s waits to be touched, answers with a sound and a move, and leaves nothing behind", async (look) => {
  const { ride, grips, heard, thing, wait, pose } = await beside(look);
  wait(1);
  const [before, silence] = [pose(), heard.length];
  const [grip] = grips;
  if (grip?.verb === "press" && grip.enabled) grip.onPress();
  wait(0.7);
  const isBroken = pose().includes("NaN");
  const hasMoved = pose() !== before;
  thing.dispose();
  expect({ silence, isBroken, hasMoved, isHeard: heard.length > 0, left: [grips.length, ride.brakes.size, ride.scene.children.length] }).toEqual({ silence: 0, isBroken: false, hasMoved: true, isHeard: true, left: [0, 0, 0] });
});

test("each has a hall that nobody else wants", () => {
  const wanted = (look: Look, hall: number) => [
    ...jobsFor(look).flatMap((make) => (hall >= make().claims[0] && hall <= make().claims[1] ? ["job"] : [])),
    ...Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === look && fork.hall === hall ? ["fork"] : [])),
    ...TOYS.flatMap(({ at }) => ("ride" in at && at.ride === look && at.hall === hall ? ["toy"] : [])),
    ...STORY[look].ride.flatMap((said) => (said.hall === hall && said.about ? ["line"] : [])),
    ...(roomHalls(look).includes(hall) ? ["room"] : []),
    ...(look === "head" && hall >= STREET[0] && hall <= STREET[1] ? ["the street"] : []),
    ...RIDES[look].keptBays(hall).filter(({ side }) => side === littlePlace(look)!.side).map(() => "sign"),
  ];
  expect({ wanted: LOOKS.flatMap((look) => wanted(look, littleHall(look)!)), quiet: ["peg", "halt", "weekend"].map(littleHall) }).toEqual({ wanted: [], quiet: [null, null, null] });
});

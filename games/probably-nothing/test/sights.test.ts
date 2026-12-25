// The scenes beside the line. The wagon goes slower for them and doesn't stop, and they are in nobody's way.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { FORKS } from "../src/collapse/forks.ts";
import { chainIn, LIFE } from "../src/life/postings.ts";
import type { Grip } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { OTHER_LINE } from "../src/ride/other-train.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { loadPeople, loadSights, sightHalls } from "../src/ride/sights/index.ts";
import type { SightHost } from "../src/ride/sights/sight.ts";
import { type RideId, RIDES } from "../src/together/lamp-list.ts";
import { TOYS } from "../src/toys/toys.ts";
import { STYLES } from "../src/world/looks.ts";
import { paperOnly } from "./paper-only.ts";

const DT = 1 / 30;
const STYLE_OF: Partial<Record<RideId, keyof typeof STYLES>> = { genesis: "nursery", kitties: "wool", defi: "market", jpegs: "theatre", merge: "winter", weekend: "bank", head: "unfinished", locks: "lightsOn", morning: "morning" };
const WITH_SIGHTS = RIDES.filter((ride) => sightHalls(ride).length > 0);
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function along(look: RideId, { reducedMotion = false } = {}) {
  const grips: Grip[] = [];
  const heard: string[] = [];
  const audio = new Proxy({}, { get: (_, name) => () => heard.push(String(name)) });
  const people = await loadPeople(look, "low");
  const ride = { people, brakes: new Map<string, number>(), scene: new THREE.Scene(), z: 0, fast: false, tunnel: { falls: null }, hands: { add: (grip: Grip) => grips.push(grip), remove: (grip: Grip) => grips.splice(grips.indexOf(grip), 1) }, services: { audio, talk: { busy: false }, gfx: { quality: "low", reducedMotion } } };
  const sights = await loadSights(look, ride as unknown as SightHost);
  const groupOf = (sight: (typeof sights)[number]) => (sight as unknown as { group: THREE.Group }).group;
  const pose = (root: THREE.Object3D) => {
    const parts: string[] = [];
    root.traverse((node) => {
      parts.push([...node.position.toArray(), node.rotation.x, node.rotation.y, node.rotation.z, ...node.scale.toArray()].map((value) => value.toFixed(3)).join() + node.visible);
      if (node instanceof THREE.InstancedMesh) parts.push([...node.instanceMatrix.array.slice(0, node.count * 16)].map((value) => value.toFixed(3)).join());
    });
    return parts.join(" ");
  };
  /** Rolls up to each and past it, and says how many pictures of it there were while it was in sight. */
  const rollPast = () =>
    sights.map((sight) => {
      const group = groupOf(sight);
      const seen = new Set<string>();
      let slowest = 1;
      for (ride.z = group.position.z + 20; ride.z > group.position.z + 1; ride.z -= 6.4 * DT) {
        people.begin();
        sight.update(DT);
        people.end();
        seen.add(pose(group) + pose(people.group));
        slowest = Math.min(slowest, ...ride.brakes.values());
      }
      return { slows: slowest > 0 && slowest < 1, moves: seen.size > 40, stands: seen.size === 1, isBroken: [...seen].some((picture) => /NaN|Infinity/.test(picture)) };
    });
  return { ride, sights, grips, heard, rollPast };
}

test.each(WITH_SIGHTS)("every sight of %s moves as one rolls past, stands still for whoever wants that, and leaves nothing behind", async (look) => {
  const [moving, still] = [await along(look), await along(look, { reducedMotion: true })];
  const passed = { moving: moving.rollPast(), still: still.rollPast(), silence: still.heard.length };
  for (const { sights } of [moving, still]) for (const sight of sights) sight.dispose();
  const each = <T>(value: T) => moving.sights.map(() => value);
  expect({ ...passed, left: [moving, still].map(({ grips, ride }) => [grips.length, ride.scene.children.length, ride.brakes.size]) }).toEqual({ moving: each({ slows: true, moves: true, stands: false, isBroken: false }), still: each({ slows: true, moves: false, stands: true, isBroken: false }), silence: 0, left: [[0, 0, 0], [0, 0, 0]] });
});

test("the coin maker makes a coin of whoever presses it, once at a time", async () => {
  const { ride, sights, grips } = await along("defi");
  ride.z = ride.scene.children[0]!.position.z + 5;
  sights[0]!.update(DT);
  const enabled = [grips[0]!.enabled];
  if (grips[0]?.verb === "press") grips[0].onPress();
  for (const seconds of [DT, 4]) {
    sights[0]!.update(seconds);
    enabled.push(grips[0]!.enabled);
  }
  expect(enabled).toEqual([true, false, true]);
});

test("each has a hall that nobody else wants", () => {
  const oddHalls = (ride: RideId) => {
    const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
    if (ride === "morning") level.blocks = level.blocks.slice(-20);
    const [tags, where] = [showTheOddOne(level, ride), ODD_ONES[ride]];
    return level.blocks.flatMap(({ graffiti, targets }, hall) => (("signed" in where && graffiti === where.signed) || targets.some((target) => tags.has(target)) ? [hall] : []));
  };
  const others = (ride: RideId): [string, readonly number[]][] => [
    ["job", jobsFor(ride).flatMap((make) => Array.from({ length: make().claims[1] - make().claims[0] + 1 }, (_, i) => make().claims[0] + i))],
    ["fork", Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === ride ? [fork.hall] : []))],
    ["toy", TOYS.flatMap(({ at }) => ("ride" in at && at.ride === ride ? [at.hall] : []))],
    ["mask stop", [mirrorHall(ride)].filter((hall) => hall !== null)],
    ["little thing", [littleHall(ride)].filter((hall) => hall !== null)],
    ["room", roomHalls(ride)],
    ["odd one", oddHalls(ride)],
    ["other train", ride === "head" ? Array.from({ length: OTHER_LINE[1] - OTHER_LINE[0] + 1 }, (_, i) => OTHER_LINE[0] + i) : []],
    ["another sight", sightHalls(ride).filter((hall, i, halls) => halls.indexOf(hall) !== i)],
  ];
  const wanted = WITH_SIGHTS.flatMap((ride) => others(ride).flatMap(([who, halls]) => halls.filter((hall) => sightHalls(ride).includes(hall)).map((hall) => `${ride} ${hall}: ${who}`)));
  // A row of dominoes needs the halls on both sides of it, too.
  const stopped = WITH_SIGHTS.flatMap((ride) => Object.keys(LIFE[STYLE_OF[ride]!].chains).filter((hall) => chainIn(STYLE_OF[ride]!, Number(hall), (other) => sightHalls(ride).includes(other)) === null).map((hall) => `${ride} ${hall}`));
  expect({ wanted, stopped }).toEqual({ wanted: [], stopped: [] });
});

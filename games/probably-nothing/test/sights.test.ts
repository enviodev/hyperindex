// The scenes beside the line. The wagon goes slower for them and doesn't stop, and they are in nobody's way.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { FORKS } from "../src/collapse/forks.ts";
import type { Grip } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { STREET } from "../src/ride/street.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { People } from "../src/ride/rooms/people.ts";
import { FoodCoins } from "../src/ride/sights/coin-maker.ts";
import { loadPeople, loadSights, sightHalls } from "../src/ride/sights/index.ts";
import { drawOtherDays } from "../src/ride/when.ts";
import type { SightHost } from "../src/ride/sights/sight.ts";
import { MORNING, STORY } from "../src/story/script.ts";
import { type RideId, RIDES } from "../src/together/lamp-list.ts";
import { TOYS } from "../src/toys/toys.ts";
import { paperOnly } from "./paper-only.ts";
import { LOOK_LIMITS } from "./whole/look-limits.ts";
import { flashesIn } from "./whole/measure.ts";

// The one shape that is fetched, for the duck.
vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));

const DT = 1 / 30;
const WITH_SIGHTS = RIDES.filter((ride) => sightHalls(ride).length > 0);
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function along(look: RideId, { reducedMotion = false } = {}) {
  const grips: Grip[] = [];
  const heard: string[] = [];
  const audio = new Proxy({}, { get: (_, name) => () => heard.push(String(name)) });
  const people = await loadPeople(look, "low");
  const ride = { people, brakes: new Map<string, number>(), scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, glanceAt: null as THREE.Vector3 | null, tunnel: { falls: null }, hands: { add: (grip: Grip) => grips.push(grip), remove: (grip: Grip) => grips.splice(grips.indexOf(grip), 1) }, services: { input: { held: new Set() }, audio, talk: { busy: false }, gfx: { quality: "low", reducedMotion } } };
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
      return { slows: slowest > 0 && slowest < 1, moves: seen.size > 12, stands: seen.size === 1, isBroken: [...seen].some((picture) => /NaN|Infinity/.test(picture)) };
    });
  return { ride, sights, grips, heard, rollPast, groupOf };
}

test.each(WITH_SIGHTS)("every sight of %s moves as one rolls past, stands still for whoever wants that, and leaves nothing behind", async (look) => {
  const [moving, still] = [await along(look), await along(look, { reducedMotion: true })];
  const passed = { moving: moving.rollPast(), still: still.rollPast(), silence: still.heard.length };
  for (const { sights } of [moving, still]) for (const sight of sights) sight.dispose();
  const each = <T>(value: T) => moving.sights.map(() => value);
  expect({ ...passed, left: [moving, still].map(({ grips, ride }) => [grips.length, ride.scene.children.length, ride.brakes.size]) }).toEqual({ moving: each({ slows: true, moves: true, stands: false, isBroken: false }), still: each({ slows: true, moves: false, stands: true, isBroken: false }), silence: 0, left: [[0, 0, 0], [0, 0, 0]] });
});

/** `brightest` is above every pane and bulb there is. `change` is a share of it, and `seconds` are longer than any scene takes to come round. */
const GLOWS = { brightest: 2.5, change: 0.02, seconds: 12 };
test.each(WITH_SIGHTS)("no pane and no flame beside the line of %s flickers", async (look) => {
  const { ride, sights, groupOf } = await along(look);
  const wrong: string[] = [];
  for (const [i, sight] of sights.entries()) {
    ride.z = groupOf(sight).position.z + 5;
    const seen = new Map<THREE.MeshStandardMaterial, number[]>();
    for (let at = 0; at < GLOWS.seconds; at += DT) {
      sight.update(DT);
      groupOf(sight).traverse((node) => {
        if (!(node instanceof THREE.Mesh) || !(node.material instanceof THREE.MeshStandardMaterial) || node.material.emissive.getHex() === 0) return;
        const levels = seen.get(node.material) ?? [];
        levels.push(node.material.emissiveIntensity / GLOWS.brightest);
        seen.set(node.material, levels);
      });
    }
    for (const levels of seen.values()) {
      const flickers = flashesIn(levels, DT, GLOWS.change);
      if (flickers > LOOK_LIMITS.flashes) wrong.push(`${look}, number ${i}: ${flickers} times in a second`);
    }
    sight.dispose();
  }
  expect(wrong).toEqual([]);
});

test("whoever holds it upright looks round at a scene until it is passed, unless they aim", async () => {
  const { ride, sights, groupOf } = await along("peg");
  ride.isNarrow = true;
  const looksAt = (ahead: number, held: string[] = []) => {
    ride.services.input.held = new Set(held);
    ride.z = groupOf(sights[0]!).position.z + ahead;
    sights[0]!.update(DT);
    return ride.glanceAt !== null;
  };
  expect({ far: looksAt(15), near: looksAt(8), aims: looksAt(8, ["press"]), again: looksAt(6), past: looksAt(1) }).toEqual({ far: false, near: true, aims: false, again: true, past: false });
});

test("the coin maker makes a coin of whoever presses it, once at a time", async () => {
  const { ride, sights, grips, groupOf } = await along("defi");
  const at = sights.findIndex((sight) => sight instanceof FoodCoins);
  const maker = sights[at]!;
  ride.z = groupOf(maker).position.z + 5;
  maker.update(DT);
  const enabled = [grips[0]!.enabled];
  if (grips[0]?.verb === "press") grips[0].onPress();
  for (const seconds of [DT, 4]) {
    maker.update(seconds);
    enabled.push(grips[0]!.enabled);
  }
  expect(enabled).toEqual([true, false, true]);
});

/** Three make a story. More are a crowd, and nobody knows what a crowd is for. */
const MOST_PEOPLE = 3;
test("every scene that is spoken of is there, none of them is a crowd, and there is room between two", async () => {
  const draw = vi.spyOn(People.prototype, "draw");
  const wrong: string[] = [];
  for (const look of WITH_SIGHTS) {
    const { ride, sights, groupOf } = await along(look);
    const halls = [...new Set(sightHalls(look))].sort((a, b) => a - b);
    const lines = look === "morning" ? MORNING.ride : STORY[look].ride;
    for (const { hall, about } of lines) if (about === "scene" && !halls.includes(hall)) wrong.push(`${look} ${hall}: spoken of, and not there`);
    if (!["morning", "locks"].includes(look)) for (const [i, hall] of halls.entries()) if (hall - (halls[i - 1] ?? -9) < 2) wrong.push(`${look} ${hall}: right behind another`);
    for (const [i, sight] of sights.entries()) {
      ride.z = groupOf(sight).position.z + 5;
      draw.mockClear();
      sight.update(DT);
      if (draw.mock.calls.length > MOST_PEOPLE) wrong.push(`${look}, number ${i}: ${draw.mock.calls.length} people`);
      sight.dispose();
    }
  }
  expect(wrong).toEqual([]);
});

test("each has a hall that nobody else wants", () => {
  const oddHalls = (ride: RideId) => {
    const level = JSON.parse(readFileSync(new URL(`../public/data/level-${ride === "morning" ? "head" : ride}.json`, import.meta.url), "utf8")) as LevelData;
    if (ride === "morning") level.blocks = level.blocks.slice(-20);
    drawOtherDays(level, ride);
    const [tags, where] = [showTheOddOne(level, ride), ODD_ONES[ride]];
    const halls = level.blocks.flatMap(({ graffiti, targets }, hall) => (("signed" in where && graffiti === where.signed) || targets.some((target) => tags.has(target)) ? [hall] : []));
    // Where the same is on many arches, one of them may be passed over.
    return halls.every((hall) => sightHalls(ride).includes(hall)) ? halls : [];
  };
  const others = (ride: RideId): [string, readonly number[]][] => [
    ["job", jobsFor(ride).flatMap((make) => Array.from({ length: make().claims[1] - make().claims[0] + 1 }, (_, i) => make().claims[0] + i))],
    ["fork", Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === ride ? [fork.hall] : []))],
    ["toy", TOYS.flatMap(({ at }) => ("ride" in at && at.ride === ride ? [at.hall] : []))],
    ["mask stop", [mirrorHall(ride)].filter((hall) => hall !== null)],
    ["little thing", [littleHall(ride)].filter((hall) => hall !== null)],
    ["room", roomHalls(ride)],
    ["odd one", oddHalls(ride)],
    ["street", ride === "head" ? Array.from({ length: STREET[1] - STREET[0] + 1 }, (_, i) => STREET[0] + i) : []],
    // A hall has two walls.
    ["two other sights", sightHalls(ride).filter((hall, _, halls) => halls.filter((other) => other === hall).length > 2)],
  ];
  const wanted = WITH_SIGHTS.flatMap((ride) => others(ride).flatMap(([who, halls]) => halls.filter((hall) => sightHalls(ride).includes(hall)).map((hall) => `${ride} ${hall}: ${who}`)));
  expect(wanted).toEqual([]);
});

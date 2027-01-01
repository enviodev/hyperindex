// The scenes beside the line. Each is a stop of the wagon, and they are in nobody's way.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FORKS } from "../src/collapse/forks.ts";
import type { Grip } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { littleHall } from "../src/play/little-things.ts";
import { mirrorHall } from "../src/ride/dressing-up.ts";
import { ODD_TAGS } from "../src/story/hidden-gems.ts";
import { stopsOf } from "../src/ride/stops.ts";
import { STREET } from "../src/ride/street.ts";
import { roomHalls } from "../src/ride/rooms/index.ts";
import { FlameAlongTheRow } from "../src/ride/sights/passed-on.ts";
import { People } from "../src/ride/rooms/people.ts";
import { FoodCoins } from "../src/ride/sights/coin-maker.ts";
import { loadPeople, loadSights, sightHalls, sightSpots } from "../src/ride/sights/index.ts";
import type { SightHost } from "../src/ride/sights/sight.ts";
import { MORNING, STORY } from "../src/story/script.ts";
import { type RideId, RIDES } from "../src/together/rides.ts";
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
  const audio = new Proxy({}, { get: (_, name) => (name === "from" ? (_at: unknown, play: () => void) => play() : () => heard.push(String(name))) });
  const people = await loadPeople(look, "low");
  const ride = { people, scene: new THREE.Scene(), z: 0, fast: false, isNarrow: false, hasHandsFull: false, glanceAt: null as THREE.Vector3 | null, speaksOf: null as THREE.Vector3 | null, tunnel: { falls: null }, hands: { add: (grip: Grip) => grips.push(grip), remove: (grip: Grip) => grips.splice(grips.indexOf(grip), 1) }, services: { input: { held: new Set() }, audio, talk: { busy: false }, gfx: { quality: "low", reducedMotion } } };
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
      for (ride.z = group.position.z + 20; ride.z > group.position.z + 1; ride.z -= 4 * DT) {
        people.begin();
        sight.update(DT);
        people.end();
        seen.add(pose(group) + pose(people.group));
      }
      return { moves: seen.size > 12, stands: seen.size === 1, isBroken: [...seen].some((picture) => /NaN|Infinity/.test(picture)) };
    });
  return { ride, sights, grips, heard, rollPast, groupOf };
}

test.each(WITH_SIGHTS)("every sight of %s moves as one rolls past, stands still for whoever wants that, and leaves nothing behind", async (look) => {
  const [moving, still] = [await along(look), await along(look, { reducedMotion: true })];
  const passed = { moving: moving.rollPast(), still: still.rollPast(), silence: still.heard.length };
  for (const { sights } of [moving, still]) for (const sight of sights) sight.dispose();
  const each = <T>(value: T) => moving.sights.map(() => value);
  expect({ ...passed, left: [moving, still].map(({ grips, ride }) => [grips.length, ride.scene.children.length]) }).toEqual({ moving: each({ moves: true, stands: false, isBroken: false }), still: each({ moves: false, stands: true, isBroken: false }), silence: 0, left: [[0, 0], [0, 0]] });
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

test("whoever holds it upright looks round at a scene until it is passed, unless their hands are full, and for as long as somebody speaks of it. A finger that comes down changes nothing", async () => {
  const { ride, sights, groupOf } = await along("peg");
  ride.isNarrow = true;
  const looksAt = (ahead: number, held: string[] = [], isSpokenOf = false) => {
    ride.speaksOf = isSpokenOf ? sights[0]!.pointIn(sights[0]!.hall) : null;
    ride.services.input.held = new Set(held);
    ride.z = groupOf(sights[0]!).position.z + ahead;
    sights[0]!.update(DT);
    return ride.glanceAt !== null;
  };
  const atWork = (ahead: number) => {
    ride.hasHandsFull = true;
    const looks = looksAt(ahead);
    ride.hasHandsFull = false;
    return looks;
  };
  expect({ far: looksAt(20), pressedBefore: looksAt(8, ["press"]), near: looksAt(8), pressedWhile: looksAt(8, ["press"]), atWork: atWork(8), again: looksAt(6), past: looksAt(1), toldFrom: looksAt(20, [], true), toldUntil: looksAt(2, [], true), toldAndPast: looksAt(1, [], true) }).toEqual({ far: false, pressedBefore: false, near: true, pressedWhile: true, atWork: false, again: true, past: false, toldFrom: true, toldUntil: true, toldAndPast: false });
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

/** Three make a story. More are a crowd, and nobody knows what a crowd is for: only the row that passes a flame on is as long as it looks. */
const MOST_PEOPLE = 3;
test("every scene that is spoken of is there, none of them is a crowd, and there is room between two", async () => {
  const draw = vi.spyOn(People.prototype, "draw");
  const wrong: string[] = [];
  for (const look of WITH_SIGHTS) {
    const { ride, sights, groupOf } = await along(look);
    const halls = [...new Set(sightHalls(look))].sort((a, b) => a - b);
    const lines = look === "morning" ? MORNING.ride : STORY[look].ride;
    for (const { hall, about } of lines) {
      if (about !== "scene") continue;
      const spokenOf = sights.filter((sight) => sight.pointIn(hall)).length;
      // Two can be face to face, and one that goes on for halls is spoken of in its middle.
      const made = sightSpots(look).filter((spot) => spot.hall + Math.floor((spot.halls ?? 1) / 2) === hall).length;
      if (spokenOf !== made || made === 0) wrong.push(`${look} ${hall}: spoken of, and ${spokenOf} scenes are there and not ${made}`);
      if (!stopsOf(look).some(({ id }) => id === `scene ${hall}`)) wrong.push(`${look} ${hall}: spoken of, and the wagon doesn't stop for it`);
    }
    if (!["morning", "locks"].includes(look)) for (const [i, hall] of halls.entries()) if (hall - (halls[i - 1] ?? -9) < 1) wrong.push(`${look} ${hall}: right behind another`);
    for (const [i, sight] of sights.entries()) {
      ride.z = groupOf(sight).position.z + 5;
      draw.mockClear();
      sight.update(DT);
      if (draw.mock.calls.length > MOST_PEOPLE && !(sight instanceof FlameAlongTheRow)) wrong.push(`${look}, number ${i}: ${draw.mock.calls.length} people`);
      sight.dispose();
    }
  }
  expect(wrong).toEqual([]);
});

test("each has a hall that nobody else wants", () => {
  const others = (ride: RideId): [string, readonly number[]][] => [
    ["job", jobsFor(ride).flatMap((make) => Array.from({ length: make().claims[1] - make().claims[0] + 1 }, (_, i) => make().claims[0] + i))],
    ["fork", Object.values(FORKS).flatMap((fork) => (fork && "ride" in fork && fork.ride === ride ? [fork.hall] : []))],
    ["toy", TOYS.flatMap(({ at }) => ("ride" in at && at.ride === ride ? [at.hall] : []))],
    ["mask stop", [mirrorHall(ride)].filter((hall) => hall !== null)],
    ["little thing", [littleHall(ride)].filter((hall) => hall !== null)],
    ["room", roomHalls(ride)],
    ["odd one", [ODD_TAGS[ride].hall]],
    ["street", ride === "head" ? Array.from({ length: STREET[1] - STREET[0] + 1 }, (_, i) => STREET[0] + i) : []],
    // A hall has two walls.
    ["two other sights", sightHalls(ride).filter((hall, _, halls) => halls.filter((other) => other === hall).length > 2)],
  ];
  const wanted = WITH_SIGHTS.flatMap((ride) => others(ride).flatMap(([who, halls]) => halls.filter((hall) => sightHalls(ride).includes(hall)).map((hall) => `${ride} ${hall}: ${who}`)));
  expect(wanted).toEqual([]);
});

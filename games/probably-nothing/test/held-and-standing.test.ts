// What somebody carries goes where they go, a wing lies on what it holds, and nothing hangs in the air.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Extra } from "../src/life/duck-layer.ts";
import { ARM, type Drawn, SHOULDER } from "../src/ride/rooms/people.ts";
import { loadPeople } from "../src/ride/sights/index.ts";
import { type At, type Player, Stage } from "../src/ride/sights/scene.ts";
import { eachScene } from "./every-scene.ts";
import { paperOnly } from "./paper-only.ts";
import { eyesBefore, nameOf, scenesOf, type Shown } from "./scenes-at-moments.ts";
import { firstHit, type Solid, solidOf, touches } from "./solid.ts";

// The one shape that is fetched, for the duck.
vi.mock("../src/world/toys.ts", async (original) => ({ ...(await original<object>()), loadToyModel: async () => ({ parts: [] }) }));

/** Bodies, arms and heads are drawn in this order: see `People.load`. */
const [ARMS, HEADS] = [1, 2];
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

/** What has really been drawn, not what somebody has worked out about it. */
function matrixOf({ people }: Pick<Shown, "people">, nth: number, i: number): THREE.Matrix4 {
  const matrix = new THREE.Matrix4();
  (people.group.children[nth]!.children[0] as THREE.InstancedMesh).getMatrixAt(i, matrix);
  return matrix;
}
const drawnAt = ({ people }: Shown, stage: Stage, player: Player): number => people.drawn.indexOf((stage as unknown as { drawn: WeakMap<Player, Drawn> }).drawn.get(player)!);

/** Metres that something may slip on whoever carries it. */
const SLIPS = 0.005;
/** The hardest squeeze and the longest stretch of a toy, one that falls over while it nods, and one that lies on its side. */
const MOVED: readonly Partial<Extra>[] = [{ stretch: -0.22 }, { stretch: 0.06 }, { topple: 0.5, toppleAside: 0.3, nods: 0.2, tip: 0.05, looks: 0.4 }, { topple: 0.9, toppleAside: -1 }];
test("whatever is pinned to a duck or in its wing stays where it is on it, however it is squeezed or falls over", { timeout: 60_000 }, async () => {
  /** `put` is where it was put on whoever has it. If it has left there in the same picture, it is on its way and nobody carries it. */
  const carried: { object: THREE.Object3D; player: Player; stage: Stage; on: "body" | "head" | 0 | 1; put: THREE.Vector3 }[] = [];
  const { pin, hold, wear } = Stage.prototype;
  vi.spyOn(Stage.prototype, "pin").mockImplementation(function (this: Stage, object, player, ...rest) {
    pin.call(this, object, player, ...rest);
    const [aside, up, before] = rest[0] as At;
    carried.push({ object, player, stage: this, on: up > 0.45 && Math.hypot(aside, before) < 0.3 ? "head" : "body", put: object.position.clone() });
  });
  vi.spyOn(Stage.prototype, "hold").mockImplementation(function (this: Stage, object, player, hand, ...rest) {
    hold.call(this, object, player, hand, ...rest);
    carried.push({ object, player, stage: this, on: hand, put: object.position.clone() });
  });
  vi.spyOn(Stage.prototype, "wear").mockImplementation(function (this: Stage, object, player, ...rest) {
    wear.call(this, object, player, ...rest);
    carried.push({ object, player, stage: this, on: "head", put: object.position.clone() });
  });
  const slips = new Set<string>();
  let looked = 0;
  await eachScene((scene) => {
    const { people, sight, group } = scene;
    /** Where each thing is, as whoever carries it would say. */
    const places = (): THREE.Vector3[] => {
      carried.length = 0;
      people.begin();
      sight.update(0);
      people.end();
      group.updateWorldMatrix(true, true);
      return carried.filter(({ object, put }) => object.position.distanceTo(put) < 1e-6).map(({ object, player, stage, on }) => {
        const i = drawnAt(scene, stage, player);
        const { size } = people.drawn[i]!;
        const at = object.parent ? object.getWorldPosition(new THREE.Vector3()) : object.position.clone().applyMatrix4(group.matrixWorld);
        const own = at.applyMatrix4((on === "head" ? matrixOf(scene, HEADS, i) : matrixOf(scene, 0, i)).invert());
        if (typeof on === "number") own.sub(new THREE.Vector3(0, -ARM, 0).applyMatrix4(matrixOf(scene, ARMS, i * 2 + on)).applyMatrix4(matrixOf(scene, 0, i).invert()));
        return own.multiplyScalar(size);
      });
    };
    for (let time = 0; time < 12; time += 0.4) {
      people.layer.of = () => ({ ...AT_REST });
      scene.goTo(time);
      const before = places();
      for (const extra of MOVED) {
        people.layer.of = () => ({ ...AT_REST, ...extra });
        for (const [i, place] of places().entries()) {
          looked++;
          if (place.distanceTo(before[i]!) > SLIPS) slips.add(`${nameOf(scene)}: ${carried[i]!.object.name || "a thing"} by ${place.distanceTo(before[i]!).toFixed(2)} m`);
        }
      }
    }
  });
  vi.restoreAllMocks();
  expect({ slips: [...slips], areMany: looked > 1000 }).toEqual({ slips: [], areMany: true });
});
const AT_REST: Extra = { stretch: 0, looks: 0, nods: 0, tip: 0, topple: 0, toppleAside: 0, sees: 0 };

/** Metres, a quarter of the width of a wing · the share of its length that rubber may have · radians from one picture to the next at 60 a second. */
const WING = { from: 0.03, most: 1.2, jumps: 0.35 };
test("a wing that lies on something ends there, isn't pulled long for it, and never jumps", { timeout: 110_000 }, async () => {
  const asked: { player: Player; stage: Stage; hand: number; to: THREE.Vector3; isThere: boolean }[] = [];
  const { person } = Stage.prototype;
  vi.spyOn(Stage.prototype, "person").mockImplementation(function (this: Stage, player) {
    person.call(this, player);
    const { root } = (this as unknown as { drawn: WeakMap<Player, Drawn> }).drawn.get(player)!;
    for (const [hand, arm] of (player.arms ?? []).entries()) {
      if (!("thing" in arm) && !arm.to) continue;
      const to = "thing" in arm ? arm.thing.localToWorld(new THREE.Vector3(...arm.at)) : new THREE.Vector3(...arm.to!).applyMatrix4(root);
      asked.push({ player, stage: this, hand, to, isThere: (arm.reaches ?? 1) === 1 });
    }
  });
  const wrong = new Map<string, number>();
  const note = (what: string, much: number) => wrong.set(what, Math.max(wrong.get(what) ?? 0, much));
  const reaching = new Set<string>();
  await eachScene((scene) => {
    const last = new Map<string, THREE.Vector3>();
    for (let picture = 0; picture < 12 * 60; picture++) {
      asked.length = 0;
      scene.goTo(picture / 60);
      for (const { player, stage, hand, to, isThere } of asked) {
        const i = drawnAt(scene, stage, player);
        const own = matrixOf(scene, 0, i).invert().multiply(matrixOf(scene, ARMS, i * 2 + hand));
        const name = `${nameOf(scene)}: wing ${hand} of duck ${i}`;
        reaching.add(name);
        const way = new THREE.Vector3(0, -1, 0).transformDirection(own);
        const jump = last.get(name)?.angleTo(way) ?? 0;
        last.set(name, way);
        if (jump > WING.jumps) note(`${name} jumps`, jump);
        const long = new THREE.Vector3().setFromMatrixColumn(own, 1).length();
        if (long > WING.most + 1e-4) note(`${name} is too long`, long);
        const far = new THREE.Vector3(0, -ARM, 0).applyMatrix4(matrixOf(scene, ARMS, i * 2 + hand)).distanceTo(to);
        if (isThere && far > WING.from) note(`${name} doesn't get there`, far);
      }
    }
  });
  vi.restoreAllMocks();
  expect({ wrong: [...wrong].map(([what, much]) => `${what}: ${much.toFixed(2)}`), areMany: reaching.size >= 24 }).toEqual({ wrong: [], areMany: true });
});

test("a duck leans to what is a little too far for its wing, and only points at what is much too far", async () => {
  const people = await loadPeople("genesis", "low");
  const asks = (metres: number) => {
    const to = new THREE.Vector3(0, -0.3, 1).setLength(metres).add(SHOULDER);
    people.begin();
    people.draw({ x: 0, z: 0, size: 1, color: new THREE.Color(), arms: [{}, { to: to.toArray() }] });
    people.end();
    const { root } = people.drawn[0]!;
    const end = new THREE.Vector3(0, -ARM, 0).applyMatrix4(matrixOf({ people }, ARMS, 1));
    return { getsThere: end.distanceTo(to) < WING.from, leans: Number(new THREE.Vector3(0, 1, 0).angleTo(new THREE.Vector3(0, 1, 0).transformDirection(root)).toFixed(2)) };
  };
  expect({ near: asks(0.28), further: asks(0.34), muchTooFar: asks(0.8) }).toEqual({ near: { getsThere: true, leans: 0 }, further: { getsThere: true, leans: 0.1 }, muchTooFar: { getsThere: false, leans: 0.18 } });
});

/** Metres between two things that touch: less than the ring of a jar is thick · seconds that something may be in the air: a throw 1.75 m high · of how many seconds, and how often it is looked at. */
const AIR = { touching: 0.02, seconds: 1.2, of: 12, every: 0.4 };
/** Metres over the floor: what goes on up there hangs from the roof. */
const ROOF = 3;
/** Scenes in files that others are at work on, in which something still hangs in the air, or comes to the floor only for a moment. Whatever is repaired has to go from here: the test says so. */
const OWED = new Set(["merge 8 left", "head 5 right"]);
/** Two that stand as they stood the last time still touch, or still don't. */
class Contacts {
  private readonly known = new Map<string, { stood: string; doTouch: boolean }>();
  private touch(one: Solid, other: Solid): boolean {
    if (!other.box.clone().expandByScalar(AIR.touching).intersectsBox(one.box)) return false;
    const stood = [one, other].map(({ pieces }) => pieces.map(({ matrix }) => matrix.elements.join()).join()).join();
    const pair = `${one.name} and ${other.name}`;
    const last = this.known.get(pair);
    if (last?.stood === stood) return last.doTouch;
    const doTouch = touches(one, other, AIR.touching);
    this.known.set(pair, { stood, doTouch });
    return doTouch;
  }
  /** Everything that stands on the floor or hangs from the roof, and whatever that holds, and so on. */
  heldUp(all: readonly Solid[], stands: (one: Solid) => boolean): Set<Solid> {
    const held = new Set(all.filter((one) => one.box.min.y <= AIR.touching || one.box.max.y > ROOF || stands(one)));
    for (const one of held) for (const other of all) if (!held.has(other) && this.touch(one, other)) held.add(other);
    return held;
  }
}
test("nothing hangs in the air for longer than a throw takes, but what a scene says so of", { timeout: 150_000 }, async () => {
  const wrong: string[] = [];
  await eachScene((scene) => {
    const isOwed = OWED.has(nameOf(scene));
    const floats = (scene.sight as unknown as { plan?: { floats?: Record<string, string> } }).plan?.floats ?? {};
    const contacts = new Contacts();
    const [since, longest] = [new Map<string, number>(), new Map<string, number>()];
    const hangs = () => [...longest].filter(([, seconds]) => seconds > AIR.seconds);
    for (let i = 0; i < AIR.of / AIR.every && !(isOwed && hangs().length); i++) {
      // Never in step with what comes round.
      const time = (i + ((i * 0.618) % 1)) * AIR.every;
      scene.goTo(time);
      const stools = scene.group.children.filter(({ name }) => name.startsWith("stool")).map((object) => solidOf(object)!);
      const all = [...scene.parts(), ...stools, ...scene.ducks(), ...scene.wings()];
      const held = contacts.heldUp(all, ({ name }) => name in floats || ("people" in floats && name.startsWith("duck")));
      const inTheAir = new Set(all.filter((one) => !held.has(one)).map(({ name }) => name));
      for (const name of since.keys()) if (!inTheAir.has(name)) since.delete(name);
      for (const name of inTheAir) {
        if (!since.has(name)) since.set(name, time);
        longest.set(name, Math.max(longest.get(name) ?? 0, time - since.get(name)!));
      }
    }
    if (!isOwed) wrong.push(...hangs().map(([name, seconds]) => `${nameOf(scene)}: ${name || "something"} for ${seconds.toFixed(1)} s`));
    else if (!hangs().length) wrong.push(`${nameOf(scene)} is repaired: take it out of \`OWED\``);
  });
  expect(wrong).toEqual([]);
});

/** Places across a written line, and from its top to its foot. */
const GRID = { across: 24, up: 5 };
test("a pencil that has nothing to write covers no word", async () => {
  const covered: Record<string, number> = {};
  for (const look of ["genesis", "dao"] as const)
    for (const scene of await scenesOf(look)) {
      const { parts } = scene.sight as unknown as { parts: Record<string, THREE.Object3D> };
      if (!parts?.pencil) continue;
      scene.goTo(scene.still);
      const eye = eyesBefore(scene);
      const others = scene.parts().filter(({ name }) => name === "pencil" || name === "rubber");
      let hits = 0;
      for (const words of [parts.line, parts.one, parts.two, parts.drawing]) {
        if (!words) continue;
        const box = new THREE.Box3().setFromObject(words);
        for (let i = 0; i < GRID.across; i++)
          for (let j = 0; j < GRID.up; j++) {
            const at = new THREE.Vector3((i + 0.5) / GRID.across, (j + 0.5) / GRID.up, 0.5).multiply(box.getSize(new THREE.Vector3())).add(box.min);
            const way = at.clone().sub(eye);
            hits += Number(firstHit(others, eye, way.clone().normalize()) < way.length());
          }
      }
      covered[nameOf(scene)] = hits;
    }
  expect(covered).toEqual({ "genesis 3 right": 0, "dao 5 right": 0, "dao 6 right": 0, "dao 6 left": 0 });
});

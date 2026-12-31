// The room does something small when nobody does anything: one thing at a time, seldom, and without saying what is in it.
import * as THREE from "three";
import { afterAll, expect, test, vi } from "vitest";
import { RoomStirs } from "../src/cabin/room-stirs.ts";
import { type RoomSurprises, roomSurprises } from "../src/cabin/room-surprises.ts";
import { Random } from "../src/engine/math.ts";
import { SightLines } from "./model/sight-lines.ts";
import { openWorld, SCREENS } from "./model/world.ts";
import { boxOf, named, pointsOf } from "./shared/in-the-room.ts";
import { realRoom } from "./shared/real-room.ts";

afterAll(() => void vi.useRealTimers());
const IDS = ["drawer", "button", "fridge", "calendar"] as const;
const DT = 1 / 30;

/** Something that only says when it is moved. */
const quietThing = (seconds: number) => ({ isResting: true, hints: { seconds, cues: [] }, share: 0, hint(share: number) { this.share = share === 1 ? 0 : share; }, settle() {} });
interface Watched {
  begun: string[];
  gaps: number[];
  overlaps: number;
  atBadTimes: number;
  afterPress: number;
}
/** Five minutes in the room. `busy` has people talk, the telephone ring, the hands full and things pressed, whenever chance wants it. */
function fiveMinutes(seed: number, isBusy: boolean): Watched {
  const things = Object.fromEntries([1.15, 0.4, 0.6, 0.7].map((seconds, i) => [IDS[i], quietThing(seconds)])) as Record<(typeof IDS)[number], ReturnType<typeof quietThing>>;
  const stirs = new RoomStirs(things as unknown as RoomSurprises, new Random(seed));
  const chance = new Random(`busy ${seed}`);
  const until = { talks: 0, taken: 0 };
  const pressed = new Set<string>();
  const seen: Watched = { begun: [], gaps: [], overlaps: 0, atBadTimes: 0, afterPress: 0 };
  let [touches, last] = [0, -Infinity];
  for (let second = 0; second < 300; second += DT) {
    if (isBusy) {
      for (const what of ["talks", "taken"] as const) if (chance.chance(DT / 20)) until[what] = Math.max(until[what], second + chance.range(1, 9));
      if (chance.chance(DT / 90)) {
        const id = chance.pick(IDS);
        pressed.add(id);
        touches++;
        stirs.found(id);
        things[id].share = 0;
      }
    }
    const isMoving = (id: (typeof IDS)[number]) => things[id].share > 0;
    const before = IDS.filter(isMoving);
    stirs.update(DT, { isFree: until.taken <= second, says: until.talks > second ? "remark" : null, isStoryNext: false, touches, isAside: () => true, isLookedAt: () => false });
    const now = IDS.filter(isMoving);
    if (now.length > 1) seen.overlaps++;
    for (const id of now) {
      if (before.includes(id)) continue;
      seen.begun.push(id);
      seen.gaps.push(second - last);
      if (until.taken > second || until.talks > second) seen.atBadTimes++;
      if (pressed.has(id)) seen.afterPress++;
    }
    if (now.length > 0) last = second;
  }
  return seen;
}

test("in five minutes the room stirs 6 to 13 times, never two things at once, never the same twice in a row, and never into anything", () => {
  const seeds = Array.from({ length: 100 }, (_, i) => i);
  const [quiet, busy] = [false, true].map((isBusy) => seeds.map((seed) => fiveMinutes(seed, isBusy))) as [Watched[], Watched[]];
  const wrong = (all: Watched[]) => ({
    overlaps: all.reduce((sum, { overlaps }) => sum + overlaps, 0), atBadTimes: all.reduce((sum, { atBadTimes }) => sum + atBadTimes, 0), afterPress: all.reduce((sum, { afterPress }) => sum + afterPress, 0),
    twiceInARow: all.filter(({ begun }) => begun.some((id, i) => id === begun[i - 1])).length, tooSoon: all.filter(({ gaps }) => gaps.some((gap) => gap < 21.9)).length,
  });
  const none = { overlaps: 0, atBadTimes: 0, afterPress: 0, twiceInARow: 0, tooSoon: 0 };
  const counts = quiet.map(({ begun }) => begun.length);
  expect({ least: Math.min(...counts) >= 6, most: Math.max(...counts) <= 13, quiet: wrong(quiet), busy: wrong(busy), isBusySeen: busy.some(({ begun }) => begun.length > 3) }).toEqual({ least: true, most: true, quiet: none, busy: none, isBusySeen: true });
});

test("whoever looks at it while it moves has caught it: it is back in half the time, and quiet for a minute", () => {
  const thing = quietThing(1);
  const stirs = new RoomStirs({ drawer: thing } as unknown as Partial<RoomSurprises>, new Random(1));
  let moved = 0;
  for (let second = 0; second < 74; second += DT) {
    stirs.update(DT, { isFree: true, says: null, isStoryNext: false, touches: 0, isAside: () => true, isLookedAt: () => true });
    if (thing.share > 0) moved += DT;
  }
  expect(Math.round(moved * 10) / 10).toBe(0.5);
});

test("pressed in the middle of a hint, it goes on from where it is", async () => {
  await openWorld();
  const { drawer, button, fridge, calendar } = await roomSurprises(new Proxy({}, { get: () => () => {} }) as never, () => false);
  const things = { drawer, button, fridge, calendar };
  /** What a finger is on: a corner of it that moves the most. */
  const cornerOf: Record<(typeof IDS)[number], () => THREE.Vector3> = {
    drawer: () => named(drawer.group, "sock-drawer").localToWorld(new THREE.Vector3(0.2, 0.09, 0.05)),
    button: () => named(button.group, "glove-button").localToWorld(new THREE.Vector3(0, 0, 0.036)),
    fridge: () => fridge.handle.localToWorld(new THREE.Vector3(-0.46, 0, 0.05)),
    // The leaf that was the next one is the one that falls now.
    calendar: () => calendar.group.children.filter((leaf) => leaf instanceof THREE.Mesh && leaf.visible).at(-1)!.localToWorld(new THREE.Vector3(0, -0.135, 0)),
  };
  const jumps = IDS.flatMap((id) => Array.from({ length: 19 }, (_, i) => {
    const surprise = things[id];
    const place = () => (surprise.group.updateMatrixWorld(true), cornerOf[id]());
    surprise.hint((i + 1) / 20);
    const before = place();
    surprise.settle();
    surprise.press();
    const far = place().distanceTo(before);
    while (!surprise.isResting) surprise.update(DT);
    return far > 0.004 ? [`${id} at ${i + 1}/20: ${far.toFixed(4)} m`] : [];
  }).flat());
  expect(jumps).toEqual([]);
});

test("in the real room it stirs where it can be seen, 6 to 13 times in five minutes, and whoever looks for what is under a finger finds everything where it belongs", async () => {
  const world = await openWorld();
  const found: Record<string, unknown> = {};
  for (const [screen, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const room = await realRoom(world, { progress: 3 });
    room.isTold = true;
    // Straight ahead an upright picture has only the drawer in it.
    if (screen === "phone") room.lookTowards(-0.4);
    await world.step(room, 2);
    const { hands, furniture: { surprises: { drawer, button, fridge, calendar } } } = room as unknown as { hands: { choose(): unknown }; furniture: { surprises: RoomSurprises } };
    const parts = [drawer.group, named(button.group, "glove-button"), fridge.handle, calendar.group.children[1]!];
    const at = () => parts.map(({ position, rotation }) => [position.z, rotation.x, rotation.y].join());
    const rest = at();
    const moved = () => at().flatMap((place, i) => (place === rest[i] ? [] : [IDS[i]!]));
    let slipped = 0;
    const choose = hands.choose.bind(hands);
    hands.choose = () => {
      slipped += moved().length;
      return choose();
    };
    let before: string[] = [];
    let [begun, unseen] = [0, 0];
    await world.step(room, 300, () => {
      const now = moved();
      for (const id of now.filter((id) => !before.includes(id))) {
        begun++;
        const { x, y } = boxOf(parts[IDS.indexOf(id as (typeof IDS)[number])]!).getCenter(new THREE.Vector3()).project(world.services.gfx.camera);
        if (Math.max(Math.abs(x), Math.abs(y)) > 1.05) unseen++;
      }
      before = now;
    });
    found[screen] = { stirs: begun >= 6 && begun <= 13, unseen, slipped };
    room.dispose();
  }
  expect(found).toEqual({ computer: { stirs: true, unseen: 0, slipped: 0 }, phone: { stirs: true, unseen: 0, slipped: 0 } });
}, 240_000);

test("a hint never shows who lives in there", async () => {
  const world = await openWorld();
  const room = await realRoom(world);
  await world.step(room, 0.2);
  const { surprises } = (room as unknown as { furniture: { surprises: RoomSurprises } }).furniture;
  const eye = world.services.gfx.camera.position.clone();
  const isShown = (object: THREE.Object3D | null): boolean => !object || (object.visible && isShown(object.parent));
  const inside = ["mouse-in-a-sock", "eyes-open", "eyes-shut", "penguin", "flipper", "lolly", "glove--1", "glove-1", "button-cap"];
  const seenIn = (id: (typeof IDS)[number]) => {
    room.scene.updateMatrixWorld(true);
    const lines = new SightLines(room.scene, eye);
    return inside.flatMap((name) => surprises[id].group.getObjectsByProperty("name", name)).filter((object) => isShown(object) && pointsOf(object).some((point, i) => i % 7 === 0 && (lines.towards([point]).first(point)?.metres ?? Infinity) > point.distanceTo(eye) - 0.004)).map(({ name }) => `${name} in the ${id}`);
  };
  const seen = IDS.flatMap((id) => [0, 3, 6, 10, 13, 16, 19].flatMap((step) => (surprises[id].hint(step / 20), seenIn(id))));
  expect([...new Set(seen)]).toEqual([]);
}, 240_000);

test("nothing stirs in the dark, or for somebody who wants less motion", async () => {
  const world = await openWorld();
  const heard: Record<string, string[]> = {};
  for (const [name, isStill, mood] of [["less motion", true, "ordinary"], ["dark", false, "dark"]] as const) {
    world.startAgain({ size: { ...SCREENS.computer, isStill } });
    const room = await realRoom(world, { mood });
    room.isTold = true;
    const drawer = named(room.scene, "sock-drawer");
    await world.step(room, 0.2);
    const rest = drawer.matrixWorld.clone();
    await world.step(room, 40);
    heard[name] = [...world.sounds.map(({ name }) => name).filter((name) => ["creak", "tock", "thump"].includes(name)), ...(drawer.matrixWorld.equals(rest) ? [] : ["moved"])];
    room.dispose();
  }
  expect(heard).toEqual({ "less motion": [], dark: [] });
}, 240_000);

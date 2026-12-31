import * as THREE from "three";
import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import type { Hands } from "../src/play/hands.ts";
import { poseOnShelf, Shelves } from "../src/play/shelf.ts";
import { type Trick, trickOf, TRICKS, type TrickKind } from "../src/play/tricks.ts";
import { HIDDEN_GEMS, ODD_TAGS } from "../src/story/hidden-gems.ts";
import { RIDES } from "../src/together/rides.ts";
import { isJokeThing, type JokeThing, JOKE_THINGS } from "../src/world/joke-things.ts";
import type { ThingRecord, Tunnel } from "../src/world/tunnel.ts";

const NAMES = Object.keys(TRICKS) as JokeThing[];
const BOX = new THREE.BoxGeometry(0.3, 0.3, 0.3).translate(0, 0.15, 0);
const CORNERS = [-1, 1].flatMap((x) => [0, 1].flatMap((y) => [-1, 1].map((z) => new THREE.Vector3(x * 0.15, y * 0.3, z * 0.15))));
/** With nothing above it. */
const HOME = new THREE.Matrix4().makeTranslation(0, 5, 0);
const MOMENTS = Array.from({ length: 61 }, (_, i) => i / 60);
const ALL = [...new Map<TrickKind, Trick>([trickOf({}), ...NAMES.map((name) => trickOf(JOKE_THINGS[name]))].map((trick) => [trick.kind, trick])).values()];
const cornersAt = (trick: Trick, seconds: number) => {
  const pose = poseOnShelf(HOME, trick, seconds / trick.seconds, [BOX], new THREE.Matrix4());
  return CORNERS.map((corner) => corner.clone().applyMatrix4(pose));
};

test("every trick begins and ends where the thing stands, without a jump on the way", () => {
  const wrong = ALL.flatMap((trick) => {
    const frames = [0, ...Array.from({ length: Math.ceil(trick.seconds * 60) }, (_, i) => (i + 1) / 60)].map((seconds) => cornersAt(trick, seconds));
    const farthest = Math.max(...frames.slice(1).map((frame, i) => Math.max(...frame.map((corner, k) => corner.distanceTo(frames[i]![k]!)))));
    const isHome = [0, 0.001, 0.999, 1].every((share) => cornersAt(trick, share * trick.seconds).every((corner, k) => corner.distanceTo(CORNERS[k]!.clone().applyMatrix4(HOME)) < 0.01));
    return isHome && farthest < 0.2 ? [] : [`${trick.kind}: ${isHome} ${farthest.toFixed(3)}`];
  });
  expect(wrong).toEqual([]);
});

test("one can tell every trick from every other", () => {
  const alike = ALL.flatMap((one, i) => ALL.slice(i + 1).map((other) => {
    const apart = Math.max(...MOMENTS.map((share) => {
      const seconds = share * Math.max(one.seconds, other.seconds), corners = cornersAt(other, seconds);
      return cornersAt(one, seconds).reduce((sum, corner, k) => sum + corner.distanceTo(corners[k]!) / corners.length, 0);
    }));
    return { pair: `${one.kind} ${other.kind}`, apart };
  })).filter(({ apart }) => apart < 0.03);
  expect(alike).toEqual([]);
});

test("no ride has the same trick for more than a third of its jokes", () => {
  const dull = RIDES.flatMap((ride) => {
    const kinds = [...HIDDEN_GEMS[ride], ODD_TAGS[ride]].flatMap(({ on }) => (on && isJokeThing(on) ? TRICKS[on] : []));
    return [...new Set(kinds)].map((kind) => ({ ride, kind, share: kinds.filter((one) => one === kind).length / kinds.length })).filter(({ share }) => share > 1 / 3);
  });
  expect(dull).toEqual([]);
});

test("where nobody laughs, nothing spins, and everything moves half as far", () => {
  const spins = NAMES.filter((name) => Math.max(...MOMENTS.map((share) => Math.abs(trickOf(JOKE_THINGS[name], { isQuiet: true }).at(share).turn))) > 0.5);
  const [usual, quiet] = [false, true].map((isQuiet) => trickOf(JOKE_THINGS.teapot, { isQuiet }).at(0.45).lean) as [number, number];
  expect({ spins, half: quiet / usual }).toEqual({ spins: [], half: 0.5 });
});

/** A hall full of things that somebody reads and knocks at. */
function shelvesWith(count: number) {
  const records = Array.from({ length: count }, (_, i) => ({ hall: 0, bay: { side: 1, bay: i }, thing: JOKE_THINGS[NAMES[i]!], data: { label: "" }, matrix: new THREE.Matrix4().makeTranslation(2, 1.304, -i) }) as unknown as ThingRecord);
  const hands = { add() {}, remove() {}, held: null, isMoving: () => false } as unknown as Hands;
  const shelves = new Shelves({ scene: new THREE.Scene(), tunnel: { halls: [{ records }], shapesOf: () => [BOX] } as unknown as Tunnel, hands, isQuiet: false });
  shelves.update(0, 1 / 60);
  return { shelves, records, isAway: ({ matrix }: ThingRecord, i: number) => !matrix.equals(new THREE.Matrix4().makeTranslation(2, 1.304, -i)) };
}
test("never do more than two move at once, in whatever order they are read and knocked at, and all come home", () => {
  let most = 0, areHome = true;
  for (let order = 0; order < 200; order++) {
    const { shelves, records, isAway } = shelvesWith(8), random = new Random(`order ${order}`);
    for (let frame = 0; frame < 240; frame++) {
      if (frame < 120 && random.chance(0.15)) shelves.hop(random.pick(records));
      shelves.update(0, 1 / 60);
      most = Math.max(most, records.filter(isAway).length);
    }
    areHome &&= !records.some(isAway);
  }
  expect({ most, areHome }).toEqual({ most: 2, areHome: true });
});
test("a third one waits a moment for its turn, and doesn't come along much later", () => {
  const took = [0.3, 0.9].map((ahead) => {
    const { shelves, records, isAway } = shelvesWith(3);
    const longest = trickOf(records[0]!.thing).seconds;
    shelves.hop(records[0]!);
    shelves.hop(records[1]!);
    for (let i = 0; i < (longest - ahead) * 60; i++) shelves.update(0, 1 / 60);
    shelves.hop(records[2]!);
    let isSeen = false;
    for (let i = 0; i < 120; i++) {
      shelves.update(0, 1 / 60);
      isSeen ||= isAway(records[2]!, 2);
    }
    return isSeen;
  });
  expect(took).toEqual([true, false]);
});

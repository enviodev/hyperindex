import * as THREE from "three";
import { expect, test } from "vitest";
import type { Target } from "../shared/types.ts";
import { HIDDEN_GEMS, ODD_TAGS } from "../src/story/hidden-gems.ts";
import { RIDES } from "../src/together/rides.ts";
import { JOKE_THINGS } from "../src/world/joke-things.ts";
import { JOKE_TOYS, type JokeToy } from "../src/world/joke-toys.ts";
import { poseMatrix, SHELF_TOPS, SHELF_X, TAG, tagBefore } from "../src/world/hall-plan.ts";
import { line } from "../src/world/line.ts";
import { STYLES } from "../src/world/looks.ts";
import { faceLines, hasTwoFaces, TAG_PICTURE } from "../src/world/tag-label.ts";
import { ACT, actAt, isInPicture, type Onlooker, OUT, poseOfTag, REST, restFor, TagSwings } from "../src/world/tag-swing.ts";
import { SHELF_DEEP, SHELF_THICK } from "../src/world/toys.ts";
import type { ThingRecord, Tunnel } from "../src/world/tunnel.ts";
import { SCREENS } from "./model/world.ts";
import { widthOf } from "./model/font-widths.ts";

const GEMS = RIDES.flatMap((ride) => [...HIDDEN_GEMS[ride], ODD_TAGS[ride]].map((gem) => ({ ...gem, ride })));
const inHand = (text: string, size: number) => widthOf(text, `400 ${size}px "Patrick Hand"`);
const [FRAME, SIDES, LEANS] = [1 / 60, [-1, 1] as const, [-0.06, 0, 0.06]];
/** Of the eyes of the driver. */
const EYES = 1.72;
const SHELF_FRONT = SHELF_X - SHELF_DEEP / 2;
/** Every way in which a tag can hang: from a shelf, or below a picture on any of the walls, on both sides, and more or less askew. */
const HOMES = [{ front: SHELF_FRONT, y: SHELF_TOPS[2] - 0.1 }, ...Object.values(STYLES).flatMap(({ wall }) => [0.6, 0.6 + TAG.height].map((below) => ({ front: wall - 0.06, y: 1.72 - below })))]
  .flatMap(({ front, y }) => SIDES.flatMap((side) => LEANS.map((lean) => ({ side, isOnShelf: front === SHELF_FRONT, home: tagBefore(front, side, y, 0, lean).tag }))));

/** How a driver sees it who looks ahead, so many metres before a tag. An upright picture looks a little up, and the other one a little down. */
function cameraAt(metres: number, screen: keyof typeof SCREENS): THREE.PerspectiveCamera {
  const { width, height, isTouched } = SCREENS[screen];
  const camera = new THREE.PerspectiveCamera(isTouched ? 78 : 62, width / height, 0.03, 900);
  camera.position.set(0, EYES, metres);
  camera.rotation.x = isTouched ? 0.06 : -0.09;
  camera.updateMatrixWorld();
  return camera;
}
/** The last place from which all of it is in the picture, once it is out. */
function lastWhole({ side, home }: (typeof HOMES)[number], screen: keyof typeof SCREENS): { metres: number; camera: THREE.PerspectiveCamera; tag: THREE.Matrix4 } {
  for (let metres = 1; ; metres += 0.05) {
    const camera = cameraAt(metres, screen);
    const tag = poseOfTag(home, { side, eye: camera.position, act: { out: 1, lean: 0, over: 1 } }, new THREE.Matrix4());
    if (isInPicture(tag, camera)) return { metres, camera, tag };
  }
}

test("every title and every punchline can be read at a glance on a phone, out on its string and wherever that is whole in the picture", () => {
  line.off();
  const least = Math.min(...HOMES.map((one) => {
    const { camera, tag } = lastWhole(one, "phone");
    const [low, high] = [-0.5, 0.5].map((up) => new THREE.Vector3(0, up * TAG.height, 0).applyMatrix4(tag).project(camera).y) as [number, number];
    return ((high - low) / 2) * SCREENS.phone.height / TAG_PICTURE.height;
  }));
  const pixels = GEMS.flatMap(({ title, under }) => [title, under].map((text) => ({ text, pixels: faceLines(text, inHand).size * least }))).sort((one, other) => one.pixels - other.pixels);
  const squeezed = GEMS.flatMap(({ title, under }) => [title, under]).filter((text) => {
    const { lines, size } = faceLines(text, inHand);
    return lines.some((part) => inHand(part, size) > TAG_PICTURE.width - TAG_PICTURE.edge) || lines.length * size > TAG_PICTURE.height - TAG_PICTURE.edge;
  });
  // 11 is the smallest that small print on a phone is commonly set in.
  expect({ tooSmall: pixels.filter((one) => one.pixels < 11), nineInTen: pixels[Math.ceil(pixels.length / 10)]!.pixels >= 13, squeezed }).toEqual({ tooSmall: [], nineInTen: true, squeezed: [] });
});

/** All of its corners at 60 moments of each second of the act, seen from a wagon that comes along at its fastest, there and home again. */
function* allMoments(): Generator<{ side: -1 | 1; corners: THREE.Vector3[]; isBeforeBoards: boolean }> {
  const into = new THREE.Matrix4();
  for (const { side, home, isOnShelf } of HOMES) for (const starts of [14, 9, 6]) for (const flips of [ACT.out + REST.least, ACT.out + REST.whileSmall]) {
    for (let seconds = 0; seconds < 4; seconds += FRAME) {
      const act = actAt(seconds, flips), back = Math.max(0, seconds - 3.4) / ACT.home;
      poseOfTag(home, { side, eye: new THREE.Vector3(0, EYES, Math.max(1.5, starts - 3 * seconds)), act: { ...act, out: act.out * (1 - back) } }, into);
      yield { side, isBeforeBoards: isOnShelf && act.out === 1 && back === 0, corners: [-1, 1].flatMap((x) => [-1, 1].map((y) => new THREE.Vector3((x * TAG.width) / 2, (y * TAG.height) / 2, 0).applyMatrix4(into))) };
    }
  }
}
test("a tag on its string never comes near the wagon, nor into the shelf behind it", () => {
  let [nearest, inBoards] = [Infinity, 0];
  for (const { side, corners, isBeforeBoards } of allMoments()) {
    nearest = Math.min(nearest, ...corners.map(({ x }) => x * side));
    // On its way it comes from right before the boards. Half a centimetre is what their edges are rounded by.
    if (isBeforeBoards) for (const { x, y } of corners) if (SHELF_TOPS.some((top) => y < top && y > top - SHELF_THICK)) inBoards = Math.max(inBoards, x * side - SHELF_FRONT);
  }
  expect({ nearest: nearest.toFixed(2), isInBoards: inBoards > 0.005 }).toEqual({ nearest: "1.10", isInBoards: false });
});

test("a tag that is out hides at most a tenth of the thing it belongs to", () => {
  const tag = new THREE.Matrix4(), hidden: string[] = [];
  for (const [name, make] of Object.entries(JOKE_TOYS)) for (const side of SIDES) {
    const { scale } = JOKE_THINGS[name as JokeToy], places = make().getAttribute("position");
    const stands = poseMatrix(side * (SHELF_X - 0.06), SHELF_TOPS[2] + 0.004, 0, { turn: (-side * Math.PI) / 2 + side * 0.5, size: scale });
    const { tag: home } = tagBefore(SHELF_FRONT, side, SHELF_TOPS[2] - 0.1, 0, 0);
    for (const metres of [12, 8, 5, 3]) {
      const eye = new THREE.Vector3(0, EYES, metres);
      const toTag = poseOfTag(home, { side, eye, act: { out: 1, lean: 0, over: 0 } }, tag).clone().invert(), from = eye.clone().applyMatrix4(toTag);
      let behind = 0;
      for (let i = 0; i < places.count; i++) {
        const to = new THREE.Vector3().fromBufferAttribute(places, i).applyMatrix4(stands).applyMatrix4(toTag);
        const share = from.z / (from.z - to.z), { x, y } = from.clone().lerp(to, share);
        if (share > 0 && share < 1 && Math.abs(x) < TAG.width / 2 && Math.abs(y) < TAG.height / 2) behind++;
      }
      if (behind > places.count / 10) hidden.push(`${name} from ${metres} m: ${Math.round((behind / places.count) * 100)}%`);
    }
  }
  expect(hidden).toEqual([]);
});

test("a title rests for a second at least before its punchline, which is up within 2.5 s", () => {
  const wrong = GEMS.filter(({ title }) => restFor(title) < 1 || ACT.out + Math.max(REST.whileSmall, restFor(title)) + ACT.flip > 2.5).map(({ title }) => title);
  expect(wrong).toEqual([]);
});

test("there is room in the picture of the tags for both sides of all that can be seen", () => {
  const most = Math.max(...RIDES.map((ride) => {
    const gems = GEMS.filter((gem) => gem.ride === ride);
    // Seven halls behind and seven ahead, for somebody who looks round.
    return Math.max(...gems.map(({ hall }) => gems.filter((other) => other.hall >= hall && other.hall < hall + 15).length)) * 2;
  }));
  expect(most <= 6 * 13).toBe(true);
});

// ---- Who comes out, and when ----

/** Tags before a wagon that goes at 2 m/s. `lamp` says which it is on: the number of one, or none. */
function ride({ seconds, lamp, isBusy = () => false, isClear = () => true, isStill = false, isListening = false, holds = () => null, at = [[1, 13], [-1, 13.2]], isRead = true }: { seconds: number; lamp: (second: number) => number | null; isBusy?: (second: number) => boolean; isClear?: (second: number) => boolean; isStill?: boolean; isListening?: boolean; holds?: (second: number) => number | null; at?: readonly (readonly [-1 | 1, number])[]; isRead?: boolean }) {
  line.off();
  const records = at.map(([side, ahead]) => ({ bay: { side, bay: 1 }, position: new THREE.Vector3(side * 2.6, 1.4, -ahead), tag: tagBefore(SHELF_FRONT, side, 1.2, -ahead, 0).tag, data: { kind: "eth", label: "", tag: { title: "Old laptop. Free!", under: "Look for coins in it first." } } as unknown as Target, face: 0, read: isRead }) as unknown as ThingRecord);
  const homes = records.map(({ tag }) => tag.clone());
  const swings = new TagSwings({ falls: null, showTag() {}, lettersOf: () => (45 / TAG_PICTURE.height) * TAG.height } as unknown as Tunnel);
  const punchlines: { of: number; second: number }[] = [], out: { of: number; second: number }[] = [], shares = new Set<number>();
  let second = 0;
  swings.onPunchline = (record) => punchlines.push({ of: records.indexOf(record), second });
  const missed: { of: number; isInPicture: boolean }[] = [];
  let most = 0, waits: boolean[] = [];
  for (; second < seconds; second += FRAME) {
    const camera = cameraAt(-2 * second, "computer");
    const on = lamp(second), held = holds(second);
    const onlooker: Onlooker = { camera, height: 720, isStill, speed: 2, isListening, isBusy: isBusy(second), leansTo: null, isNarrow: false, isHeldBack: false, isLed: false, turnsToTags: false, holds: held === null ? null : records[held]!, sees: () => isClear(second), lampFrom: (place) => (on !== null && records[on]!.position.z === place.z ? 0 : on !== null && Math.abs(records[on]!.position.x - place.x) < 1.6 ? 0 : 0.6) };
    const before = swings.out;
    swings.onMissed = (record) => missed.push({ of: records.indexOf(record), isInPicture: isInPicture(record.tag, camera) });
    swings.update(FRAME, records, onlooker);
    if (second === 0 && isRead) waits = records.map((record) => swings.letsWait(record));
    if (swings.out && swings.out !== before) out.push({ of: records.indexOf(swings.out), second });
    const sizes = records.map(({ tag }) => tag.getMaxScaleOnAxis());
    for (const size of sizes) shares.add(Math.round(size * 100) / 100);
    most = Math.max(most, sizes.filter((size) => size > OUT.size - 0.01).length);
  }
  return { punchlines, out, most, shares: [...shares], isHome: records.every(({ tag }, i) => tag.equals(homes[i]!)), faces: records.map(({ face }) => face), missed, waits };
}
test("the tag that the lamp is on comes out, waits, turns over once, and goes home exactly with the punchline up", () => {
  const { punchlines, out, isHome, faces } = ride({ seconds: 12, lamp: (second) => (second < 3 ? 0 : null), at: [[1, 12]] });
  expect({ out: out.length, punchlines: punchlines.length, waits: punchlines[0]!.second - out[0]!.second >= ACT.out + 0.8, isHome, faces }).toEqual({ out: 1, punchlines: 1, waits: true, isHome: true, faces: [1] });
});
test("whoever goes on to the next tag has that at once, and the first one still gets to its punchline", () => {
  const { punchlines, out, most, faces } = ride({ seconds: 6, lamp: (second) => (second < 0.4 ? 0 : 1) });
  expect({ out: out.map(({ of }) => of), isPrompt: out[1]!.second < 0.5, punchlines: punchlines.map(({ of }) => of), most: most <= 2, faces }).toEqual({ out: [0, 1], isPrompt: true, punchlines: [0, 1], most: true, faces: [1, 1] });
});
test("what a finger stays on turns over where it hangs, and nothing else comes out meanwhile", () => {
  const { punchlines, shares, out } = ride({ seconds: 2.5, lamp: () => 1, holds: () => 0, at: [[1, 9], [-1, 14]] });
  expect({ punchlines: punchlines.map(({ of }) => of), isSoon: punchlines[0]!.second < 2.2, out: out.map(({ of }) => of), shares }).toEqual({ punchlines: [0], isSoon: true, out: [0], shares: [1] });
});
test("nothing comes out while the hands are full or, unless somebody points at it, while the story is told, and what is out goes home", () => {
  const full = ride({ seconds: 3, lamp: () => 0, isBusy: () => true }), told = ride({ seconds: 3, lamp: () => null, isListening: true }), pointed = ride({ seconds: 3, lamp: () => 0, isListening: true });
  const called = ride({ seconds: 3, lamp: () => 0, isBusy: (second) => second > 1 });
  expect([full.out.length, told.out.length, pointed.out.length, called.isHome]).toEqual([0, 0, 1, true]);
});
test("nothing turns over behind a note on its stick: it waits until the eyes can get past", () => {
  const { out, faces } = ride({ seconds: 5, lamp: () => 0, isClear: (second) => second > 1, at: [[1, 14]] }), never = ride({ seconds: 5, lamp: () => 0, isClear: () => false, at: [[1, 14]] });
  expect({ waits: out[0]!.second > 0.95 && out[0]!.second < 1.5, faces, never: never.out.length }).toEqual({ waits: true, faces: [1], never: 0 });
});
test("for whoever wants less motion it is out or at home and nothing between, and both sides are shown", () => {
  const { shares, punchlines, out, isHome } = ride({ seconds: 12, lamp: (second) => (second < 3 ? 0 : null), isStill: true, at: [[1, 12]] });
  expect({ shares: shares.sort(), waits: punchlines[0]!.second - out[0]!.second >= 0.8, isHome }).toEqual({ shares: [1, OUT.size], waits: true, isHome: true });
});
test("what is only in the light and not read yet does turn, and what is in the dark doesn't", () => {
  expect([ride({ seconds: 5, lamp: () => 0, isRead: false, at: [[1, 12]] }), ride({ seconds: 5, lamp: () => null, isRead: false, at: [[1, 12]] })].map(({ faces }) => faces)).toEqual([[1], [0]]);
});
test("what is read as it goes by isn't waited for, and what is still far away is", () => {
  const waits = [1.5, 12].map((ahead) => ride({ seconds: 0.05, lamp: () => 0, at: [[1, ahead]] }).waits);
  expect(waits).toEqual([[false], [true]]);
});
test("whatever waits for its punchline is told once that it is up or that it is too late, while it can still be seen", () => {
  const hidden = ride({ seconds: 12, lamp: () => 0, isClear: () => false, at: [[1, 20]] }), called = ride({ seconds: 12, lamp: () => 0, isBusy: (second) => second > 2, at: [[1, 20]] }), seen = ride({ seconds: 12, lamp: () => 0, at: [[1, 20]] });
  expect([hidden, called, seen].map(({ waits, punchlines, missed }) => ({ waits, punchlines: punchlines.length, missed }))).toEqual([
    { waits: [true], punchlines: 0, missed: [{ of: 0, isInPicture: true }] },
    { waits: [true], punchlines: 0, missed: [{ of: 0, isInPicture: true }] },
    { waits: [true], punchlines: 1, missed: [] },
  ]);
});
test("what is in a recording has all of its words on one side, and what somebody has written by hand has a punchline", () => {
  const kinds = [{ kind: "eth" }, { kind: "eth", tag: null }, { kind: "eth", tag: { title: "HODL", under: "He meant HOLD." } }, { kind: "envelope" }] satisfies Pick<Target, "tag" | "kind">[];
  expect(kinds.map(hasTwoFaces)).toEqual([false, false, true, false]);
});

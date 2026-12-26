// The street of open shops: its words, whom it names, where it is, what it costs, and that the wagon waits for whoever takes something out of a window.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { FORKS } from "../src/collapse/forks.ts";
import type { GameAudio } from "../src/engine/audio.ts";
import { Input } from "../src/engine/input.ts";
import { type Grip, Hands } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { layoutFor } from "../src/ride/street-hand.ts";
import { type Ware, WARES, openShops, theyDidntAsk } from "../src/ride/street-shops.ts";
import { makeShopTrim, makeShopFront, makeWare, WARE_SIZE } from "../src/ride/street-models.ts";
import { Street, STREET } from "../src/ride/street.ts";
import type { Ride } from "../src/ride/ride.ts";
import { STORY } from "../src/story/script.ts";
import { postOnX } from "../src/toys/post.ts";
import { TOYS } from "../src/toys/toys.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { paperOnly } from "./paper-only.ts";

/** Its card is a part of the page, and there is no page here. */
vi.mock("../src/cards/card-about.ts", () => ({ cardAbout: () => ({ remove() {} }) }));
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const BUDGET = { triangles: 25_000, meshes: 12 };
const ids = (wares: readonly Ware[]) => wares.map(({ id }) => id);

test("a story has at most 35 words, what is typed fits in three lines, and each sentence to share is short, its own, and names nobody", () => {
  const sentences = WARES.flatMap(({ share }) => share);
  const wrong = WARES.flatMap(({ id, card, share, nod }) => [
    ...(card.story.split(" ").length > 35 ? [`${id}: a story of ${card.story.split(" ").length} words`] : []),
    ...(card.really.length > 235 ? [`${id}: ${card.really.length} letters typed`] : []),
    ...share.filter((sentence) => sentence.length >= 100 || /[@#$]|crypto|bitcoin|airdrop|wallet|coin|price|blockchain/i.test(sentence) || (nod.kind === "company" && sentence.includes(nod.official.name))).map((sentence) => `${id}: ${sentence}`),
  ]);
  expect([wrong, sentences.filter((sentence, at) => sentences.indexOf(sentence) !== at)]).toEqual([[], []]);
});

test("every shop names one company, has sources that can be opened, and says that nobody asked for it", () => {
  const isAddress = (source: string) => URL.canParse(source) && new URL(source).protocol === "https:";
  expect(WARES.map((ware) => [ware.id, ware.nod.kind === "company" && ware.nod.official.account, ware.nod.sources.length > 0 && ware.nod.sources.every(isAddress), theyDidntAsk(ware)])).toEqual([
    ["sushi", "@katana", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["judge", "@kleros_io", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["passenger", "@pimlicoHQ", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["pieces", "@blocksquare_io", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["plane", "@aeroxyz", true, "They didn't ask for this, and didn't pay for it."],
    ["owl", "@gnosis_", true, "They didn't ask for this, and didn't pay for it."],
    ["curtain", "@zkPass", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
  ]);
});

test("a ready-made post fits, and its one account is never first", () => {
  const texts = WARES.flatMap((ware) => ware.share.map((_, turn) => new URL(postOnX(ware, "https://example.com/", turn)).searchParams.get("text")!));
  expect(texts.filter((text) => text.length + 24 > 200 || /^\W*@/.test(text) || text.match(/@\w+/g)?.length !== 1)).toEqual([]);
});

test("a shop that is switched off is shut, and two shops are no street", () => {
  const only = (count: number) => ids(openShops(WARES.map((ware, i) => ({ ...ware, isOn: i < count }))));
  expect([ids(openShops()).length, only(3), only(2)]).toEqual([7, ["sushi", "judge", "passenger"], []]);
});

test("in the street there is no job, no temptation, no toy and no odd one, and only one thing is said, in two versions", () => {
  const isThere = (hall: number) => hall >= STREET[0] && hall <= STREET[1];
  const level = JSON.parse(readFileSync(new URL("../public/data/level-head.json", import.meta.url), "utf8")) as LevelData;
  const oddTags = showTheOddOne(level, "head");
  expect({
    jobs: jobsFor("head").filter((make) => ((claims) => claims[0] <= STREET[1] && claims[1] >= STREET[0])(make().claims)).length,
    temptations: Object.values(FORKS).filter((fork) => fork && "ride" in fork && fork.ride === "head" && isThere(fork.hall)),
    lines: STORY.head.ride.filter(({ hall }) => isThere(hall!)).map(({ hall }) => hall),
    toys: TOYS.filter(({ at }) => "ride" in at && at.ride === "head" && isThere(at.hall)),
    odd: "says" in ODD_ONES.head ? level.blocks.flatMap(({ targets }, hall) => (isThere(hall) && targets.some((target) => oddTags.has(target)) ? [hall] : [])) : "signed",
  }).toEqual({ jobs: 0, temptations: [], lines: [STREET[0], STREET[0]], toys: [], odd: [] });
});

test("all of it together is one mesh a ware and keeps to its budget, and every ware stands on its board", async () => {
  const count = ({ geometry }: THREE.Mesh) => (geometry.index ?? geometry.getAttribute("position")).count / 3;
  const wares = await Promise.all(WARES.map(({ id }) => makeWare(id)));
  const [front, trim] = await Promise.all([makeShopFront(), makeShopTrim(WARES.map(({ card }) => ({ name: card.title.toUpperCase(), x: 0, z: 0, turn: 0 })))]);
  const triangles = [...wares, trim].reduce((sum, mesh) => sum + count(mesh), 0) + count(front) * WARES.length;
  const misplaced = wares.flatMap((mesh, i) => {
    const box = new THREE.Box3().setFromObject(mesh);
    const { x, y, z } = box.getSize(new THREE.Vector3());
    return Math.abs(box.min.y) > 0.005 || Math.max(x, z) > WARE_SIZE + 0.05 || y > 0.62 ? [`${WARES[i]!.id} ${[x, y, z, box.min.y].map((side) => side.toFixed(3)).join(" ")}`] : [];
  });
  expect({ isWithin: triangles <= BUDGET.triangles || triangles, meshes: wares.length + 2 <= BUDGET.meshes, misplaced }).toEqual({ isWithin: true, meshes: true, misplaced: [] });
});

test("in the hand the ware and its two tags are all in the picture, and none is on top of another", () => {
  const wrong = [[1280, 720], [1024, 768], [844, 390], [1920, 800], [390, 844], [360, 640], [768, 1024]].flatMap(([width, height]) => {
    const aspect = width! / height!;
    const { ware, tags } = layoutFor(aspect);
    const box = (x: number, y: number, wide: number, high: number) => new THREE.Box2().setFromCenterAndSize(new THREE.Vector2(x, y), new THREE.Vector2(wide, high));
    const boxes = [box(ware.x, ware.y, ware.size, ware.size), ...tags.map((tag) => box(tag.x, tag.y, tag.width, tag.height))];
    const picture = box(0, 0, aspect, 1);
    return boxes.flatMap((one, i) => [...(picture.containsBox(one) ? [] : [`${width}x${height}: ${i} is cut off`]), ...boxes.flatMap((other, k) => (k > i && one.intersectsBox(other) ? [`${width}x${height}: ${i} is on ${k}`] : []))]);
  });
  expect(wrong).toEqual([]);
});

/** A ride with nothing in it, that goes as fast as its brakes let it. */
function emptyRide(reducedMotion: boolean) {
  const silent: unknown = new Proxy({}, { get: () => () => {} });
  const grips: Grip[] = [];
  return {
    grips,
    z: -72, fast: false, isNarrow: false, glanceAt: null, spots: [], scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(62), brakes: new Map<string, number>(), onWhistle: null,
    tunnel: { halls: Array.from({ length: 40 }), walk: () => {}, hallAt: () => null },
    hands: { add: (grip: Grip) => void grips.push(grip), remove: () => {}, find: () => undefined, claimed: null as Grip | null, hovered: null, under: null, breathing: [], letGo() {}, lookAway() {} },
    services: {
      audio: silent, talk: { busy: false }, together: { addressToRead: "a.page", cardLink: () => "https://a.page/" }, save: { data: { cueCard: true } }, gfx: { reducedMotion, camera: { aspect: 1.78 }, focus: 0 },
      input: { usesTouch: false, byTouch: false, finger: { x: 0, y: 0 }, keys: new Set(), held: new Set(), size: { width: 1280, height: 720 }, justPressed: () => false, justReleased: () => false, releaseAll() {} },
    },
  };
}

test.each([false, true])("the wagon waits while something is out of its window, goes on when it is back, and is out of the street before the next line is said (less motion: %s)", async (reducedMotion) => {
  const ride = emptyRide(reducedMotion);
  const street = (await Street.load())!;
  const asRide = ride as unknown as Ride;
  street.start(asRide);
  const ware = ride.scene.children[0]!.children[2 + 2]!;
  const poses = new Set<string>();
  const goesOn = (seconds: number) => {
    const from = ride.z;
    for (let t = 0; t < seconds; t += 0.05) {
      ride.camera.position.set(0, 1.72, ride.z + 0.55);
      ride.z -= 6.4 * Math.min(1, ...ride.brakes.values()) * 0.05;
      street.update(asRide, 0.05);
      poses.add([...ware.position.toArray(), ...ware.scale.toArray(), ...ware.quaternion.toArray()].map((value) => value.toFixed(3)).join());
    }
    return Math.abs(ride.z - from) > 0.02;
  };
  const seen: Record<string, unknown> = {};
  while (ware.position.z < ride.z - 2) goesOn(0.05);
  seen.doesItsTrick = poses.size > 10;
  const home = ware.position.clone();
  ride.hands.claimed = ride.grips.find(({ id }) => id === "shop-passenger")!;
  goesOn(0.05);
  ride.hands.claimed = null;
  goesOn(1);
  seen.goesOnWithIt = goesOn(1);
  seen.takesEscape = [street.putBack(), goesOn(1.2), street.putBack()].map((one, i) => (i === 1 ? "went home" : one));
  seen.isBack = ware.position.distanceTo(home) < 0.3;
  seen.goesOnAfter = goesOn(1);
  while (ride.brakes.size > 0) goesOn(0.05);
  seen.isClear = -ride.z / HALL_LENGTH < STREET[1] + 1;
  street.dispose();
  expect({ ...seen, left: ride.scene.children.length }).toEqual({ doesItsTrick: !reducedMotion, goesOnWithIt: false, takesEscape: [true, "went home", false], isBack: true, goesOnAfter: true, isClear: true, left: 0 });
});

test.each([
  { how: "a click", pointerType: "mouse", heldFor: 0.1, across: 0, isTaken: true },
  { how: "a tap", pointerType: "touch", heldFor: 0.1, across: 0, isTaken: true },
  { how: "a finger that points the lamp", pointerType: "touch", heldFor: 0.8, across: 60, isTaken: false },
])("$how on a window: something is taken is $isTaken", async ({ pointerType, heldFor, across, isTaken }) => {
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const size = { width: 1280, height: 720 };
  const canvas = Object.assign(new EventTarget(), { clientWidth: size.width, clientHeight: size.height, setPointerCapture: () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, ...size }) });
  const input = new Input(canvas as unknown as HTMLCanvasElement);
  const stub = emptyRide(false);
  const camera = new THREE.PerspectiveCamera(62, size.width / size.height, 0.03, 900);
  const hands = new Hands({ scene: stub.scene, camera, input, audio: new Proxy({}, { get: () => () => {} }) as GameAudio });
  const ride = { ...stub, hands, z: -80, services: { ...stub.services, input } };
  const street = (await Street.load())!;
  street.start(ride as unknown as Ride);
  const ware = ride.scene.children.at(-1)!.children[2 + 1]!;
  const step = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.05) {
      ride.camera.position.set(0, 1.72, ride.z + 0.55);
      ride.camera.updateMatrixWorld();
      line.seeThrough(ride.camera, camera);
      ride.scene.updateMatrixWorld(true);
      hands.choose();
      hands.update(0.05);
      street.update(ride as unknown as Ride, 0.05);
      input.endFrame();
    }
  };
  ride.z = ware.position.z + 3.5;
  step(0.1);
  const { x, y } = line.toWorld(ware.position.clone().add(new THREE.Vector3(0, 0.45, 0))).project(camera);
  const point = (type: string, dx = 0) => canvas.dispatchEvent(Object.assign(new Event(type), { isPrimary: true, pointerId: 1, pointerType, button: 0, clientX: ((x + 1) / 2) * size.width + dx, clientY: ((1 - y) / 2) * size.height }));
  point("pointerdown");
  step(heldFor / 2);
  point("pointermove", across);
  step(heldFor / 2);
  point("pointerup", across);
  step(0.3);
  const wasTaken = street.putBack();
  street.dispose();
  expect(wasTaken).toBe(isTaken);
});

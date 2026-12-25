// The goods train that comes the other way: its words, whom it names, where it goes, what it costs, and that both trains wait for whoever looks at a load.
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LevelData } from "../shared/types.ts";
import { CARD_SIZES } from "../src/collapse/draw-card.ts";
import { FORKS } from "../src/collapse/forks.ts";
import type { GameAudio } from "../src/engine/audio.ts";
import { Input } from "../src/engine/input.ts";
import { type Grip, Hands } from "../src/play/hands.ts";
import { jobsFor } from "../src/play/jobs/index.ts";
import { ODD_ONES, showTheOddOne } from "../src/ride/odd-one.ts";
import { layoutFor } from "../src/ride/other-train-hand.ts";
import { type Load, LOADS, loadsOnTheTrain, theyDidntAsk } from "../src/ride/other-train-loads.ts";
import { LOAD_SIZE, makeDriver, makeEngine, makeLoad, makeTrack, makeWagon } from "../src/ride/other-train-models.ts";
import { LINE_LENGTH, OTHER_LINE, OtherTrain } from "../src/ride/other-train.ts";
import type { Ride } from "../src/ride/ride.ts";
import { STORY } from "../src/story/script.ts";
import { waitsForYes } from "../src/toys/plaything.ts";
import { postOnX } from "../src/toys/post.ts";
import { TOYS } from "../src/toys/toys.ts";
import { HALL_LENGTH } from "../src/world/hall-light.ts";
import { line } from "../src/world/line.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const BUDGET = { triangles: 25_000, meshes: 12 };
const ids = (loads: readonly Load[]) => loads.map(({ id }) => id);

test("a story has at most 35 words, what is typed fits in three lines, and each sentence to share is short, its own, and names nobody", () => {
  const sentences = LOADS.flatMap(({ share }) => share);
  const wrong = LOADS.flatMap(({ id, card, share, nod }) => [
    ...(card.story.split(" ").length > 35 ? [`${id}: a story of ${card.story.split(" ").length} words`] : []),
    ...(card.really.length > 235 ? [`${id}: ${card.really.length} letters typed`] : []),
    ...share.filter((sentence) => sentence.length >= 100 || /[@#$]|crypto|bitcoin|airdrop|wallet|coin|price|blockchain/i.test(sentence) || (nod.kind === "company" && sentence.includes(nod.official.name))).map((sentence) => `${id}: ${sentence}`),
  ]);
  expect([wrong, sentences.filter((sentence, at) => sentences.indexOf(sentence) !== at)]).toEqual([[], []]);
});

test("every load names one company, waits for its yes, has sources that can be opened, and says that nobody asked for it", () => {
  const isAddress = (source: string) => URL.canParse(source) && new URL(source).protocol === "https:";
  expect(LOADS.map((load) => [load.id, waitsForYes(load), load.nod.kind === "company" && load.nod.official.account, load.nod.sources.length > 0 && load.nod.sources.every(isAddress), theyDidntAsk(load)])).toEqual([
    ["sushi", true, "@katana", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["judge", true, "@kleros_io", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["passenger", true, "@pimlicoHQ", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["pieces", true, "@blocksquare_io", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
    ["plane", true, "@aeroxyz", true, "They didn't ask for this, and didn't pay for it."],
    ["owl", true, "@gnosis_", true, "They didn't ask for this, and didn't pay for it."],
    ["curtain", true, "@zkPass", true, "They use Envio. They didn't ask for this, and didn't pay for it."],
  ]);
});

test("a ready-made post fits, and its one account is never first", () => {
  const texts = LOADS.flatMap((load) => load.share.map((_, turn) => new URL(postOnX(load, "https://example.com/", turn)).searchParams.get("text")!));
  expect(texts.filter((text) => text.length + 24 > 200 || /^\W*@/.test(text) || text.match(/@\w+/g)?.length !== 1)).toEqual([]);
});

test("a load that is switched off is left at home, and two wagons are no train", () => {
  const only = (count: number) => ids(loadsOnTheTrain(LOADS.map((load, i) => ({ ...load, isOn: i < count }))));
  expect([ids(loadsOnTheTrain()).length, only(3), only(2)]).toEqual([7, ["sushi", "judge", "passenger"], []]);
});

test("where it passes there is no job, no temptation, no line, no toy and no odd one", () => {
  const isThere = (hall: number) => hall >= OTHER_LINE[0] && hall <= OTHER_LINE[1];
  const level = JSON.parse(readFileSync(new URL("../public/data/level-head.json", import.meta.url), "utf8")) as LevelData;
  const oddTags = showTheOddOne(level, "head");
  expect({
    jobs: jobsFor("head").filter((make) => ((claims) => claims[0] <= OTHER_LINE[1] && claims[1] >= OTHER_LINE[0])(make().claims)).length,
    temptations: Object.values(FORKS).filter((fork) => fork && "ride" in fork && fork.ride === "head" && isThere(fork.hall)),
    lines: STORY.head.ride.filter(({ hall }) => isThere(hall!)),
    toys: TOYS.filter(({ at }) => "ride" in at && at.ride === "head" && isThere(at.hall)),
    odd: "says" in ODD_ONES.head ? level.blocks.flatMap(({ targets }, hall) => (isThere(hall) && targets.some((target) => oddTags.has(target)) ? [hall] : [])) : "signed",
  }).toEqual({ jobs: 0, temptations: [], lines: [], toys: [], odd: [] });
});

test("all of it together is one mesh a load and keeps to its budget, and every load stands on its wagon", async () => {
  const count = ({ geometry }: THREE.Mesh) => (geometry.index ?? geometry.getAttribute("position")).count / 3;
  const loads = await Promise.all(LOADS.map(({ id }) => makeLoad(id)));
  const [wagon, ...others] = await Promise.all([makeWagon(), makeEngine(), makeDriver(), makeTrack(LINE_LENGTH)]);
  const triangles = [...loads, ...others].reduce((sum, mesh) => sum + count(mesh), 0) + count(wagon) * LOADS.length;
  const misplaced = loads.flatMap((mesh, i) => {
    const box = new THREE.Box3().setFromObject(mesh);
    const { x, y, z } = box.getSize(new THREE.Vector3());
    return Math.abs(box.min.y) > 0.005 || Math.max(x, z) > LOAD_SIZE + 0.05 || y > 0.62 ? [`${LOADS[i]!.id} ${[x, y, z, box.min.y].map((side) => side.toFixed(3)).join(" ")}`] : [];
  });
  expect({ isWithin: triangles <= BUDGET.triangles || triangles, meshes: loads.length + others.length + 1 <= BUDGET.meshes, misplaced }).toEqual({ isWithin: true, meshes: true, misplaced: [] });
});

test("in the hand the card, its tags and the load are all in the picture, and none is on top of another", () => {
  const wrong = [[1280, 720], [1024, 768], [844, 390], [1920, 800], [390, 844], [360, 640], [768, 1024]].flatMap(([width, height]) => {
    const aspect = width! / height!;
    const { shape, card, load, tags } = layoutFor(aspect);
    const box = (x: number, y: number, wide: number, high: number) => new THREE.Box2().setFromCenterAndSize(new THREE.Vector2(x, y), new THREE.Vector2(wide, high));
    const boxes = [box(card.x, card.y, card.width, (card.width * CARD_SIZES[shape].height) / CARD_SIZES[shape].width), box(load.x, load.y, load.size, load.size), ...tags.map((tag) => box(card.x + tag.x * card.width, card.y + tag.y * card.width, tag.width * card.width, tag.height * card.width))];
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
    z: -88, fast: false, isNarrow: false, glanceAt: null, spots: [], scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(62), brakes: new Map<string, number>(), onWhistle: null,
    tunnel: { halls: Array.from({ length: 40 }), walk: () => {}, hallAt: () => null },
    hands: { add: (grip: Grip) => void grips.push(grip), remove: () => {}, find: () => undefined, claimed: null as Grip | null, hovered: null, under: null, breathing: [] },
    services: {
      audio: silent, talk: { busy: false }, save: { data: { cueCard: true } }, gfx: { reducedMotion, camera: { aspect: 1.78 }, focus: 0 },
      input: { usesTouch: false, byTouch: false, finger: { x: 0, y: 0 }, keys: new Set(), held: new Set(), size: { width: 1280, height: 720 }, justPressed: () => false },
    },
  };
}

test.each([false, true])("both trains wait while something is taken off, go on when it is back, and are clear of each other before the next line is said (less motion: %s)", async (reducedMotion) => {
  const ride = emptyRide(reducedMotion);
  const train = (await OtherTrain.load())!;
  const asRide = ride as unknown as Ride;
  train.start(asRide);
  const engine = ride.scene.children[0]!.children[1]!;
  const load = ride.scene.children[0]!.children[4 + 2]!;
  const wait = (seconds: number) => {
    const from = [ride.z, engine.position.z];
    for (let t = 0; t < seconds; t += 0.05) {
      ride.camera.position.set(0, 1.72, ride.z + 0.55);
      ride.z -= 6.4 * Math.min(1, ...ride.brakes.values()) * 0.05;
      train.update(asRide, 0.05);
    }
    return [ride.z, engine.position.z].map((z, i) => Math.abs(z - from[i]!) > 0.02);
  };
  const seen: Record<string, unknown> = {};
  while (load.position.z < ride.z - 2) wait(0.05);
  ride.hands.claimed = ride.grips.find(({ id }) => id === "load-passenger")!;
  wait(0.05);
  ride.hands.claimed = null;
  wait(1);
  seen.held = wait(1);
  seen.takesEscape = [train.putBack(), wait(1.2), train.putBack()].map((one) => (Array.isArray(one) ? "went home" : one));
  seen.after = wait(1);
  seen.stands = load.position.distanceTo(engine.position) < 3 * 1.5 + 1;
  while (ride.brakes.size > 0) wait(0.05);
  seen.isClear = -ride.z / HALL_LENGTH < 11;
  train.dispose();
  expect(seen).toEqual({ held: [false, false], takesEscape: [true, "went home", false], after: [true, !reducedMotion], stands: true, isClear: true });
});

test.each([
  { how: "a click", pointerType: "mouse", heldFor: 0.1, across: 0, isTaken: true },
  { how: "a tap", pointerType: "touch", heldFor: 0.1, across: 0, isTaken: true },
  { how: "a finger that points the lamp", pointerType: "touch", heldFor: 0.8, across: 60, isTaken: false },
])("$how on a load: taken off is $isTaken", async ({ pointerType, heldFor, across, isTaken }) => {
  vi.stubGlobal("addEventListener", () => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const size = { width: 1280, height: 720 };
  const canvas = Object.assign(new EventTarget(), { clientWidth: size.width, clientHeight: size.height, setPointerCapture: () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, ...size }) });
  const input = new Input(canvas as unknown as HTMLCanvasElement);
  const stub = emptyRide(false);
  const camera = new THREE.PerspectiveCamera(62, size.width / size.height, 0.03, 900);
  const hands = new Hands({ scene: stub.scene, camera, input, audio: new Proxy({}, { get: () => () => {} }) as GameAudio });
  const ride = { ...stub, hands, z: -114, services: { ...stub.services, input } };
  const train = (await OtherTrain.load())!;
  train.start(ride as unknown as Ride);
  const load = ride.scene.children.at(-1)!.children[4 + 1]!;
  const step = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.05) {
      ride.camera.position.set(0, 1.72, ride.z + 0.55);
      ride.camera.updateMatrixWorld();
      line.seeThrough(ride.camera, camera);
      ride.scene.updateMatrixWorld(true);
      hands.update(0.05);
      train.update(ride as unknown as Ride, 0.05);
      input.endFrame();
    }
  };
  while (load.position.z < ride.z - 3) step(0.05);
  const { x, y } = line.toWorld(load.position.clone().add(new THREE.Vector3(0, 0.25, 0))).project(camera);
  const point = (type: string, dx = 0) => canvas.dispatchEvent(Object.assign(new Event(type), { isPrimary: true, pointerId: 1, pointerType, button: 0, clientX: ((x + 1) / 2) * size.width + dx, clientY: ((1 - y) / 2) * size.height }));
  point("pointerdown");
  step(heldFor / 2);
  point("pointermove", across);
  step(heldFor / 2);
  point("pointerup", across);
  step(0.3);
  const wasTaken = train.putBack();
  train.dispose();
  expect(wasTaken).toBe(isTaken);
});

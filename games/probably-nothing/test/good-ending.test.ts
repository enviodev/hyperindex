// The end of all of it: everything comes down but one thing, as often as anybody likes, and it is over when they say so.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Grip } from "../src/play/hands.ts";
import { PEOPLE } from "../src/ride/den-people.ts";
import { goOf, shotAt } from "../src/ride/good-ending/film.ts";
import { KnockItDown } from "../src/ride/good-ending/knock-it-down.ts";
import { BLOCK, BLOCKS, placeBlock, TOWERS } from "../src/ride/good-ending/nine-towers.ts";
import { TorchGoesOver } from "../src/ride/good-ending/torch-goes-over.ts";
import type { Ride } from "../src/ride/ride.ts";
import { MORNING } from "../src/story/script.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const DT = 1 / 10;
/** Where a wagon has its driver, in the metres of the den. */
const EYE = new THREE.Vector3(0, 1.72, -13.45);

test("in every go all nine stand, then none does, and no block comes near whoever watches or whoever built it", () => {
  const thrown = (at: number) => ({ at, from: new THREE.Matrix4().makeTranslation(0, 1.2, -17) });
  const at = new THREE.Vector3();
  const seen = [1, 2, 3, 4].map((number) => {
    const go = goOf(number);
    const placed = (now: number) => BLOCKS.map((block) => at.setFromMatrixPosition(placeBlock(block, now, thrown(go.opens), go.knocks[block.tower]!, new THREE.Matrix4())).clone());
    const standing = (now: number) => new Set(placed(now).flatMap((place, i) => (place.distanceTo(BLOCKS[i]!.stands) < 0.01 ? [BLOCKS[i]!.tower] : []))).size;
    let [nearestEye, nearestChild] = [Infinity, Infinity];
    for (let now = go.standsAgain; now < go.ends; now += 1 / 30) {
      const { x, z } = shotAt(go, now);
      for (const place of placed(now)) {
        nearestEye = Math.min(nearestEye, place.distanceTo(EYE));
        nearestChild = Math.min(nearestChild, Math.hypot(place.x - x, place.z - z));
      }
    }
    return { before: standing(go.standsAgain), after: standing(go.stands), isClearOfEye: nearestEye > 2, isClearOfChild: nearestChild > 0.4 };
  });
  expect(seen).toEqual(seen.map(() => ({ before: 9, after: 0, isClearOfEye: true, isClearOfChild: true })));
});

test("nobody sits where a tower is going to stand", () => {
  const tooNear = PEOPLE.flatMap(({ at: [x, , z] }, i) => TOWERS.filter(([tx, tz]) => Math.hypot(tx - x, tz - z) < BLOCK + 0.3).map((tower) => [i, tower]));
  expect(tooNear).toEqual([]);
});

interface Player {
  /** Seconds after the ball begins to wait that they let go of it, one for each go. */
  letsGo?: readonly number[];
  lever?: number;
  reducedMotion?: boolean;
}
/** What somebody hears and does, until it is over. */
async function played({ letsGo = [], lever = Infinity, reducedMotion = false }: Player) {
  const smash = await KnockItDown.load(["tin"]);
  const said: string[] = [];
  const grips: Grip[] = [];
  const row = new THREE.Group();
  const audio = new Proxy({}, { get: () => () => {} });
  let mostLean = 0;
  const talk = { busy: false, say: async (lines: readonly (readonly [string, string])[]) => void said.push(...lines.map(([, text]) => text)) };
  const ride = { scene: new THREE.Scene(), hands: { add: (grip: Grip) => grips.push(grip), breathing: [] as Grip[] }, onLever: null as (() => void) | null, glanceAt: null, services: { audio, talk, input: { justPressed: () => false }, gfx: { reducedMotion, fadeTo: async () => {} } } };
  smash.addTo(ride as unknown as Ride, 0, { row, aside: () => {}, duck: new THREE.Group(), leaves: () => {} });
  let isOver = false;
  void smash.play(ride as unknown as Ride, true).then(() => (isOver = true));
  const [ball] = grips as [Extract<Grip, { verb: "press" }>];
  let [seconds, goes, waited] = [0, 0, 0];
  for (; !isOver && seconds < 300; seconds += DT) {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    if (seconds >= lever) ride.onLever?.();
    waited = ball.enabled ? waited + DT : 0;
    if (ball.enabled && waited >= (letsGo[goes] ?? Infinity)) {
      ball.onPress();
      goes++;
    }
    smash.update(ride as unknown as Ride, DT);
    mostLean = Math.max(mostLean, Math.abs(row.rotation.z));
  }
  smash.dispose();
  return { said, goes, seconds: Math.round(seconds), hasLeant: mostLean > 0.05, stands: row.rotation.z === 0 };
}
const [wait, sock, little, ball, again] = (["wait", "sock", "little", "ball", "again"] as const).map((id) => MORNING.smash[id][0]![1]) as [string, string, string, string, string];
const FIRST = [wait, sock, little, ball, again];

test("it comes down as often as somebody lets go of the ball, the row of boxes stands up again each time, and doing nothing or pulling the lever ends it", async () => {
  const [never, once, twice, atOnce, inTheMiddle, still] = [await played({}), await played({ letsGo: [1] }), await played({ letsGo: [1, 1] }), await played({ lever: 0 }), await played({ lever: 9 }), await played({ letsGo: [1], reducedMotion: true })];
  expect({ never, once, twice, atOnce, inTheMiddle, still }).toEqual({
    never: { said: FIRST, goes: 0, seconds: 35, hasLeant: true, stands: true },
    once: { said: FIRST, goes: 1, seconds: 42, hasLeant: true, stands: true },
    twice: { said: [...FIRST, again], goes: 2, seconds: 58, hasLeant: true, stands: true },
    atOnce: { said: [wait], goes: 0, seconds: 0, hasLeant: false, stands: true },
    inTheMiddle: { said: [wait, sock, little], goes: 0, seconds: 9, hasLeant: false, stands: true },
    still: { said: FIRST, goes: 1, seconds: 21, hasLeant: false, stands: true },
  });
}, 240_000);

/** What is said once a hand is held out, and whether the light is in it by then. */
async function handedOver({ gives, lever = Infinity }: { gives: boolean; lever?: number }) {
  vi.useFakeTimers();
  const torch = await TorchGoesOver.load(false);
  const said: string[] = [];
  const grips: Extract<Grip, { verb: "press" }>[] = [];
  let share = 0;
  const cart = { aimsAt: null, handTo: (_: THREE.Object3D, part: number) => void (share = part), wagon: { body: new THREE.Group(), lamp: new THREE.Group() } };
  const talk = { hush: () => {}, say: async (lines: readonly (readonly [string, string])[]) => void said.push(...lines.map(([, text]) => text)) };
  const audio = new Proxy({}, { get: () => () => {} });
  const ride = { scene: new THREE.Scene(), cart, hands: { add: (grip: (typeof grips)[number]) => grips.push(grip), breathing: [] as Grip[] }, onLever: null as (() => void) | null, glanceAt: null, services: { audio, talk } };
  torch.addTo(ride as unknown as Ride, 0);
  let [isOver, seconds] = [false, 0];
  void torch.play(ride as unknown as Ride).then(() => (isOver = true));
  for (; !isOver && seconds < 100; seconds += DT) {
    if (seconds >= lever) ride.onLever?.();
    if (gives && grips[0]!.enabled) grips[0]!.onPress();
    torch.update(ride as unknown as Ride, DT);
    await vi.advanceTimersByTimeAsync(DT * 1000);
  }
  torch.dispose();
  vi.useRealTimers();
  return { said, share, seconds: Math.round(seconds), isLeftAlone: ride.onLever === null && ride.hands.breathing.length === 0 && !grips[0]!.enabled };
}
test("somebody tall takes the torch, or has one on their phone, and the last words are the same", async () => {
  const text = (id: keyof typeof MORNING.torch) => MORNING.torch[id].map(([, line]) => line);
  expect({ given: await handedOver({ gives: true }), kept: await handedOver({ gives: false }), lever: await handedOver({ gives: false, lever: 4 }) }).toEqual({
    given: { said: [...text("came"), ...text("duck"), ...text("last")], share: 1, seconds: 7, isLeftAlone: true },
    kept: { said: [...text("came"), ...text("keep"), ...text("last")], share: 0, seconds: 13, isLeftAlone: true },
    lever: { said: [...text("came")], share: 0, seconds: 4, isLeftAlone: true },
  });
});

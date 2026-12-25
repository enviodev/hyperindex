// The end of all of it: everything comes down but one thing, as often as anybody likes, and it is over when they say so.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Grip } from "../src/play/hands.ts";
import { PEOPLE } from "../src/ride/den-people.ts";
import { goOf, shotAt } from "../src/ride/good-ending/film.ts";
import { KnockItDown } from "../src/ride/good-ending/knock-it-down.ts";
import { BLOCK, BLOCKS, placeBlock, TOWERS } from "../src/ride/good-ending/nine-towers.ts";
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
    twice: { said: [...FIRST, again], goes: 2, seconds: 59, hasLeant: true, stands: true },
    atOnce: { said: [wait], goes: 0, seconds: 0, hasLeant: false, stands: true },
    inTheMiddle: { said: [wait, sock, little], goes: 0, seconds: 9, hasLeant: false, stands: true },
    still: { said: FIRST, goes: 1, seconds: 21, hasLeant: false, stands: true },
  });
}, 60_000);

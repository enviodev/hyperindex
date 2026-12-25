// After the tin the room stands again, and a hand puts the radio back where it belongs.
import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PUT_STRAIGHT, PutStraight } from "../src/cabin/put-straight.ts";
import type { GameAudio } from "../src/engine/audio.ts";
import { paperOnly } from "./paper-only.ts";

beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

const DT = 1 / 30;
const HOME = { at: [-0.74, 0.912, -1.04], turn: 0.72 } as const;
async function played(reducedMotion: boolean) {
  const scene = new THREE.Scene();
  const gm9 = new THREE.Group();
  gm9.position.set(...HOME.at);
  gm9.rotation.y = HOME.turn;
  scene.add(gm9);
  const heard: string[] = [];
  const faded: number[] = [];
  const audio = new Proxy({}, { get: (_, sound) => () => heard.push(String(sound)) }) as GameAudio;
  const straight = await PutStraight.load({ scene, gm9, audio, gfx: { reducedMotion, fadeTo: async (shown: number) => void faded.push(shown) } });
  const hand = scene.children.find((child) => child !== gm9)!;
  let tellsWhenOver = false;
  void straight.whenOver().then(() => (tellsWhenOver = true));
  const places = new Set<string>();
  let lowest = Infinity;
  // The first picture is the beginning.
  let seconds = -DT;
  for (; !straight.isOver; seconds += DT) {
    // Whoever else moves him has had their turn before.
    gm9.position.set(...HOME.at);
    straight.update(DT);
    places.add(hand.position.toArray().join());
    lowest = Math.min(lowest, gm9.position.y);
  }
  await Promise.resolve();
  return { heard, faded, handIsGone: !hand.visible, handMoves: places.size > 2, sinksIntoTin: lowest < HOME.at[1] - 1e-9, home: [...gm9.position.toArray(), gm9.rotation.y, gm9.rotation.z].map((n) => Number(n.toFixed(6))), tellsWhenOver, seconds: Math.round(seconds * 10) / 10 };
}
const AT_HOME = { handIsGone: true, sinksIntoTin: false, home: [...HOME.at, HOME.turn, 0], tellsWhenOver: true, seconds: PUT_STRAIGHT.over };

test("a hand sets the radio down askew, pushes it straight and goes", async () => {
  expect(await played(false)).toEqual({ ...AT_HOME, heard: ["humThroughWall", "tock", "squeak", "creak"], faded: [], handMoves: true });
});

test("without any motion the hand only stands there, and fades away", async () => {
  expect(await played(true)).toEqual({ ...AT_HOME, heard: ["humThroughWall", "tock"], faded: [0, 1], handMoves: false });
});

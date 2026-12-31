// A duck that is hit rocks, or lies on her side for a moment, and then she is back where the story has her.
import * as THREE from "three";
import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import { NECK } from "../src/life/bodies.ts";
import { duckSkin } from "../src/life/ducks.ts";
import { DUCKS } from "../src/ride/sights/scene.ts";
import { pushOf, SECONDS, squashAt, TIPS_FROM, tumbleAt, WAYS } from "../src/life/tumble.ts";
import { loadPeople } from "../src/ride/sights/index.ts";
import { TouchedDucks } from "../src/ride/touched-ducks.ts";

const round = (value: number) => Math.round(value * 1e6) / 1e6 + 0;

test("after any hit she stands as before within 1.52 s of a fall and 2.4 s of a push, and at the same second she stands alike at every picture rate", () => {
  const random = new Random(3);
  const wrong: string[] = [];
  let falls = 0;
  for (let i = 0; i < 200; i++) {
    const size = random.range(0.84, 1.85);
    const push = pushOf({ towards: random.range(-Math.PI, Math.PI), speed: random.range(0, 8), high: random.next(), size, room: { rocks: [TIPS_FROM], free: WAYS } });
    falls += Number(push.falls);
    const over = push.falls ? SECONDS.fall : SECONDS.rock;
    const seen = [30, 60, 144].map((rate) => {
      const poses: string[] = [];
      let furthest = 0;
      for (let picture = 0; picture <= rate * 3; picture++) {
        const { angle, squash, shakes } = tumbleAt(push, picture / rate);
        furthest = Math.max(furthest, Math.abs(angle));
        if (picture / rate >= over && (angle || squash || shakes)) wrong.push(`${i}: not back after ${picture / rate} s`);
        if (picture % (rate / 6) === 0) poses.push([angle, squash, shakes].map(round).join());
      }
      // However slow the pictures are, she never rocks further than she can come back from.
      if (furthest > (push.falls ? 1.35 : TIPS_FROM) + 1e-6) wrong.push(`${i}: ${furthest} rad`);
      return poses.join(" ");
    });
    if (new Set(seen).size > 1) wrong.push(`${i}: another pose at another rate`);
  }
  expect({ wrong, areBoth: falls > 40 && falls < 160, seconds: [round(SECONDS.fall), SECONDS.rock] }).toEqual({ wrong: [], areBoth: true, seconds: [1.52, 2.4] });
});
test("for whoever wants less motion the top of the largest duck goes no more than 2 cm from one picture to the next, at thirty a second", () => {
  const top = 1.85 * Math.max(...duckSkin(NECK, [0, 0, 0]).map(({ y }) => y));
  const ways = Array.from({ length: 300 }, (_, i) => Math.abs(squashAt(i / 300 + 1 / 30) - squashAt(i / 300)) * top);
  expect({ isFelt: Math.max(...ways) > 0.01, isCalm: Math.max(...ways) <= 0.02 }).toEqual({ isFelt: true, isCalm: true });
});
test("a ball at 3 m/s on the head of a duck a metre tall makes her rock, at 4 m/s she falls to the nearest side that is free, and where none is she rocks as far as she has room", () => {
  const hit = (speed: number, most: number, free: readonly number[]) => {
    const push = pushOf({ towards: 0.3, speed, high: 0.75, size: 1, room: { rocks: [most], free } });
    const angles = Array.from({ length: 240 }, (_, i) => tumbleAt(push, i / 100).angle);
    return [push.falls, Number(push.towards.toFixed(2)), Number(Math.max(...angles).toFixed(1))];
  };
  expect([hit(3, TIPS_FROM, WAYS), hit(4, TIPS_FROM, WAYS), hit(4, TIPS_FROM, [WAYS[4]!, WAYS[2]!]), hit(8, 0.15, [])]).toEqual([[false, 0.3, 0.6], [true, 0, 1.4], [true, 1.57, 1.4], [false, 0.3, 0.1]]);
});

/** What is done to the second duck of the second scene for three seconds, while another scene goes and a third one comes. She is hit once more while she is down. */
async function hitIn(isStill: boolean): Promise<{ who: string[]; hasFallen: boolean; ends: string; squeaks: number; squashed: number; seconds: number }> {
  const people = await loadPeople("genesis", "low");
  let squeaks = 0;
  const ducks = new TouchedDucks({ z: 5, scene: new THREE.Scene(), people, isStill, audio: { squeak: () => void squeaks++ }, answer() {}, hands: { add() {}, remove() {} } });
  const draw = (scenes: readonly string[]) => {
    people.begin();
    for (const [i, scene] of scenes.entries()) {
      people.enter(scene);
      for (const x of [-1, 1]) people.draw({ x, z: -i, size: 1, color: DUCKS.hodler });
    }
    people.end();
    ducks.update(1 / 60);
  };
  draw(["1 right", "2 left"]);
  const hit = { room: { rocks: [TIPS_FROM], free: WAYS }, at: new THREE.Vector3(1, 0.7, -1), velocity: new THREE.Vector3(8, 0, 0) };
  ducks.touch(3, hit);
  // Off her head and off her body, which is one hit.
  ducks.touch(3, hit);
  const who = new Set<string>();
  let [leans, squashed, seconds] = [0, 0, 0];
  const poseOf = (key: string) => people.layer.of(key);
  for (let picture = 1; picture <= 180; picture++) {
    if (picture === 30) ducks.touch(1, hit);
    draw(picture < 20 ? ["1 right", "2 left"] : picture < 40 ? ["2 left"] : ["2 left", "3 right"]);
    for (const { key } of people.drawn) {
      const { topple, toppleAside, stretch } = poseOf(key);
      const leansBy = Math.hypot(topple, toppleAside);
      if (leansBy < 1e-6 && Math.abs(stretch) < 1e-6) continue;
      who.add(key);
      leans = Math.max(leans, leansBy);
      squashed = Math.min(squashed, stretch);
      seconds = picture / 60;
    }
  }
  const { topple, toppleAside, stretch, looks } = poseOf("2 left 1");
  ducks.dispose();
  return { who: [...who], hasFallen: leans > TIPS_FROM, ends: [topple, toppleAside, stretch, looks].map((value) => round(value)).join(), squeaks, squashed: Number(squashed.toFixed(2)), seconds: Math.ceil(seconds * 10) / 10 };
}
test("whoever falls is the one who was hit, whichever scenes come and go, and with less motion she is squashed once and stays on her feet", async () => {
  const [usual, still] = [await hitIn(false), await hitIn(true)];
  expect({ usual: { ...usual, seconds: usual.seconds <= SECONDS.fall + 0.35, squashed: usual.squashed < -0.1 }, still }).toEqual({
    usual: { who: ["2 left 1"], hasFallen: true, ends: "0,0,0,0", squeaks: 3, squashed: true, seconds: true },
    still: { who: ["2 left 1"], hasFallen: false, ends: "0,0,0,0", squeaks: 2, squashed: -0.06, seconds: 0.6 },
  });
});

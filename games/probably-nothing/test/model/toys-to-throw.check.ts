// The first toy that somebody throws, in the real game. toys-to-throw.late.ts has the rest.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { LooseToy } from "../../src/play/loose.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { HEAD_TOP } from "../../src/world/gm9.ts";
import { line } from "../../src/world/line.ts";
import { STORY } from "../../src/story/script.ts";
import { play } from "./play.ts";
import { openWorld, PICTURE, SCREENS, type World } from "./world.ts";

const opening = openWorld();
const redBall = (ride: Ride): LooseToy => ride.looseToys.toys.find(({ spot }) => spot.what === "the red ball")!;
/** Rides on until the first ball is this many metres ahead, and stays there. */
async function standBeforeTheBall(world: World, metres = 3.2): Promise<Ride> {
  const ride = await world.ride("genesis");
  for (let i = 0; i < 40 / PICTURE && ride.z - redBall(ride).object.position.z > metres; i++) await world.step(ride, PICTURE);
  ride.brakes.set("somebody", 0);
  return ride;
}

test("whoever rides towards the red ball sees it jump, once, while nobody speaks, on a computer and a phone, and nobody who asked for less motion does", { timeout: 60_000 }, async () => {
  const world = await opening;
  const seen: Record<string, unknown> = {};
  for (const [name, size] of Object.entries({ ...SCREENS, "less motion": { ...SCREENS.computer, isStill: true } })) {
    world.startAgain({ size });
    const ride = await world.ride("genesis");
    const ball = redBall(ride);
    let [times, isUp, high, picturesMissed] = [0, false, 0, 0];
    for (let i = 0; i < 40 / PICTURE && ride.z > ball.object.position.z; i++) {
      await world.step(ride, PICTURE);
      const { x, y } = ball.object.position;
      if (y > 0.1 && !isUp) times++;
      isUp = y > 0.1;
      high = Math.max(high, y);
      const at = line.toWorld(new THREE.Vector3(x, y, ball.object.position.z)).project(ride.camera);
      if (y > 0.001 && (ride.teller.says !== null || Math.abs(at.x) > 0.95 || Math.abs(at.y) > 0.95)) picturesMissed++;
    }
    seen[name] = { times, high: Math.round(high * 100) / 100, picturesMissed };
    ride.dispose();
  }
  const once = { times: 1, high: 0.3, picturesMissed: 0 };
  expect(seen).toEqual({ computer: once, phone: once, "less motion": { times: 0, high: 0, picturesMissed: 0 } });
});

test("what somebody has taken off GM-9's head and was interrupted with falls, and doesn't stay up there", { timeout: 60_000 }, async () => {
  const world = await opening;
  world.startAgain({ size: SCREENS.computer });
  const ride = await world.ride("dao");
  // Far from where the line begins, which is where his head would be if it were not on the wagon.
  ride.skipTo(3);
  await world.step(ride, 1);
  const { hands, looseToys, cart: { wagon: { gm9 } } } = ride;
  const [toy] = looseToys.toys as [LooseToy];
  let isTaken = false;
  looseToys.give(toy, { isOffered: true, onTaken: () => (isTaken = true) }, gm9.head);
  toy.object.position.set(0, HEAD_TOP, 0);
  await world.step(ride, PICTURE);
  const { x, y } = line.toWorld(hands.pointOf(toy.grip)).project(hands.camera);
  world.point(x, y);
  world.point(x, y, "pointerdown");
  await world.step(ride, 0.5);
  const held = hands.held === toy.grip;
  hands.letGo();
  world.point(0, 0, "pointerup");
  await world.step(ride, 4);
  expect({ held, isTaken, isOnHim: toy.object.parent === gm9.head, isOnFloor: toy.object.position.y < 0.4, lies: Math.abs(toy.object.position.x) > 0.68 }).toEqual({ held: true, isTaken: true, isOnHim: false, isOnFloor: true, lies: true });
  ride.dispose();
});

test("a tap throws the red ball at the ducks with the pizzas, and one more to GM-9, on a computer and a phone", { timeout: 60_000 }, async () => {
  const world = await opening;
  const found: Record<string, unknown> = {};
  for (const [name, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const ride = await standBeforeTheBall(world);
    const ball = redBall(ride);
    const { gm9 } = ride.cart.wagon;
    let answers: string[] = [];
    const { touch } = ride.ducks;
    ride.ducks.touch = (id) => (answers.push("a duck"), touch.call(ride.ducks, id));
    const { knock } = gm9;
    gm9.knock = (from) => (answers.push("GM-9"), knock.call(gm9, from));
    const taps: { flies: boolean; first: string | undefined }[] = [];
    for (let i = 0; i < 2; i++) {
      answers = [];
      ball.grip.verb === "carry" && ball.grip.onDrop(null, new THREE.Vector3());
      await world.step(ride, 0.1);
      const flies = ball.object.position.y > 0.1;
      await world.step(ride, 2);
      taps.push({ flies, first: answers[0] });
    }
    found[name] = taps;
    ride.dispose();
  }
  const both = [{ flies: true, first: "a duck" }, { flies: true, first: "GM-9" }];
  expect(found).toEqual({ computer: both, phone: both });
});

test("whoever hits a duck just before the pizzas are told of hears of them all the same, and the duck has squeaked", { timeout: 120_000 }, async () => {
  const world = await opening;
  const pizzas = STORY.genesis.ride.find(({ about }) => about === "scene")!.lines[0]![1];
  const wrong: string[] = [];
  let squeaks = 0;
  for (const metres of [4, 3]) {
    world.startAgain({ size: SCREENS.computer });
    const ride = await world.ride("genesis");
    const at = ride.stops.find(({ kind }) => kind === "scene")!.z;
    let hasHit = false;
    await play(world, ride, "does it", { seconds: 26, each: () => {
      if (hasHit || ride.z - at > metres || ride.people.drawn.length === 0) return;
      hasHit = true;
      ride.ducks.touch(0);
    } });
    ride.dispose();
    squeaks += world.sounds.filter(({ name }) => name === "squeak").length;
    if (!world.spoken.some(({ line: [, text] }) => text === pizzas)) wrong.push(`hit ${metres} m before the stop, and nobody tells of the pizzas`);
  }
  expect({ wrong, squeaks }).toEqual({ wrong: [], squeaks: 2 });
});

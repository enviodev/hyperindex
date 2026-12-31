// The first toy that somebody throws, in the real game. toys-to-throw.late.ts has the rest.
import * as THREE from "three";
import { expect, test } from "vitest";
import type { LooseToy } from "../../src/play/loose.ts";
import type { Ride } from "../../src/ride/ride.ts";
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

test("whoever stands before the red ball and has heard everything sees it jump, once, and nobody who asked for less motion does", { timeout: 60_000 }, async () => {
  const world = await opening;
  const jumps: Record<string, number> = {};
  for (const isStill of [false, true]) {
    world.startAgain({ size: { ...SCREENS.computer, isStill } });
    const ride = await standBeforeTheBall(world);
    const ball = redBall(ride);
    let [times, isUp, high] = [0, false, 0];
    await world.step(ride, 16, () => {
      const { y } = ball.object.position;
      if (y > 0.05 && !isUp) times++;
      isUp = y > 0.05;
      high = Math.max(high, y);
    });
    jumps[isStill ? "less motion" : "usual"] = times + Math.round(high * 100) / 100;
    ride.dispose();
  }
  expect(jumps).toEqual({ usual: 1.12, "less motion": 0 });
});

test("a tap throws the red ball at the ducks with the pizzas, and one more to GM-9, on a computer and a phone", { timeout: 60_000 }, async () => {
  const world = await opening;
  const found: Record<string, unknown> = {};
  for (const [name, size] of Object.entries(SCREENS)) {
    world.startAgain({ size });
    const ride = await standBeforeTheBall(world);
    const ball = redBall(ride);
    const { gm9 } = ride.cart.wagon;
    const answers = new Set<string>();
    const { touch } = ride.ducks;
    ride.ducks.touch = (id) => (answers.add("a duck"), touch.call(ride.ducks, id));
    const { knock } = gm9;
    gm9.knock = (from) => (answers.add("GM-9"), knock.call(gm9, from));
    ride.looseToys.onThrown.add(({ grip }) => answers.add(grip.id));
    ball.grip.verb === "carry" && ball.grip.onDrop(null, new THREE.Vector3());
    await world.step(ride, 0.1);
    const flies = ball.object.position.y > 0.1;
    await world.step(ride, 2);
    ball.grip.verb === "carry" && ball.grip.onDrop(null, new THREE.Vector3());
    await world.step(ride, 2);
    found[name] = { flies, answers: [...answers].sort() };
    ride.dispose();
  }
  const all = { flies: true, answers: ["GM-9", "a duck", "loose-ball"] };
  expect(found).toEqual({ computer: all, phone: all });
});

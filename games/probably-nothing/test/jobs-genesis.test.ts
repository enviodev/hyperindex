import * as THREE from "three";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShapeSorter } from "../src/play/machines.ts";
import { paperOnly } from "./paper-only.ts";

vi.mock("../src/world/assets.ts", async (original) => ({ ...(await original<object>()), place: () => Promise.resolve(new THREE.Group()) }));
const DT = 1 / 30;
beforeEach(paperOnly);
afterEach(() => vi.unstubAllGlobals());

async function machine() {
  const sounds = new Proxy({}, { get: () => () => {} }) as Parameters<typeof ShapeSorter.load>[0];
  const made = await ShapeSorter.load(sounds);
  const wait = (seconds: number) => {
    for (let i = 0; i < seconds / DT; i++) made.update(DT);
  };
  /** Lets go of it over a place, as hands would. */
  const drop = (id: string, socket: string) => {
    const grip = made.grips.find((grip) => grip.id === id)!;
    const to = made.sockets.find(({ id }) => id === socket)!;
    if (grip.verb !== "carry" || !grip.enabled || !to.accepts(grip)) return false;
    to.on.attach(grip.object);
    grip.object.position.copy(to.at);
    grip.onDrop(to, new THREE.Vector3());
    return true;
  };
  const now = () => ({ isIn: made.isIn, isOver: made.isOver, canTake: made.grips.filter(({ enabled }) => enabled).map(({ id }) => id) });
  const at = (id: string) => made.grips.find((grip) => grip.id === id)!.object.position.toArray().map((value) => Number(value.toFixed(3)));
  return { made, wait, drop, now, at };
}

test("only the square goes into the square hole: the others come back to where they stood, and can be tried again", async () => {
  const { made, wait, drop, now, at } = await machine();
  const homes = { round: at("round"), triangle: at("triangle") };
  made.open();
  const seen = [now()];
  for (const id of ["round", "triangle"]) {
    drop(id, "hole");
    wait(1);
    seen.push(now());
    wait(3);
    seen.push(now());
  }
  const back = { round: at("round"), triangle: at("triangle") };
  drop("square", "hole");
  wait(1);
  seen.push(now());
  wait(5);
  seen.push(now());
  const all = ["square", "triangle", "round"];
  expect({ seen, back }).toEqual({
    seen: [
      { isIn: false, isOver: false, canTake: all },
      { isIn: false, isOver: false, canTake: ["square", "triangle"] }, { isIn: false, isOver: false, canTake: all },
      { isIn: false, isOver: false, canTake: ["square", "round"] }, { isIn: false, isOver: false, canTake: all },
      { isIn: true, isOver: false, canTake: [] }, { isIn: true, isOver: true, canTake: [] },
    ],
    back: homes,
  });
});

test("nobody has to wait for the round one: the square goes in while it sits on somebody's head", async () => {
  const { made, wait, drop, now, at } = await machine();
  const home = at("round");
  made.open();
  drop("round", "hole");
  wait(1.5);
  const wentIn = drop("square", "hole");
  wait(6);
  expect({ wentIn, ...now(), round: at("round") }).toEqual({ wentIn: true, isIn: true, isOver: true, canTake: [], round: home });
});

test("somebody who goes on without it leaves the square in the hole, whatever was in the air", async () => {
  const left = async (after: number) => {
    const { made, wait, drop, now, at } = await machine();
    made.open();
    drop("round", "hole");
    wait(after);
    made.finish();
    wait(1);
    return { ...now(), isWhole: ["square", "round"].flatMap(at).every(Number.isFinite), square: at("square") };
  };
  const done = { isIn: true, isOver: true, canTake: [], isWhole: true, square: [0.63, 0.56, -0.17] };
  expect([await left(0.2), await left(1.5)]).toEqual([done, done]);
});

import * as THREE from "three";
import { hold, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [CARD, INSIDE, RED] = ["#f2d9ae", "#fff0d2", "#d8402f"];
const [CHEESE, CRUST] = ["#ffd257", "#d8943f"];
const [WIDE, HIGH, WALL] = [0.19, 0.03, 0.006];

/** A box for a pizza, with one slice left. */
export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  toy.on("box", [0, 0, 0]).box([WIDE, WALL, WIDE], 0.002, INSIDE, [0, WALL / 2, 0]);
  for (const side of [-1, 1]) {
    toy.box([WALL, HIGH, WIDE], 0.002, CARD, [(side * (WIDE - WALL)) / 2, HIGH / 2, 0]);
    toy.box([WIDE, HIGH, WALL], 0.002, CARD, [0, HIGH / 2, (side * (WIDE - WALL)) / 2]);
  }
  // What the others have left: two rings of fat, and crumbs.
  for (const [x, z, size] of [[-0.05, 0.045, 0.02], [0.055, 0.05, 0.014]] as const) toy.lathe([[0, 0.0008], [size, 0.0008], [size, 0]], "#ecc98a", [x, WALL, z], { around: 16 });
  for (const [x, z] of [[-0.06, -0.05], [-0.045, 0.01], [0.06, 0.02], [0.03, 0.07], [0.065, -0.06]] as const) toy.ball([0.004, 0.003, 0.0035], CRUST, [x, WALL + 0.002, z], { around: 6 });

  toy.on("slice", [0, WALL, 0]);
  const slice = new THREE.Shape().moveTo(0, -0.062).lineTo(0.043, 0.042).quadraticCurveTo(0, 0.058, -0.043, 0.042).closePath() as THREE.Shape;
  toy.slab(slice, 0.012, CHEESE, [0, WALL + 0.007, 0], { tilt: -Math.PI / 2, round: 0.0035 });
  toy.strand([[-0.046, WALL + 0.011, -0.041], [0, WALL + 0.013, -0.054], [0.046, WALL + 0.011, -0.041]], 0.0095, CRUST, { segments: 10, sides: 8 });
  for (const [x, z] of [[-0.016, -0.022], [0.018, -0.016], [0, 0.02]] as const) toy.lathe([[0.0115, 0], [0.0115, 0.003], [0.0095, 0.0042], [0, 0.0036]], RED, [x, WALL + 0.0125, z], { around: 14 });
  for (const [x, z, turn] of [[0.002, -0.002, 0.6], [-0.011, 0.004, 2], [0.012, 0.006, 1.2]] as const) toy.add(new THREE.SphereGeometry(1, 8, 5).scale(0.0062, 0.002, 0.0034), "#4f9a57", [x, WALL + 0.0145, z], { turn });

  // The lid stands up behind it. What is written on it is on the inside, where whoever opens it reads it.
  const hinge = [0, HIGH, -WIDE / 2 + WALL / 2] as const;
  toy.on("lid", [...hinge], "box").box([WIDE, WIDE, WALL], 0.002, CARD, [0, HIGH + WIDE / 2, hinge[2]]);
  toy.print([WIDE * 0.86, WIDE * 0.5], [256, 150], writing(["PIZZA", "1 left"], RED, INSIDE), [0, HIGH + WIDE * 0.52, hinge[2] + WALL / 2 + 0.0006]);
  toy.print([WIDE * 0.86, WIDE * 0.43], [200, 100], writing(["2 pizzas", "10,000 coins"], "#33271d", CARD), [0, HIGH + WIDE * 0.52, hinge[2] - WALL / 2 - 0.0006], { turn: Math.PI });

  return toy.finish((joint, { trick }) => {
    // It shuts, thinks better of it, and the slice is still there.
    const shut = hold(trick, 0.1, 1.5, 0.45);
    joint("lid").rotation.x = -0.32 + shut * (Math.PI / 2 + 0.3);
    const hop = Math.max(0, Math.sin((Math.min(Math.max(trick - 1.85, 0), 0.7) / 0.7) * Math.PI));
    joint("slice").position.y += hop * 0.035;
    joint("slice").rotation.set(hop * 0.25, 0, Math.sin(hop * Math.PI) * 0.1);
  }, { seconds: 2.8, still: 2.2, isStill });
};

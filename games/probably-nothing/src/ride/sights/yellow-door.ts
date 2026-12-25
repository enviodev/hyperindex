import * as THREE from "three";
import { board, cutOut, PAINT, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import { ball } from "./shapes.ts";
import { type Glow, glowing } from "./glow.ts";

/** The front of the small house, whose family comes back in four of the rides. Its back is at z = 0. */
export const HOUSE = { wide: 1.9, high: 1.75, door: { x: -0.42, wide: 0.66, high: 1.34 }, window: { x: 0.5, y: 0.98, wide: 0.6, high: 0.56 } };
export interface House {
  front: THREE.Group;
  /** The lamp behind the curtains: see `shine`. */
  window: Glow;
  /** Swings about its left edge, which is its origin. */
  door: THREE.Group;
}
export async function yellowDoor(): Promise<House> {
  const { wide, high, door, window } = HOUSE;
  const bench = new Workbench("house with a yellow door");
  const wall = new THREE.Shape().moveTo(-wide / 2, 0).lineTo(wide / 2, 0).lineTo(wide / 2, high).lineTo(0, high + 0.72).lineTo(-wide / 2, high).closePath() as THREE.Shape;
  bench.add("felt", cutOut(wall, 0.3, 0.02), "#fff0dc");
  for (const side of [-1, 1]) bench.add("felt", put(board(1.3, 0.11, 0.56, 0.04), side * 0.54, high + 0.36, 0.2, { lean: -side * 0.63 }), "#e2705c");
  bench.add("gloss", put(board(0.2, 0.5, 0.2, 0.03), 0.6, high + 0.62, 0.1), "#c98d5c");
  const frame = (x: number, y: number, across: number, up: number) => {
    const shape = roundedShape(across + 0.16, up + 0.16, 0.05);
    shape.holes.push(new THREE.Path().moveTo(-across / 2, -up / 2).lineTo(-across / 2, up / 2).lineTo(across / 2, up / 2).lineTo(across / 2, -up / 2).closePath() as THREE.Path);
    bench.add("gloss", cutOut(shape, 0.08, 0.015).translate(x, y, 0.29), "#ffffff");
  };
  frame(door.x, door.high / 2 + 0.06, door.wide, door.high);
  frame(window.x, window.y, window.wide, window.high);
  bench.add("gloss", put(board(0.035, window.high, 0.04, 0.01), window.x, window.y, 0.34), "#ffffff").add("gloss", put(board(window.wide, 0.035, 0.04, 0.01), window.x, window.y, 0.34), "#ffffff");
  bench.add("gloss", put(board(door.wide + 0.3, 0.1, 0.4, 0.03), door.x, 0.05, 0.46), "#c9d3df").add("felt", put(board(door.wide, door.high, 0.02, 0.005), door.x, door.high / 2 + 0.06, 0.3), "#584a72");
  // A box with flowers under the window.
  bench.add("felt", put(board(window.wide + 0.1, 0.13, 0.16, 0.03), window.x, window.y - 0.42, 0.4), "#c98d5c");
  for (let i = 0; i < 4; i++) bench.add("felt", ball(0.07, window.x - 0.24 + i * 0.16, window.y - 0.31, 0.41, [1, 0.8, 1], 10), i % 2 ? PAINT.pink : "#e2604e").add("felt", ball(0.05, window.x - 0.16 + i * 0.13, window.y - 0.35, 0.42, [1, 0.7, 1], 8), "#5fa364");
  const leaf = new Workbench("yellow door").add("gloss", put(board(door.wide - 0.02, door.high, 0.07, 0.025), door.wide / 2, door.high / 2, 0), "#ffc62e");
  for (const y of [0.4, 0.96]) leaf.add("gloss", put(board(door.wide - 0.22, 0.42, 0.03, 0.02), door.wide / 2, y, 0.035), "#ffdb70");
  leaf.add("gloss", ball(0.045, door.wide - 0.1, 0.66, 0.07), "#a86f45").add("gloss", put(turned(0.03, 0.03, 0.05, 12, 0.008), door.wide / 2, 1.24, 0.05, { tilt: Math.PI / 2 }), "#a86f45");
  const group = await leaf.glue();
  group.position.set(door.x - door.wide / 2, 0.06, 0.35);
  return { front: await bench.glue(), window: glowing(new THREE.PlaneGeometry(window.wide, window.high).translate(window.x, window.y, 0.312), "#ffd98a"), door: group };
}

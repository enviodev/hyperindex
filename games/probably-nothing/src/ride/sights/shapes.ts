import * as THREE from "three";
import { eggFront, face } from "../../world/face.ts";
import { board, cord, plain, put, turned, Workbench } from "../../world/workshop.ts";

// What more than one of the sights is made of.

export const ball = (radius: number, x: number, y: number, z: number, [wide, high, deep]: readonly [number, number, number] = [1, 1, 1], round = 16): THREE.BufferGeometry => put(plain(new THREE.SphereGeometry(radius, round, Math.round(round * 0.7)).scale(wide, high, deep), 0.4), x, y, z);
/** Part of a ring, facing +z, from the +x side round. */
export const cutTorus = (radius: number, thick: number, angle: number): THREE.BufferGeometry => plain(new THREE.TorusGeometry(radius, thick, 7, 32, angle));

const FUR = "#eba75e";
const CREAM = "#fff3df";
/** The dog of the picture everybody knows: folded-forward ears, pale cheeks, and a look to the side. `deep` flattens it for a coin. */
export function dogHead(add: (geometry: THREE.BufferGeometry, color: string) => void, { size, deep, hat }: { size: number; deep: number; hat?: string }): void {
  const place = (geometry: THREE.BufferGeometry, color: string) => add(geometry.scale(size, size, size * deep), color);
  place(ball(0.5, 0, 0, 0, [1.06, 0.94, 0.9], 22), FUR);
  for (const side of [-1, 1]) {
    place(put(plain(new THREE.ConeGeometry(0.17, 0.36, 10)).scale(1, 1, 0.6), side * 0.33, 0.46, 0, { lean: -side * 0.3 }), FUR);
    place(put(plain(new THREE.ConeGeometry(0.09, 0.22, 8)).scale(1, 1, 0.5), side * 0.33, 0.45, 0.075, { lean: -side * 0.3 }), "#f5c9a8");
    place(ball(0.23, side * 0.25, -0.15, 0.27, [1, 0.85, 0.7]), CREAM);
    place(ball(0.055, side * 0.19, 0.24, 0.38, [1.25, 0.8, 0.6], 10), CREAM);
    place(ball(0.075, side * 0.19, 0.06, 0.425, [1, 1.15, 0.55], 12), "#3a2430");
    place(ball(0.026, side * 0.19 + 0.028, 0.095, 0.47, [1, 1, 0.5], 8), "#ffffff");
  }
  place(ball(0.22, 0, -0.14, 0.38, [1.15, 0.85, 0.8]), CREAM);
  place(ball(0.075, 0, -0.06, 0.55, [1.3, 0.9, 0.7], 10), "#3a2430");
  if (!hat) return;
  // Knitted, pulled down over the ears, with a fold and a bobble.
  place(plain(new THREE.SphereGeometry(0.53, 20, 8, 0, Math.PI * 2, 0, Math.PI * 0.4).scale(1.06, 1.05, 0.95).translate(0, 0.1, 0), 0.3), hat);
  place(put(plain(new THREE.TorusGeometry(0.47, 0.095, 8, 26).rotateX(Math.PI / 2).scale(1.08, 1, 0.98)), 0, 0.27, 0), "#fbc3d2");
  place(ball(0.13, 0, 0.72, 0), "#fff6ea");
}
/** Sitting in a picture frame, looking out of it. A metre tall, with feet for standing in a queue. */
export function framedDog(frame: string, hat?: string): Promise<THREE.Group> {
  const bench = new Workbench(`framed dog ${frame}`);
  bench.add("felt", put(board(0.62, 0.66, 0.04, 0.02), 0, 0.5, -0.02), "#bfe3f0");
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.12, 0.88, 0.12, 0.045), side * 0.35, 0.5, 0), frame, 0);
    bench.add("paint", put(board(0.82, 0.12, 0.12, 0.045), 0, 0.5 + side * 0.38, 0), frame, 0);
    bench.add("paint", ball(0.085, side * 0.22, 0.04, 0.04, [1, 0.6, 1.3]), frame, 0);
  }
  dogHead((geometry, color) => void bench.add("felt", geometry.translate(0, 0.44, 0.06), color), { size: 0.56, deep: 0.8, ...(hat && { hat }) });
  bench.add("felt", ball(0.2, 0, 0.17, 0.03, [1.2, 0.7, 0.5]), FUR);
  return bench.glue();
}
/** On four short legs, going along +x. As high as `tall`. */
export function trottingDog(): { body: Promise<THREE.Group>; leg: Promise<THREE.Group> } {
  const body = new Workbench("trotting dog");
  body.add("felt", ball(0.13, 0, 0.17, 0, [1.35, 0.92, 0.95]), FUR).add("felt", ball(0.1, 0.05, 0.135, 0, [1.1, 0.8, 0.9]), CREAM);
  dogHead((geometry, color) => void body.add("felt", geometry.rotateY(0.75).translate(0.15, 0.33, 0.03), color), { size: 0.32, deep: 0.95 });
  body.add("felt", cord([[-0.15, 0.2, 0], [-0.22, 0.27, 0], [-0.2, 0.34, 0], [-0.13, 0.32, 0]], 0.042, 12), FUR).add("felt", ball(0.045, -0.13, 0.32, 0), CREAM);
  return { body: body.glue(), leg: new Workbench("dog's leg").add("felt", put(turned(0.036, 0.042, 0.13, 10, 0.016), 0, -0.05, 0), FUR).add("felt", ball(0.045, 0.01, -0.11, 0, [1.2, 0.6, 1], 10), CREAM).glue() };
}

/** For somebody who can be paid by the crumb: round, blue, on one wheel, with a purse on a string round the neck. 0.8 high. */
export function smallRobot(): Promise<THREE.Group> {
  const bench = new Workbench("small robot");
  const [SHELL, TRIM] = ["#8fc7ec", CREAM];
  bench.add("gloss", ball(0.2, 0, 0.29, 0, [1, 1.05, 0.9], 20), SHELL).add("gloss", put(turned(0.13, 0.13, 0.1, 18, 0.03), 0, 0.09, 0, { tilt: Math.PI / 2 }), "#f7cf7a");
  bench.add("gloss", put(board(0.46, 0.36, 0.36, 0.12), 0, 0.62, 0), SHELL).add("gloss", put(board(0.37, 0.25, 0.04, 0.018), 0, 0.61, 0.175), "#4a3a6a");
  for (const side of [-1, 1]) {
    bench.add("gloss", ball(0.05, side * 0.085, 0.62, 0.2, [1, 1.2, 0.4], 12), "#c9fff0");
    bench.add("gloss", put(turned(0.06, 0.06, 0.05, 14, 0.02), side * 0.245, 0.62, 0, { lean: Math.PI / 2 }), "#f7cf7a").add("gloss", ball(0.06, side * 0.21, 0.32, 0.07), TRIM);
  }
  bench.add("gloss", put(turned(0.018, 0.018, 0.12, 8, 0.005), 0, 0.85, 0), TRIM).add("gloss", ball(0.045, 0, 0.92, 0), "#ee8a7a");
  bench.add("felt", cord([[-0.13, 0.44, 0.08], [-0.1, 0.33, 0.18], [0, 0.26, 0.21], [0.1, 0.33, 0.18], [0.13, 0.44, 0.08]], 0.014), "#d9483b");
  bench.add("felt", ball(0.085, 0, 0.22, 0.215, [1.15, 0.95, 0.6]), "#ee8a7a").add("felt", put(board(0.12, 0.025, 0.05, 0.01), 0, 0.29, 0.215), "#f7cf7a");
  return bench.glue();
}
/** A cat that sits, 0.55 high, looking along +z. Its head is a thing by itself. */
export function sittingCat(): { body: Promise<THREE.Group>; head: Promise<THREE.Group> } {
  const COAT = "#fbead2";
  const body = new Workbench("sitting cat").add("felt", ball(0.17, 0, 0.16, 0, [1, 1.05, 1]), COAT).add("felt", ball(0.1, 0, 0.16, 0.09, [1, 1.2, 0.9]), "#ffffff");
  for (const side of [-1, 1]) body.add("felt", ball(0.05, side * 0.07, 0.04, 0.16, [1, 0.8, 1.3]), "#ffffff");
  body.add("felt", cord([[0.08, 0.05, -0.13], [0.2, 0.05, -0.08], [0.22, 0.05, 0.08], [0.15, 0.05, 0.16]], 0.036, 14), "#f0b27a");
  const head = new Workbench("cat's head").add("felt", ball(0.2, 0, 0.14, 0, [1.12, 0.92, 0.95], 20), COAT);
  for (const side of [-1, 1]) {
    head.add("felt", put(plain(new THREE.ConeGeometry(0.08, 0.15, 10)).scale(1, 1, 0.6), side * 0.13, 0.33, 0, { lean: -side * 0.28 }), "#f0b27a");
    head.add("felt", put(plain(new THREE.ConeGeometry(0.045, 0.09, 8)).scale(1, 1, 0.5), side * 0.13, 0.325, 0.028, { lean: -side * 0.28 }), "#f7b8b0");
  }
  face(head, "felt", { at: [0, 0.14, 0], width: 0.42, front: eggFront(0.224, 0.184, 0.19) });
  head.add("felt", ball(0.02, 0, 0.1, 0.19, [1.3, 0.8, 0.8], 8), "#ee8a7a");
  return { body: body.glue(), head: head.glue() };
}

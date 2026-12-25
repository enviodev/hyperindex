import * as THREE from "three";
import { eggFront, face } from "../../world/face.ts";
import { plain, put, turned, Workbench } from "../../world/workshop.ts";
import { ball, cutTorus } from "./shapes.ts";

const GREY = "#aebbd2";
/** Nice, round and full of good offers. A metre tall, on the floor, facing +z. Its head is at its own neck, and its wing at its own shoulder. */
export interface Pigeon {
  body: THREE.Group;
  head: THREE.Group;
  wing: THREE.Group;
}
export const PIGEON_NECK = 0.62;
export async function pigeon(): Promise<Pigeon> {
  const body = new Workbench("friendly pigeon").add("felt", ball(0.34, 0, 0.42, -0.02, [0.95, 0.98, 1.08], 22), GREY).add("felt", ball(0.27, 0, 0.42, 0.13, [0.95, 1, 0.8], 18), "#dbe3f0");
  body.add("felt", put(plain(new THREE.SphereGeometry(0.2, 14, 9).scale(0.8, 0.28, 1.7)), 0, 0.3, -0.42, { tilt: 0.3 }), "#7f8cab");
  // The shine on its neck, in two colours.
  body.add("felt", cutTorus(0.185, 0.06, Math.PI * 2).rotateX(Math.PI / 2 - 0.15).translate(0, 0.66, 0.03), "#46b489").add("felt", cutTorus(0.215, 0.05, Math.PI * 2).rotateX(Math.PI / 2 - 0.15).translate(0, 0.59, 0.03), "#b77fc4");
  for (const side of [-1, 1]) {
    body.add("gloss", put(turned(0.024, 0.024, 0.12, 10, 0.006), side * 0.12, 0.06, 0.02), "#ff8a7a");
    for (const turn of [-0.5, 0, 0.5]) body.add("gloss", ball(0.024, 0, 0.02, 0.07, [0.9, 0.7, 2.6], 8).rotateY(turn).translate(side * 0.12, 0, 0.03), "#ff8a7a");
  }
  const head = new Workbench("head of a friendly pigeon").add("felt", ball(0.21, 0, 0.17, 0.05, [1, 0.98, 1], 20), "#8ea0c2");
  face(head, "felt", { at: [0, 0.17, 0.05], width: 0.42, front: eggFront(0.21, 0.206, 0.21), eyes: 0.02, apart: 0.1, hasCheeks: false });
  head.add("gloss", put(plain(new THREE.ConeGeometry(0.05, 0.15, 10)), 0, 0.12, 0.31, { tilt: Math.PI / 2 + 0.25 }), "#f2a33c").add("gloss", ball(0.045, 0, 0.165, 0.255, [1.2, 0.7, 0.8], 10), "#ffffff");
  const wing = new Workbench("wing of a friendly pigeon").add("felt", ball(0.24, 0, -0.17, -0.06, [0.32, 1, 0.9], 16), "#93a2c0");
  for (const y of [-0.16, -0.27]) wing.add("felt", ball(0.2, 0, y, -0.07, [0.42, 0.14, 1.02], 12), "#525e7c");
  return { body: await body.glue(), head: await head.glue(), wing: await wing.glue() };
}

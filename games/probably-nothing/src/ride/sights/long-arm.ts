import * as THREE from "three";
import { cutTorus, ball } from "./shapes.ts";
import { put, turned, Workbench } from "../../world/workshop.ts";

/** The arm of somebody who isn't seen, from behind a wall or a counter. It reaches along +z, and its palm, which is up, is at the origin. */
export function longArm(sleeve: string, glove: string): Promise<THREE.Group> {
  const bench = new Workbench(`long arm ${sleeve} ${glove}`);
  bench.add("felt", put(turned(0.12, 0.15, 1.3, 18, 0.03), 0, -0.04, -0.93, { tilt: Math.PI / 2 }), sleeve).add("felt", cutTorus(0.115, 0.045, Math.PI * 2).translate(0, -0.04, -0.27), "#fff6e8");
  bench.add("felt", ball(0.13, 0, -0.06, -0.06, [1.05, 0.62, 1.15]), glove);
  for (const x of [-0.09, -0.03, 0.03, 0.09]) bench.add("felt", ball(0.042, x, -0.02, 0.1 - Math.abs(x) * 0.3, [0.85, 0.9, 1.7], 10), glove);
  return bench.add("felt", ball(0.048, -0.145, 0.0, -0.05, [0.9, 0.9, 1.6], 10).rotateY(0.15), glove).glue();
}

import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { wingTo } from "../rooms/people.ts";
import { passes } from "./laps.ts";
import { bigPencil } from "./notebook.ts";
import { pigeon, PIGEON_NECK } from "./pigeon.ts";
import { lay, scene } from "./scene.ts";

const OFFERS = { every: 3.4 };
const DESK = 0.5;
/** The paper lies on a slope, as on a school desk: flat, nobody who comes by could read it. */
const SLOPE = { x: 0.02, z: 0.4, tilt: 0.5, deep: 0.44 };
/** How long a wing of the pigeon is, for one a metre tall, and where on the pen it lies. */
const WING = { long: 0.41, holds: new THREE.Vector3(-0.03, 0.34, -0.03) };
/** A pigeon with good news, a paper, and a pen as large as itself. All one has to do is sign. */
export const moneyBack = scene({
  still: 1.2,
  make: async () => {
    const desk = new Workbench("desk of a pigeon").add("wood", put(board(1.3, 0.07, 0.62, 0.025), 0.08, DESK - 0.035, 0.35)).add("felt", put(board(1.2, 0.42, 0.06, 0.02), 0.08, 0.24, 0.58), "#5f9be0");
    for (const x of [-0.48, 0.64]) desk.add("wood", put(board(0.07, DESK - 0.06, 0.5, 0.02), x, (DESK - 0.06) / 2, 0.35));
    for (const x of [-0.72, 0.88]) desk.add("wood", put(turned(0.03, 0.03, 2, 12, 0.008), x, 1, -0.2));
    desk.add("wood", put(board(0.4, 0.2, 0.04, 0.01), SLOPE.x, DESK + 0.1, SLOPE.z - 0.18));
    const paper = await new Workbench("paper to sign").add("paper", put(board(0.46, 0.02, 0.4, 0.006), 0, 0, 0), "#fffdf4").add("wood", put(board(0.5, 0.024, SLOPE.deep, 0.01), 0, -0.015, 0)).glue();
    const line = new Label([{ text: "SIGN HERE", size: 112 }, { text: "x ________", size: 104 }], 0.45, 0.38, { background: "#fffdf4", ink: "#c8402f" }, 0.1).mesh;
    line.rotation.x = -Math.PI / 2;
    line.position.y = 0.012;
    paper.add(line);
    const banner = new Label([{ text: "MONEY BACK!", size: 190 }], 1.7, 0.42, { background: "#ffe07a", ink: "#c8402f", border: "#e2604e" }, 0.3).mesh;
    const [{ body, head, wing }, other, pen, wood] = await Promise.all([pigeon(), pigeon().then((bird) => bird.wing), bigPencil("#5f9be0"), desk.glue()]);
    return { wood, body, head, wing, other, pen, paper, banner };
  },
  pose(stage, { wood, body, head, wing, other, pen, paper, banner }, time) {
    const size = 1.45;
    const { part } = stage.lap(time, OFFERS.every);
    const offers = smoothstep(0.2, 0.7, part) * (1 - smoothstep(2.5, 3, part));
    const bobs = Math.abs(Math.sin(time * 3)) * 0.03;
    const x = -0.1;
    lay(wood, [0, 0, 0]);
    lay(banner, [0.08, 1.92, -0.17], { lean: Math.sin(time * 1.8) * 0.015 });
    lay(body, [x, bobs, -0.2], { tilt: offers * 0.12 }, size);
    lay(head, [x, bobs + PIGEON_NECK * size, -0.2 + offers * 0.12], { tilt: offers * 0.1, lean: Math.sin(time * 2.1) * 0.12 }, size);
    const at = (side: number): [number, number, number] => [x + side * 0.3 * size, bobs + 0.56 * size, -0.16];
    lay(wing, at(-1), { lean: -0.12 }, size);
    lay(pen, [0.4, DESK + offers * 0.16, 0.36], { lean: -0.35, tilt: 0.25 }, 1.1);
    pen.updateMatrix();
    wingTo(new THREE.Vector3(...at(1)), WING.holds.clone().applyMatrix4(pen.matrix), WING.long * size).wing.decompose(other.position, other.quaternion, other.scale);
    other.scale.multiplyScalar(size);
    lay(paper as THREE.Object3D, [SLOPE.x, DESK + 0.03 + (SLOPE.deep / 2) * Math.sin(SLOPE.tilt), SLOPE.z], { tilt: SLOPE.tilt });
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, 0.5, { every: OFFERS.every, seed })) audio.squeak(1.4, 0.5);
  },
});

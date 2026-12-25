import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const WOOL = "#8b8dff";
const RED = "#dd4b3e";
const CREAM = "#fff3dc";
/** Where the foot points: a bit to the side, so that it is a sock from the front, too. */
const POINTS = 0.62;
const along = (out: number, up: number, side = 0): Where => [Math.sin(POINTS) * out + Math.cos(POINTS) * side, up, Math.cos(POINTS) * out - Math.sin(POINTS) * side];
/** From side to side of the foot, and the way it goes. */
const [ACROSS, AHEAD] = [new THREE.Vector3(Math.cos(POINTS), 0, -Math.sin(POINTS)), new THREE.Vector3(Math.sin(POINTS), 0, Math.cos(POINTS))];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("knit");
  const body = new SoftBody([
    { from: along(-0.018, 0.052), to: along(-0.026, 0.132), fat: [0.053, 0.049] },
    { from: along(-0.022, 0.05), to: along(0.07, 0.045), fat: [0.049, 0.045], melt: 0.03 },
    { at: along(-0.047, 0.037), size: [0.039, 0.037, 0.039], color: RED, melt: 0.012 },
    { at: along(0.114, 0.052), size: [0.026, 0.026, 0.044], turn: POINTS, color: "#7a3550", melt: 0.006, isHole: true },
  ], 0.0122, WOOL, [{ at: [-0.045, 0.082, 0.032], radius: 0.021, color: "#f29aa0" }, { at: [0.022, 0.08, 0.031], radius: 0.021, color: "#f29aa0" }]);
  toy.on("sock", [0, 0, 0]).body(body);
  // The hole has a frayed edge, and one thread that got away.
  toy.stick(new THREE.TorusGeometry(0.0245, 0.0046, 6, 18), "#6377d8", { at: new THREE.Vector3(...along(0.108, 0.052)), out: new THREE.Vector3(Math.sin(POINTS), 0, Math.cos(POINTS)) });
  toy.strand([along(0.107, 0.075, -0.006), along(0.116, 0.089, -0.012), along(0.126, 0.081, -0.02), along(0.133, 0.092, -0.017)], 0.0021, "#6377d8", { segments: 9, sides: 4 });
  // The top is turned over, with a stripe in it.
  const top = along(-0.027, 0.15);
  toy.lathe([[0.045, -0.026], [0.056, -0.024], [0.0605, -0.012], [0.0605, 0.006], [0.056, 0.016], [0.048, 0.017], [0.043, 0.008], [0.043, -0.02]], CREAM, top, { tilt: -0.05, around: 20 });
  toy.lathe([[0.0605, -0.0085], [0.0625, -0.006], [0.0625, 0.0005], [0.0605, 0.003]], RED, top, { tilt: -0.05, around: 20 });

  toy.on("eyes", [-0.007, 0.099, 0.03], "sock");
  for (const [x, size] of [[-0.036, 0.0148], [0.0125, 0.0148]] as const) {
    const spot = body.touch([x, 0.099, 0]);
    toy.eye(spot, size, { tall: 1.05 });
  }
  toy.on("mouth", [-0.007, 0.082, 0.04], "sock").smile(body.touch([-0.0115, 0.0885, 0]), 0.0088, INK, { stuff: "gloss" });

  // The same one again, folded in the top. One sees it from behind.
  toy.on("second", along(-0.05, 0.16), "sock");
  toy.body(new SoftBody([{ from: along(-0.05, 0.155), to: along(-0.056, 0.186), fat: [0.02, 0.018] }, { from: along(-0.055, 0.184), to: along(-0.088, 0.172), fat: [0.0175, 0.0165], melt: 0.012 }, { at: along(-0.094, 0.17), size: [0.013, 0.014, 0.013], color: RED, melt: 0.008 }], 0.0122, WOOL));

  // The finger waits a long way in. It has a hat and a face, so that nobody takes it for anything else, and it stands up straight.
  toy.on("finger", along(0.066, 0.05), "sock");
  const finger = (out: number, up: number, side = 0) => ({ at: new THREE.Vector3(...along(out, up, side)), out: new THREE.Vector3(0, -1, 0) });
  toy.strand([along(0.034, 0.05), along(0.066, 0.05), along(0.082, 0.05)], 0.0125, "#ffc9a3", { segments: 3, sides: 9, stuff: "gloss" });
  toy.ball(0.0129, "#ffc9a3", along(0.081, 0.05), { around: 10, stuff: "gloss" });
  const forward = { at: new THREE.Vector3(...along(0.0835, 0.05)), out: new THREE.Vector3(Math.sin(POINTS), 0, Math.cos(POINTS)) };
  toy.stick(new THREE.SphereGeometry(0.0143, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2), RED, forward).stick(new THREE.TorusGeometry(0.0138, 0.0024, 5, 11), CREAM, forward).stick(new THREE.SphereGeometry(0.0052, 7, 5), CREAM, forward, { sunk: -0.0155 });
  for (const side of [-1, 1]) toy.stick(new THREE.SphereGeometry(0.0021, 6, 4), INK, finger(0.0735, 0.0378, side * 0.0052), { stuff: "gloss" });
  toy.add(new THREE.TorusGeometry(0.0034, 0.0008, 4, 7, Math.PI * 0.8), INK, along(0.0655, 0.0376), { tilt: -Math.PI / 2, turn: POINTS, stuff: "gloss" });

  // Its tag hangs out behind.
  toy.on("tag", along(-0.075, 0.148), "sock").print([0.062, 0.034], [220, 120], writing(["the same", "one again"], "#c23b30", "#fff6e2"), along(-0.092, 0.126), { turn: Math.PI + 0.3, tilt: -0.12 });

  return toy.finish((joint, { life, trick }) => {
    const out = rise(trick, 0.1, 0.6) * (1 - rise(trick, 3.1, 3.5));
    const wave = Math.sin((trick - 0.7) * Math.PI * 2 * 0.95) * hold(trick, 0.7, 3.1);
    joint("sock").scale.set(1 - breathe(life, 0.008) + out * 0.02, 1 + breathe(life, 0.012) - out * 0.03, 1 - breathe(life, 0.008) + out * 0.02);
    joint("sock").rotation.z = wave * 0.035;
    joint("finger").position.add(new THREE.Vector3(...along(0.05 * out, 0.009 * out)));
    joint("finger").quaternion.setFromAxisAngle(ACROSS, -1.3 * rise(trick, 0.35, 0.8) * (1 - rise(trick, 2.95, 3.3))).premultiply(new THREE.Quaternion().setFromAxisAngle(AHEAD, wave * 0.5));
    joint("eyes").scale.y = Math.min(blink(life), 1 - 0.75 * hold(trick, 0.9, 3));
    joint("mouth").scale.set(1 + out * 0.5, 1 + out * 0.4, 1);
    joint("tag").rotation.z = breathe(life, 0.05, 4.1);
  }, { seconds: 3.6, still: 0.95, isStill });
};

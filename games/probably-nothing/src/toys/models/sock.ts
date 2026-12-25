import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const WOOL = "#a8b4ea";
const RED = "#dd4b3e";
const CREAM = "#fff3dc";
/** Where the foot points: a bit to the side, so that it is a sock from the front, too. */
const POINTS = 0.62;
const along = (out: number, up: number, side = 0): Where => [Math.sin(POINTS) * out + Math.cos(POINTS) * side, up, Math.cos(POINTS) * out - Math.sin(POINTS) * side];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("knit");
  const body = new SoftBody([
    { from: along(-0.018, 0.052), to: along(-0.026, 0.132), fat: [0.053, 0.049] },
    { from: along(-0.022, 0.05), to: along(0.062, 0.044), fat: [0.05, 0.043], melt: 0.03 },
    { at: along(-0.047, 0.037), size: [0.039, 0.037, 0.039], color: RED, melt: 0.012 },
    { at: along(0.114, 0.05), size: [0.021, 0.021, 0.03], turn: POINTS, color: "#6b3f52", melt: 0.006, isHole: true },
  ], 0.0088, WOOL, [{ at: [-0.045, 0.082, 0.032], radius: 0.021, color: "#f29aa0" }, { at: [0.03, 0.082, 0.028], radius: 0.021, color: "#f29aa0" }]);
  toy.on("sock", [0, 0, 0]).body(body);
  // The hole has a frayed edge, and one thread that got away.
  toy.stick(new THREE.TorusGeometry(0.0195, 0.0042, 6, 18), "#8f97c0", { at: new THREE.Vector3(...along(0.101, 0.05)), out: new THREE.Vector3(Math.sin(POINTS), 0, Math.cos(POINTS)) });
  toy.strand([along(0.099, 0.068, -0.006), along(0.11, 0.081, -0.012), along(0.12, 0.073, -0.02), along(0.128, 0.084, -0.017)], 0.0019, "#8f97c0", { segments: 9, sides: 4 });
  // The top is turned over, with a stripe in it.
  const top = along(-0.027, 0.15);
  toy.lathe([[0.045, -0.026], [0.056, -0.024], [0.0605, -0.012], [0.0605, 0.006], [0.056, 0.016], [0.048, 0.017], [0.043, 0.008], [0.043, -0.02]], CREAM, top, { tilt: -0.05, around: 22 });
  toy.lathe([[0.0605, -0.0085], [0.0625, -0.006], [0.0625, 0.0005], [0.0605, 0.003]], RED, top, { tilt: -0.05, around: 22 });

  toy.on("eyes", [-0.007, 0.099, 0.03], "sock");
  for (const [x, size] of [[-0.031, 0.0118], [0.017, 0.0128]] as const) {
    const spot = body.touch([x, 0.099, 0]);
    toy.eye(spot, size, { tall: 1.05 });
  }
  toy.on("mouth", [-0.007, 0.082, 0.04], "sock").smile(body.touch([-0.007, 0.089, 0]), 0.0088, INK, { stuff: "gloss" });

  // The same one again, folded in the top. One sees it from behind.
  toy.on("second", along(-0.05, 0.16), "sock");
  toy.body(new SoftBody([{ from: along(-0.05, 0.155), to: along(-0.056, 0.186), fat: [0.02, 0.018] }, { from: along(-0.055, 0.184), to: along(-0.088, 0.172), fat: [0.0175, 0.0165], melt: 0.012 }, { at: along(-0.094, 0.17), size: [0.013, 0.014, 0.013], color: RED, melt: 0.008 }], 0.0088, WOOL));

  // The finger. It waits a long way in.
  toy.on("finger", along(0.055, 0.05), "sock").on("tip", along(0.086, 0.05), "finger");
  toy.stick(new THREE.CapsuleGeometry(0.0118, 0.034, 5, 12).rotateX(Math.PI / 2), "#f4b795", { at: new THREE.Vector3(...along(0.074, 0.05)), out: new THREE.Vector3(Math.sin(POINTS), 0, Math.cos(POINTS)) }, { stuff: "gloss" });
  toy.ball([0.0068, 0.003, 0.0075], "#fbd9c4", along(0.094, 0.0605), { turn: POINTS, stuff: "matt", around: 8 });

  // Its tag hangs out behind.
  toy.on("tag", along(-0.075, 0.148), "sock").print([0.062, 0.034], [220, 120], writing(["the same", "one again"], "#c23b30", "#fff6e2"), along(-0.092, 0.126), { turn: Math.PI + 0.3, tilt: -0.12 });

  return toy.finish((joint, { life, trick }) => {
    const out = rise(trick, 0.1, 0.6) * (1 - rise(trick, 3.1, 3.5));
    const wave = Math.sin((trick - 0.7) * Math.PI * 2 * 0.95) * hold(trick, 0.7, 3.1);
    joint("sock").scale.set(1 - breathe(life, 0.008) + out * 0.02, 1 + breathe(life, 0.012) - out * 0.03, 1 - breathe(life, 0.008) + out * 0.02);
    joint("sock").rotation.z = wave * 0.035;
    joint("finger").position.add(new THREE.Vector3(...along(0.036 * out, 0)));
    joint("finger").rotation.set(-0.35 * out, wave * 0.62, 0, "YXZ");
    joint("eyes").scale.y = Math.min(blink(life), 1 - 0.75 * hold(trick, 0.9, 3));
    joint("mouth").scale.set(1 + out * 0.5, 1 + out * 0.4, 1);
    joint("tag").rotation.z = breathe(life, 0.05, 4.1);
  }, { seconds: 3.6, still: 0.95, isStill });
};

import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { hold, SoftToy, SUNLIT } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const BLACK = SUNLIT.black;
const RIBS = new THREE.Color(0.021, 0.024, 0.032);
const WORN = "#8f94b0";
/** Where the foot points: to the side, so that it is a sock from the front, and a bit to whoever looks, so that they see the hole. */
const POINTS = 0.98;
const along = (out: number, up: number, side = 0): Where => [Math.sin(POINTS) * out + Math.cos(POINTS) * side, up, Math.cos(POINTS) * out - Math.sin(POINTS) * side];
/** The hole is over the big toe. */
const out = new THREE.Vector3(Math.sin(0.4), 0.62, Math.cos(0.4)).normalize();
const at = new THREE.Vector3(...along(0.09, 0.033)).addScaledVector(out, 0.033);
/** The hole, for whoever mends it. */
export const HOLE = { at: at.toArray() as unknown as Where, faces: out } as const;
/** From side to side of the foot. */
const ACROSS = new THREE.Vector3(Math.cos(POINTS), 0, -Math.sin(POINTS));

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const inside = at.clone().addScaledVector(out, -0.004).toArray() as unknown as Where;
  toy.on("sock", [0, 0, 0]).body(new SoftBody([
    { from: along(-0.006, 0.05), to: along(-0.004, 0.074), fat: [0.034, 0.0345] },
    { from: along(-0.018, 0.036), to: along(0.06, 0.03), fat: [0.0355, 0.03], melt: 0.03 },
    { from: along(0.05, 0.032), to: along(0.1, 0.033), fat: [0.03, 0.0335], melt: 0.02 },
    { at: inside, size: [0.0195, 0.0195, 0.0195], melt: 0.003, isHole: true },
  ], 0.0084, BLACK));
  toy.stick(new THREE.TorusGeometry(0.0175, 0.0026, 6, 22).scale(1.08, 1, 1), WORN, { at: at.clone().addScaledVector(out, -0.0035), out }).stick(new THREE.CircleGeometry(0.017, 18), "#4a2c2c", { at: at.clone().addScaledVector(out, -0.012), out });
  // The cuff is open at the top.
  const cuff = along(-0.004, 0.106);
  toy.lathe([[0.0342, -0.034], [0.0344, 0], [0.0368, 0.003], [0.0368, 0.0195], [0.035, 0.0225], [0.031, 0.022], [0.03, 0.012], [0, 0.011]], RIBS, cuff, { around: 32 });
  for (let i = 0; i < 26; i++) {
    const angle = (i / 26) * Math.PI * 2;
    toy.add(new THREE.BoxGeometry(0.0036, 0.0165, 0.0014), BLACK, [cuff[0] + Math.sin(angle) * 0.0366, cuff[1] + 0.0112, cuff[2] + Math.cos(angle) * 0.0366], { turn: angle });
  }
  // The other one of the pair, which only shows from behind.
  const other = new THREE.Shape().moveTo(-0.024, 0.04).lineTo(0.006, 0.04).lineTo(0.007, 0.002).quadraticCurveTo(0.032, -0.002, 0.034, -0.016).quadraticCurveTo(0.034, -0.03, 0.02, -0.03).lineTo(-0.018, -0.03).quadraticCurveTo(-0.03, -0.028, -0.026, -0.008).lineTo(-0.024, 0.04);
  toy.slab(other, 0.012, SUNLIT.steel, [-0.012, 0.082, -0.05], { turn: Math.PI - 0.1, round: 0.004, curves: 5 }).slab(new THREE.Shape([[-0.026, 0.028], [0.008, 0.028], [0.008, 0.042], [-0.026, 0.042]].map(([x, y]) => new THREE.Vector2(x, y))), 0.0145, BLACK, [-0.012, 0.082, -0.05], { turn: Math.PI - 0.1 });

  const tip = at.clone().addScaledVector(out, -0.022).toArray() as unknown as Where;
  const deep = at.clone().addScaledVector(out, -0.055).toArray() as unknown as Where;
  toy.on("finger", tip, "sock").strand([deep, tip], 0.0145, "#ffc99a", { segments: 2, sides: 12 }).ball(0.0145, "#ffc99a", tip, { around: 14 });

  return toy.finish((joint, { trick }) => {
    const comes = hold(trick, 0.05, 2.6, 0.4);
    const finger = joint("finger");
    finger.position.addScaledVector(out, 0.036 * comes);
    finger.quaternion.setFromAxisAngle(new THREE.Vector3().crossVectors(ACROSS, out).normalize(), 0.6 * Math.sin((trick - 0.45) * Math.PI * 2.6) * hold(trick, 0.45, 2.2));
  }, { seconds: 2.7, still: 0.62, isStill });
};

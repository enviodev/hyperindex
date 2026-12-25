import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, SoftToy, wobble, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [ORANGE, TEAL, RUBBER] = ["#f5853a", "#2fb3a6", "#fff1d6"];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  for (const [name, x, turn, color, dark] of [["orange", -0.049, -0.12, ORANGE, "#c65a1e"], ["teal", 0.049, -0.02, TEAL, "#1f7f78"]] as const) {
    // Left, both of them: the big toe is on the same side.
    const at = (across: number, up: number, front: number): Where => [x + Math.cos(turn) * across + Math.sin(turn) * front, up, Math.cos(turn) * front - Math.sin(turn) * across];
    const shoe = new SoftBody([
      { at: at(0.003, 0.034, 0.034), size: [0.041, 0.031, 0.042], turn },
      { at: at(0, 0.046, -0.026), size: [0.034, 0.041, 0.036], turn, melt: 0.03, boxy: 0.1 },
      { at: at(0, 0.09, -0.03), size: [0.021, 0.034, 0.022], turn, melt: 0.008, isHole: true, color: dark },
    ], 0.0158, color);
    toy.on(name, [x, 0, 0]).body(shoe);
    const sole = new THREE.Shape().moveTo(-0.03, -0.06).bezierCurveTo(-0.036, -0.02, -0.043, 0.01, -0.043, 0.04).bezierCurveTo(-0.042, 0.075, -0.012, 0.083, 0.015, 0.083).bezierCurveTo(0.045, 0.081, 0.051, 0.055, 0.046, 0.025).bezierCurveTo(0.042, 0, 0.036, -0.03, 0.031, -0.058).bezierCurveTo(0.024, -0.071, -0.024, -0.071, -0.03, -0.06);
    toy.slab(sole, 0.019, RUBBER, at(0, 0.0095, 0), { tilt: Math.PI / 2, turn, round: 0.005, curves: 5 });
    toy.ball([0.0165, 0.021, 0.006], dark, at(0, 0.086, 0.007), { turn, tilt: -0.2, around: 10 });
    for (const [row, front] of [0.012, 0.0245].entries()) {
      const on = (across: number) => {
        const { at: spot, out } = shoe.touch(at(across, 0, front), [0, 1, 0]);
        return spot.addScaledVector(out, 0.0018).toArray();
      };
      const [from, over, to] = [on(-0.021), on(0), on(0.021)];
      toy.strand([from, over, to], 0.0034, RUBBER, { segments: 5, sides: 4 });
      if (row === 0 && name === "teal") toy.strand([over, at(0.005, 0.09, 0.03), at(0.022, 0.086, 0.034), at(0.012, 0.073, 0.034), over], 0.0026, RUBBER, { segments: 9, sides: 4 }).strand([over, at(-0.02, 0.082, 0.037), at(-0.017, 0.074, 0.039), at(-0.006, 0.076, 0.03)], 0.0026, RUBBER, { segments: 7, sides: 4 });
    }
    // One lace of the other is undone, and it is happy that way.
    if (name === "orange") toy.strand([at(0.018, 0.072, 0.022), at(0.034, 0.064, 0.044), at(0.027, 0.042, 0.073), at(0.034, 0.022, 0.09), at(0.018, 0.008, 0.095)], 0.0026, RUBBER, { segments: 9, sides: 4 });
    const front: Where = [Math.sin(turn), 0.35, Math.cos(turn)];
    toy.on(`${name} eyes`, at(0.002, 0.048, 0.062), name).eye(shoe.touch(at(-0.0165, 0.045, 0.03), front), 0.0098).eye(shoe.touch(at(0.0215, 0.045, 0.03), front), 0.0098);
    toy.on(name).smile(shoe.touch(at(0.0025, 0.034, 0.03), front), 0.0062, INK);
    for (const across of [-0.0275, 0.0325]) toy.stick(new THREE.SphereGeometry(1, 7, 4).scale(0.0062, 0.004, 0.001), "#ffb09a", shoe.touch(at(across, 0.034, 0.03), front));
  }

  // The small one looks out behind, over the edge. Half of it is after one, and half after the other.
  const baby: Where = [0.049, 0.097, -0.041];
  toy.on("baby", baby, "teal");
  const [bx, by, bz] = baby;
  const small = new SoftBody([
    { at: [bx - 0.0065, by + 0.004, bz], size: [0.0125, 0.021, 0.0125], color: ORANGE },
    { at: [bx + 0.0065, by + 0.004, bz], size: [0.0125, 0.021, 0.0125], color: TEAL, melt: 0.004 },
    { at: [bx, by - 0.012, bz + 0.009], size: [0.0135, 0.012, 0.015], color: TEAL, melt: 0.008 },
  ], 0.0092, ORANGE);
  toy.body(small);
  for (const side of [-1, 1]) toy.stick(new THREE.SphereGeometry(0.0036, 7, 5).scale(1, 1.15, 0.5), INK, small.touch([bx + side * 0.0068, by + 0.0125, 0], [0, 0, -1]), { stuff: "gloss" }).stick(new THREE.SphereGeometry(0.0013, 5, 3), "#ffffff", { at: small.touch([bx + side * 0.0068 + 0.001, by + 0.0145, 0], [0, 0, -1]).at.add(new THREE.Vector3(0, 0, -0.0016)), out: new THREE.Vector3(0, 0, -1) }, { stuff: "gloss" });
  // Its sole hangs over the edge, clean.
  const sole = new THREE.Shape().moveTo(-0.021, -0.012).bezierCurveTo(-0.022, 0.006, -0.012, 0.016, 0.004, 0.0155).bezierCurveTo(0.022, 0.014, 0.023, 0.002, 0.021, -0.012).bezierCurveTo(0.016, -0.0175, -0.016, -0.0175, -0.021, -0.012);
  toy.slab(sole, 0.007, RUBBER, [bx, by - 0.016, bz - 0.0145], { round: 0.0025, curves: 4 });
  toy.print([0.036, 0.021], [250, 146], writing(["never been", "outside"], "#1f7f78"), [bx, by - 0.0165, bz - 0.0183], { turn: Math.PI });

  return toy.finish((joint, { life, trick }) => {
    // One, the other, and then somebody much smaller.
    const press = (from: number) => hold(trick, from, from + 0.42, 0.14);
    for (const [name, from, every] of [["orange", 0, 4.3], ["teal", 0.6, 5.1]] as const) {
      const flat = press(from) * 0.24 - wobble(trick, from + 0.4) * 0.09;
      joint(name).scale.set(1 + flat * 0.35, 1 - flat + breathe(life, 0.01, every), 1 + flat * 0.35);
      joint(`${name} eyes`).scale.y = Math.min(blink(life, every), 1 - 0.9 * press(from));
    }
    joint("orange").rotation.z = -0.1 * hold(trick, 1.35, 2.7, 0.3);
    joint("teal").rotation.z = 0.02 * hold(trick, 1.35, 2.7, 0.3);
    const hop = Math.max(0, Math.sin((trick - 1.3) * Math.PI * 2)) * (trick > 1.3 && trick < 2.8 ? 1 : 0);
    joint("baby").position.y += hop * 0.02 + breathe(life, 0.0015, 2.3);
    joint("baby").rotation.z = Math.sin((trick - 1.3) * Math.PI) * 0.16 * hold(trick, 1.3, 2.8);
  }, { seconds: 3, still: 1.55, isStill, turn: 0.55 });
};

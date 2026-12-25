import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const TAPES = ["#d9974f", "#e8ac62", "#c98440", "#f0bb74"];
const PAPER = "#fff3d2";
const RED = "#cf3a2c";
const MIDDLE: Where = [0, 0.077, 0];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const size: Where = [0.078, 0.068, 0.066];
  const box = new SoftBody([{ at: MIDDLE, size, boxy: 0.14 }], 0.0185, TAPES[0]!);
  toy.on("ball", [0, 0, 0]).body(box);
  // Tape, and then more tape. Each piece lies on the last one.
  const [along, out] = [new THREE.Vector3(), new THREE.Vector3()];
  const tape = (axis: Where, off: number, wide: number, color: string, over: number, from = 0, to = 1) => {
    const [normal, side] = [new THREE.Vector3(...axis).normalize(), new THREE.Vector3()];
    side.crossVectors(normal, Math.abs(normal.y) > 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(side, normal);
    const [positions, normals, index, uv] = [[] as number[], [] as number[], [] as number[], [] as number[]];
    const count = 26;
    for (let i = 0; i <= count; i++) {
      const angle = (from + (to - from) * (i / count)) * Math.PI * 2;
      out.copy(side).multiplyScalar(Math.cos(angle)).addScaledVector(up, Math.sin(angle));
      for (const edge of [-1, 1]) {
        const way = along.copy(out).multiplyScalar(0.08).addScaledVector(normal, off + edge * wide / 2).normalize().toArray() as unknown as Where;
        const spot = box.touch(MIDDLE, way);
        positions.push(...spot.at.addScaledVector(spot.out, over).toArray());
        normals.push(...spot.out.toArray());
        uv.push(i, edge);
      }
      if (i < count) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    toy.add(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3)).setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3)).setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)).setIndex(index), color);
  };
  for (const [i, [axis, off, wide]] of ([[[1, 0.25, 0.1], 0.03, 0.036], [[0.2, 1, -0.3], 0.038, 0.034], [[1, -0.9, 0.2], -0.034, 0.036], [[0.9, 1, 0.3], 0.035, 0.034], [[-0.2, 1, 0.35], -0.041, 0.034], [[1, 0.1, 0.1], -0.058, 0.032]] as const).entries()) tape(axis, off, wide, TAPES[(i + 1) % 4]!, 0.0016 + i * 0.0011);
  // An end that has come loose. It always does.
  toy.on("end", [0.05, 0.128, 0.03], "ball").strand([[0.04, 0.128, 0.03], [0.056, 0.14, 0.031], [0.071, 0.139, 0.029], [0.074, 0.127, 0.028], [0.065, 0.123, 0.028]], (t) => 0.0068 - t * 0.0015, TAPES[3]!, { segments: 9, sides: 4 });

  // Out of a gap in it somebody looks.
  toy.on("ball");
  const gap = box.touch([0, 0.074, 0]);
  toy.stick(new THREE.SphereGeometry(1, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(0.0415, 0.0175, 0.0098), "#4a3148", gap, { sunk: 0.001 });
  const inside = { at: gap.at.clone().add(new THREE.Vector3(0, 0, 0.0085)), out: gap.out };
  toy.on("eyes", inside.at.toArray(), "ball");
  for (const side of [-1, 1]) {
    const spot = { at: inside.at.clone().add(new THREE.Vector3(side * 0.0185, 0, -0.0008)), out: inside.out };
    toy.stick(new THREE.SphereGeometry(0.0125, 12, 8).scale(1, 1.05, 0.36), "#fffaf0", spot, { stuff: "gloss" });
    toy.eye({ at: spot.at.clone().add(new THREE.Vector3(-side * 0.0015, 0, 0.0035)), out: spot.out }, 0.0082, { tall: 1.1 });
  }

  const sheet = (lines: readonly string[]) => writing(lines, RED, PAPER);
  const label = (wide: number, high: number, dots: readonly [number, number], lines: readonly string[], through: Where, from: Where, lean: number) => {
    const spot = box.touch(through, from);
    const at = spot.at.addScaledVector(new THREE.Vector3(...from), 0.0102);
    toy.print([wide, high], dots, sheet(lines), at.toArray(), { turn: Math.atan2(from[0], from[2]), tilt: from[1] ? -from[1] * Math.PI / 2 : 0, lean, round: 0.105, isBall: true });
  };
  toy.on("ball");
  const warning = ["DO NOT", "throw away"];
  label(0.072, 0.034, [152, 72], warning, [0, 0.114, 0], [0, 0, 1], 0.07);
  label(0.07, 0.046, [104, 68], warning, [0, 0.082, 0], [0, 0, -1], -0.08);
  label(0.06, 0.044, [104, 76], warning, [0, 0.08, 0], [1, 0, 0], 0.06);
  label(0.06, 0.044, [104, 76], warning, [0, 0.08, 0], [-1, 0, 0], -0.1);
  label(0.068, 0.05, [104, 84], warning, [0, 0.1, 0], [0, 1, 0], 0);
  toy.print([0.076, 0.052], [152, 104], writing(["there's another", "at Grandma's"], "#fff3d2", "#6a4560"), [0, box.touch(MIDDLE, [0, -1, 0]).at.y - 0.0125, 0], { tilt: Math.PI / 2, round: 0.11, isBall: true });

  // Its song, which gets out all the same.
  for (const [i, [x, color]] of ([[-0.036, "#e2453b"], [0.034, "#2f8fbf"], [0.002, "#49a35e"]] as const).entries()) {
    const at: Where = [x, 0.128, 0.018];
    toy.on(`note ${i}`, at).ball([0.0078, 0.006, 0.0045], color, at, { lean: 0.35, around: 8 }).strand([[x + 0.0062, 0.129, 0.018], [x + 0.0062, 0.152, 0.018], [x + 0.015, 0.145, 0.018]], 0.0019, color, { segments: 4, sides: 4 });
  }
  toy.on("ball").add(new THREE.TorusGeometry(0.0055, 0.0013, 4, 7, Math.PI * 0.8).rotateZ(Math.PI * 1.1), INK, [0, gap.at.y - 0.0205, gap.at.z + 0.008]);

  return toy.finish((joint, { life, trick }) => {
    const sings = hold(trick, 0, 4, 0.3);
    const beat = Math.sin(trick * Math.PI * 2 * 0.9);
    joint("ball").rotation.z = beat * 0.075 * sings;
    joint("ball").scale.set(1 + breathe(life, 0.005) + sings * 0.02 * Math.abs(beat), 1 + breathe(life, 0.007) - sings * 0.035 * Math.abs(beat), 1 + breathe(life, 0.005));
    joint("eyes").position.x += breathe(life, 0.0018, 6.4) * (1 - sings);
    joint("eyes").scale.y = Math.min(blink(life, 5), 1 - 0.8 * hold(trick, 0.4, 3.6));
    joint("end").rotation.z = breathe(life, 0.12, 2.9) + beat * 0.25 * sings;
    for (let i = 0; i < 3; i++) {
      const gone = Math.min(1, Math.max(0, (trick - 0.25 - i * 0.75) / 1.9));
      const note = joint(`note ${i}`);
      note.scale.setScalar(Math.max(0.001, Math.sin(Math.PI * gone) ** 0.5 * 1.25));
      note.position.add(new THREE.Vector3(Math.sin(gone * 5 + i * 2) * 0.012, gone * 0.062, 0));
      note.rotation.z = Math.sin(gone * 6 + i) * 0.25;
    }
  }, { seconds: 4.2, still: 1.55, isStill });
};

import * as THREE from "three";
import { smoothstep } from "../engine/math.ts";
import { plain, put, type Workbench } from "../world/workshop.ts";

// Everybody on the line is a rubber duck, and all of them came out of the same mould. What people of these years call each
// other goes with the colour, and in the years where it gets serious everybody is plain yellow.

export const DUCK_IDS = ["bear", "bull", "whale", "dog", "moon", "crab", "shill", "coldStorage", "hodler", "newcomer"] as const;
export type DuckId = (typeof DUCK_IDS)[number];
export const DUCK_COLORS: Record<DuckId, string> = { bear: "#e0503c", bull: "#4fb85e", whale: "#3f86dc", dog: "#f09a3e", moon: "#f1ecf6", crab: "#f78db3", shill: "#2fb9ac", coldStorage: "#a6daf2", hodler: "#9c7ad6", newcomer: "#ffcb2e" };
/** The ball that a head is, from where it sits on the body. */
export const HEAD = { radius: 0.29, y: 0.2 };
const [INK, WHITE, BILL, UNDER_BILL] = ["#241a22", "#ffffff", "#ff8f2b", "#e2691f"] as const;
type Three = readonly [x: number, y: number, z: number];

/** Half as wide, tall and long as its body is, and how high its middle. */
const BODY = { wide: 0.34, tall: 0.25, long: 0.36, y: 0.245 };
const [AROUND, DOWN] = [40, 28] as const;
/** A boat with its tail in the air and a neck, in one piece: two would have a line between them. */
export function duckBody(): THREE.BufferGeometry {
  const shape = new THREE.SphereGeometry(1, AROUND, DOWN);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const tail = smoothstep(0.3, 1, -z) * smoothstep(-0.8, 0.3, y);
    const chest = smoothstep(0.1, 1, z) * smoothstep(-0.9, 0.1, y) * (1 - smoothstep(0.5, 1, y));
    // It sits on something flat.
    const up = y > 0 ? y * BODY.tall : Math.max(y * BODY.tall, -0.235);
    const neck = y > 0 ? smoothstep(0.62, 0.3, Math.hypot(x, z - 0.12)) : 0;
    const high = BODY.y + up + tail * tail * 0.23 + chest * 0.03;
    at.setXYZ(i, x * BODY.wide * (1 - tail * 0.7) * (1 + chest * 0.05), high + (0.56 - high) * neck, z * BODY.long * (1 + tail * 0.2) + chest * 0.02 - 0.03);
  }
  shape.computeVertexNormals();
  // Where the sphere is sewn together its two edges have to be lit alike.
  const normal = shape.getAttribute("normal");
  for (let row = 0; row <= DOWN; row++) {
    const [one, other] = [row * (AROUND + 1), row * (AROUND + 1) + AROUND];
    const both = new THREE.Vector3().fromBufferAttribute(normal, one).add(new THREE.Vector3().fromBufferAttribute(normal, other)).normalize();
    for (const i of [one, other]) normal.setXYZ(i, both.x, both.y, both.z);
  }
  return plain(shape, 0.4);
}
/** A wing as it was moulded on its side: a drop with the tip up at the back. */
export const duckWing = (side: -1 | 1): THREE.BufferGeometry => {
  const shape = new THREE.SphereGeometry(1, 22, 16);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const tip = Math.max(0, -z);
    at.setXYZ(i, x * 0.05, y * 0.12 * (1 - tip * tip * 0.75) + tip * tip * 0.13, z * 0.2);
  }
  shape.computeVertexNormals();
  return put(plain(shape, 0.4), side * 0.318, 0.265, -0.02, { lean: side * 0.16, turn: side * -0.08 });
};
/** The same wing for somebody who does something with it. It hangs down from its shoulder, which is the origin. */
export const duckArm = (): THREE.BufferGeometry => {
  const shape = new THREE.SphereGeometry(1, 18, 14);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, y, z] = [at.getX(i), at.getY(i), at.getZ(i)];
    const tip = Math.max(0, -y);
    at.setXYZ(i, x * 0.055, y * 0.17 - 0.12, z * 0.115 * (1 - tip * tip * 0.55));
  }
  shape.computeVertexNormals();
  return plain(shape, 0.4);
};

/** Something flat on the front of the head, `up` from its middle. */
const onFace = (radii: Three, round: readonly [around: number, down: number], x: number, up: number, out: number) => {
  const { radius, y } = HEAD;
  const z = Math.sqrt(Math.max(0, radius * radius - x * x - up * up));
  const facing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(x, up, z).normalize());
  const share = (radius + out) / radius;
  // The rest of it would be inside the head.
  const cap = new THREE.SphereGeometry(1, ...round, 0, Math.PI * 2, 0, Math.PI * 0.62).rotateX(Math.PI / 2);
  return plain(cap.scale(...radii).applyQuaternion(facing).translate(x * share, y + up * share, z * share), 0.4);
};
/** Half of a bill: as wide as a hand, a little up at its tip and at its corners. */
const lip = (wide: number, thick: number, long: number, y: number, z: number) => {
  const shape = new THREE.SphereGeometry(1, 24, 14);
  const at = shape.getAttribute("position");
  for (let i = 0; i < at.count; i++) {
    const [x, up, out] = [at.getX(i), at.getY(i), at.getZ(i)];
    at.setXYZ(i, x * wide, up * thick + x * x * 0.034 + Math.max(0, out) ** 2 * 0.026, out * long);
  }
  shape.computeVertexNormals();
  return plain(shape.translate(0, y, z), 0.4);
};
/** Points all over her: her body, her head, her bill, and her wings as they hang down. For a duck a metre tall. */
export function duckSkin(neck: number, shoulder: Three): readonly THREE.Vector3[] {
  const { radius, y } = HEAD;
  const head = [new THREE.SphereGeometry(radius * 1.02, 16, 12).translate(0, y, 0), ...upperAndUnder()].map((shape) => shape.translate(0, neck, 0));
  const wings = ([-1, 1] as const).flatMap((side) => [duckWing(side), duckArm().translate(side * shoulder[0], shoulder[1], shoulder[2])]);
  return [duckBody(), ...head, ...wings].flatMap((shape) => {
    const at = shape.getAttribute("position");
    return Array.from({ length: at.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(at, i));
  });
}
const upperAndUnder = () => [lip(0.142, 0.042, 0.16, HEAD.y - 0.035, HEAD.radius - 0.045), lip(0.112, 0.03, 0.118, HEAD.y - 0.084, HEAD.radius - 0.055)] as const;
/** What one sees of a duck who lies on her side: the seam round her flat base, and the stopper in it. */
export function duckUnderside(bench: Workbench): void {
  const { outer, wide, stopper, high } = UNDERSIDE;
  const ring = [[outer - wide, 0], [outer - wide, -high], [outer, -high], [outer, 0]].map(([x, y]) => new THREE.Vector2(x, y));
  const at = [0, BODY.y - 0.235, -0.03] as const;
  bench.add("gloss", plain(new THREE.LatheGeometry(ring, 22).translate(...at), 0.4));
  bench.add("gloss", plain(new THREE.CylinderGeometry(stopper, stopper * 0.9, high * 1.8, 16, 1).translate(at[0], at[1] - high * 0.9, at[2]), 0.4), UNDER_BILL);
}
/** Metres. */
const UNDERSIDE = { outer: 0.11, wide: 0.055, stopper: 0.04, high: 0.004 };
/** Round, in the colour of its body, with a bill and two eyes that are painted on. */
export function duckHead(bench: Workbench): void {
  const { radius, y } = HEAD;
  for (const side of [-1, 1]) {
    bench.add("gloss", onFace([0.044, 0.056, 0.014], [16, 5], side * 0.118, 0.062, 0), INK);
    bench.add("gloss", onFace([0.016, 0.018, 0.007], [10, 4], side * 0.118 - 0.013, 0.083, 0.013), WHITE);
  }
  bench.add("gloss", plain(new THREE.SphereGeometry(1, 34, 24).scale(radius * 1.02, radius * 0.97, radius).translate(0, y, 0), 0.5));
  // Two lips. Under the upper one there is shadow, and that is what makes it a bill.
  const [upper, under] = upperAndUnder();
  bench.add("gloss", upper, BILL).add("gloss", under, UNDER_BILL);
}

const known = new Map<number, DuckId>();
const painted = DUCK_IDS.map((id) => ({ id, color: new THREE.Color(DUCK_COLORS[id]) }));
/** Who has nearly this colour, so that a duck who comes back is the same one. */
export function duckWith(color: THREE.Color): DuckId {
  const key = color.getHex();
  let id = known.get(key);
  if (id) return id;
  const away = ({ color: own }: { color: THREE.Color }) => (own.r - color.r) ** 2 + (own.g - color.g) ** 2 + (own.b - color.b) ** 2;
  known.set(key, (id = painted.reduce((best, other) => (away(other) < away(best) ? other : best)).id));
  return id;
}

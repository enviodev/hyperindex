import * as THREE from "three";
import { Random } from "../engine/math.ts";
import { litByHalls } from "../world/hall-light.ts";
import { toySurface } from "../world/toys.ts";

const KNOTS = 8;
const SIDES = 5;
/** How far the comb reaches, and a finger, which has no teeth, is no wider. */
const COMB = 0.034;
const SPRINGS_BACK = { tangled: 26, combed: 70 };
const FALLS = 1.5;
const STEP = 1 / 90;

/** One fat lock of wool, in the space of the toy it grows on. */
export interface Lock {
  root: readonly [x: number, y: number, z: number];
  /** The way it leaves the head. */
  out: readonly [x: number, y: number, z: number];
  long: number;
  thick: number;
  color: THREE.ColorRepresentation;
}
/** What hair can't go into. */
export interface Lump {
  at: readonly [x: number, y: number, z: number];
  radius: number;
}
interface Strand extends Lock {
  knots: THREE.Vector3[];
  before: THREE.Vector3[];
  /** Where each knot would like to be: in a tangle, and combed. */
  tangle: THREE.Vector3[];
  sleek: THREE.Vector3[];
  /** 1 as it was found, 0 once it has been combed. */
  tangled: number;
}

/**
 * Hair to comb. Whatever is under the comb goes with it at once, however quick the hand is, and falls back into
 * place afterwards, a little tidier each time. Add `mesh` to the toy, and call `stroke` and `update` from its own.
 */
export class Mane {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly strands: Strand[];
  private readonly lumps: readonly Lump[];
  private readonly facedBefore = new THREE.Quaternion();
  private isNew = true;
  private left = 0;

  constructor(locks: readonly Lock[], lumps: readonly Lump[], seed: string) {
    this.lumps = lumps;
    const random = new Random(seed);
    this.strands = locks.map((lock) => {
      const sleek = lay(lock, 1);
      const wild = lay({ ...lock, out: [lock.out[0] + random.range(-0.6, 0.6), lock.out[1] + random.range(0.2, 0.9), lock.out[2] + random.range(-0.4, 0.6)] }, 0.55);
      const [phase, wide] = [random.range(0, 6), lock.long * random.range(0.09, 0.15)];
      const tangle = wild.map((knot, i) => knot.clone().add(new THREE.Vector3(Math.sin(phase + i * 1.9), Math.cos(phase * 2 + i * 1.6) * 0.7, Math.cos(phase + i * 2.1)).multiplyScalar((wide * i) / KNOTS)));
      for (const knots of [sleek, tangle]) for (const knot of knots) this.keepOut(knot, lock.thick);
      return { ...lock, sleek, tangle, tangled: 1, knots: tangle.map((knot) => knot.clone()), before: tangle.map((knot) => knot.clone()) };
    });
    const material = toySurface("knit", { fuzz: 0.7 });
    litByHalls(material);
    this.mesh = new THREE.Mesh(this.weave(), material);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    // It never keeps still for long enough to measure it.
    this.mesh.frustumCulled = false;
    this.shape();
  }
  /** 0 as it was found, 1 when every lock lies as it should. */
  get tidiness(): number {
    return 1 - this.strands.reduce((sum, { tangled }) => sum + tangled, 0) / this.strands.length;
  }
  /** The comb is at `at` and has moved by `by`, both in the space of the toy. Returns how many locks it went through. */
  stroke(at: THREE.Vector3, by: THREE.Vector3): number {
    let through = 0;
    for (const strand of this.strands) {
      let most = 0;
      for (const [i, knot] of strand.knots.entries()) {
        if (i === 0) continue;
        const near = 1 - knot.distanceTo(at) / (COMB + strand.thick);
        if (near <= 0) continue;
        const share = Math.min(1, near * 2.2);
        most = Math.max(most, share);
        knot.addScaledVector(by, share * 0.92);
        // It goes along with the comb and isn't thrown by it.
        strand.before[i]!.addScaledVector(by, share * 0.8);
      }
      if (most === 0) continue;
      through++;
      strand.tangled = Math.max(0, strand.tangled - most * by.length() * 5);
    }
    return through;
  }
  /** Somebody blows into it. */
  ruffle(amount: number): void {
    for (const [s, strand] of this.strands.entries()) {
      strand.tangled = Math.min(1, strand.tangled + amount * 0.25);
      for (const [i, before] of strand.before.entries()) before.add(new THREE.Vector3(Math.sin(s * 2.1) * 0.4, -1, -0.5).multiplyScalar((amount * 0.012 * i) / KNOTS));
    }
  }
  /** Takes the length of the last frame. */
  update(dt: number): void {
    this.mesh.updateWorldMatrix(true, false);
    const faces = this.mesh.getWorldQuaternion(new THREE.Quaternion());
    // What it leaves behind when the toy is turned under it.
    const back = this.isNew ? new THREE.Quaternion() : faces.clone().invert().multiply(this.facedBefore);
    this.isNew = false;
    this.facedBefore.copy(faces);
    const down = new THREE.Vector3(0, -1, 0).applyQuaternion(faces.clone().invert());
    const behind = new THREE.Vector3();
    for (const { knots, before } of this.strands) {
      for (let i = 1; i < KNOTS; i++) {
        const share = (0.75 * i) / (KNOTS - 1);
        for (const point of [knots[i]!, before[i]!]) point.lerp(behind.copy(point).applyQuaternion(back), share);
      }
    }
    this.left = Math.min(this.left + dt, 0.1);
    for (; this.left >= STEP; this.left -= STEP) for (const strand of this.strands) this.step(strand, down);
    this.shape();
  }
  private step({ knots, before, tangle, sleek, tangled, long, thick }: Strand, down: THREE.Vector3): void {
    const [goal, moved] = [new THREE.Vector3(), new THREE.Vector3()];
    const stiff = SPRINGS_BACK.combed + (SPRINGS_BACK.tangled - SPRINGS_BACK.combed) * tangled;
    for (let i = 1; i < KNOTS; i++) {
      const [knot, last] = [knots[i]!, before[i]!];
      goal.lerpVectors(sleek[i]!, tangle[i]!, tangled);
      moved.subVectors(knot, last).multiplyScalar(0.94);
      last.copy(knot);
      knot.add(moved).addScaledVector(goal.sub(knot), stiff * STEP ** 2 * (1.6 - i / KNOTS)).addScaledVector(down, FALLS * STEP ** 2);
    }
    const apart = long / (KNOTS - 1);
    for (let times = 0; times < 3; times++) {
      for (let i = 1; i < KNOTS; i++) {
        const [one, other] = [knots[i - 1]!, knots[i]!];
        const along = goal.subVectors(other, one);
        const off = 1 - apart / Math.max(1e-5, along.length());
        if (i > 1) one.addScaledVector(along, off * 0.5);
        other.addScaledVector(along, i > 1 ? -off * 0.5 : -off);
      }
    }
    for (let i = 1; i < KNOTS; i++) this.keepOut(knots[i]!, thick * 0.6);
  }
  private keepOut(knot: THREE.Vector3, thick: number): void {
    const away = new THREE.Vector3();
    for (const { at, radius } of this.lumps) {
      const least = radius + thick;
      if (away.set(knot.x - at[0], knot.y - at[1], knot.z - at[2]).lengthSq() < least * least) knot.addScaledVector(away, least / Math.max(1e-5, away.length()) - 1);
    }
  }

  private weave(): THREE.BufferGeometry {
    const [count, rings] = [this.strands.length, KNOTS + 1];
    const points = count * rings * (SIDES + 1);
    const [own, uv, index] = [new Float32Array(points * 4), new Float32Array(points * 2), [] as number[]];
    for (const [s, { color, long }] of this.strands.entries()) {
      const { r, g, b } = new THREE.Color(color);
      for (let ring = 0; ring < rings; ring++) {
        for (let side = 0; side <= SIDES; side++) {
          const at = (s * rings + ring) * (SIDES + 1) + side;
          own.set([r, g, b, 0], at * 4);
          uv.set([side / SIDES * 0.25 + s * 0.37, (ring / KNOTS) * long * 3], at * 2);
          if (ring < rings - 1 && side < SIDES) index.push(at, at + 1, at + SIDES + 1, at + 1, at + SIDES + 2, at + SIDES + 1);
        }
      }
    }
    return new THREE.BufferGeometry()
      .setAttribute("position", new THREE.BufferAttribute(new Float32Array(points * 3), 3))
      .setAttribute("normal", new THREE.BufferAttribute(new Float32Array(points * 3), 3))
      .setAttribute("aOwn", new THREE.BufferAttribute(own, 4))
      .setAttribute("uv", new THREE.BufferAttribute(uv, 2))
      .setIndex(index);
  }
  /** Puts the wool round the knots: fat in the middle, and a point at the end. */
  private shape(): void {
    const { geometry } = this.mesh;
    const [position, normal] = [geometry.getAttribute("position"), geometry.getAttribute("normal")];
    const [along, across, up, out, middle] = [0, 1, 2, 3, 4].map(() => new THREE.Vector3()) as [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3];
    let at = 0;
    for (const { knots, thick, out: leaves } of this.strands) {
      across.set(leaves[2] + 0.13, 0.21, -leaves[0] + 0.07);
      for (let ring = 0; ring <= KNOTS; ring++) {
        const i = Math.min(ring, KNOTS - 1);
        along.subVectors(knots[Math.min(KNOTS - 1, i + 1)]!, knots[Math.max(0, i - 1)]!).normalize();
        // Taken along from ring to ring, so that the wool doesn't twist.
        across.addScaledVector(along, -across.dot(along)).normalize();
        up.crossVectors(along, across);
        const t = ring / KNOTS;
        const wide = thick * (ring === KNOTS ? 0 : 0.72 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.15)) - t * 0.35);
        middle.copy(knots[i]!).addScaledVector(along, ring === KNOTS ? thick * 0.9 : 0);
        for (let side = 0; side <= SIDES; side++, at++) {
          const angle = (side / SIDES) * Math.PI * 2;
          out.copy(across).multiplyScalar(Math.cos(angle)).addScaledVector(up, Math.sin(angle));
          position.setXYZ(at, middle.x + out.x * wide, middle.y + out.y * wide, middle.z + out.z * wide);
          if (ring === KNOTS) out.lerp(along, 0.8).normalize();
          normal.setXYZ(at, out.x, out.y, out.z);
        }
      }
    }
    position.needsUpdate = normal.needsUpdate = true;
  }
}
/** Out of the head and then down, as far as `falls`. */
function lay({ root, out, long }: Lock, falls: number): THREE.Vector3[] {
  const way = new THREE.Vector3(...out).normalize();
  const knots = [new THREE.Vector3(...root)];
  for (let i = 1; i < KNOTS; i++) {
    const drop = Math.min(1, (i / KNOTS) * 1.8) * falls;
    knots.push(knots[i - 1]!.clone().addScaledVector(way.clone().lerp(new THREE.Vector3(way.x * 0.12, -1, way.z * 0.12), drop).normalize(), long / (KNOTS - 1)));
  }
  return knots;
}

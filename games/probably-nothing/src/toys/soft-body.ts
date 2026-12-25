import * as THREE from "three";

// One smooth skin over a few eggs and sausages, as a stuffed toy has. Where two of them meet there is no
// edge, so there is no ink there either.

export type Where = readonly [x: number, y: number, z: number];

interface Dyed {
  color?: THREE.ColorRepresentation;
  /** Metres over which it melts into what came before it. */
  melt?: number;
  /** Taken away instead. Its colour is what one sees inside. */
  isHole?: boolean;
}
export interface Egg extends Dyed {
  at: Where;
  /** From the middle to each side. */
  size: Where;
  tilt?: number;
  lean?: number;
  turn?: number;
  /** 0 for an egg, up to 1 for a box with soft corners. */
  boxy?: number;
}
export interface Sausage extends Dyed {
  from: Where;
  to: Where;
  /** How fat it is at each end. */
  fat: readonly [number, number];
}
export type Lump = Egg | Sausage;
/** A soft spot of another colour, such as a cheek. */
export interface Blush {
  at: Where;
  radius: number;
  color: THREE.ColorRepresentation;
}
export interface Spot {
  at: THREE.Vector3;
  out: THREE.Vector3;
}

type Distance = (point: THREE.Vector3) => number;
function distanceTo(lump: Lump): Distance {
  if ("from" in lump) {
    const [from, along, local] = [new THREE.Vector3(...lump.from), new THREE.Vector3(...lump.to).sub(new THREE.Vector3(...lump.from)), new THREE.Vector3()];
    const [near, far] = lump.fat;
    const length = along.lengthSq();
    return (point) => {
      local.copy(point).sub(from);
      const t = THREE.MathUtils.clamp(local.dot(along) / length, 0, 1);
      return local.addScaledVector(along, -t).length() - THREE.MathUtils.lerp(near, far, t);
    };
  }
  const { tilt = 0, lean = 0, turn = 0, boxy = 0 } = lump;
  const [x, y, z] = lump.size;
  const back = new THREE.Matrix4().makeRotationY(turn).multiply(new THREE.Matrix4().makeRotationZ(lean)).multiply(new THREE.Matrix4().makeRotationX(tilt)).setPosition(...lump.at).invert();
  const [local, power] = [new THREE.Vector3(), 2 + boxy * 6];
  const least = Math.min(x, y, z);
  // Most are eggs, and powers are slow.
  if (boxy === 0) return (point) => {
    local.copy(point).applyMatrix4(back);
    const reach = Math.hypot(local.x / x, local.y / y, local.z / z);
    return reach < 1e-3 ? -least : ((reach - 1) * reach) / Math.hypot(local.x / (x * x), local.y / (y * y), local.z / (z * z));
  };
  return (point) => {
    local.copy(point).applyMatrix4(back);
    const [a, b, c] = [Math.abs(local.x / x), Math.abs(local.y / y), Math.abs(local.z / z)];
    const reach = (a ** power + b ** power + c ** power) ** (1 / power);
    if (reach < 1e-3) return -least;
    // How fast `reach` grows here, which makes it nearly metres.
    const steep = Math.hypot((a / reach) ** (power - 1) / x, (b / reach) ** (power - 1) / y, (c / reach) ** (power - 1) / z);
    return (reach - 1) / steep;
  };
}

export class SoftBody {
  readonly geometry: THREE.BufferGeometry;
  private readonly lumps: readonly { distance: Distance; melt: number; isHole: boolean; color: THREE.Color }[];
  private readonly blushes: readonly Blush[];
  /** `cell` is about how long the side of a triangle is. */
  constructor(lumps: readonly Lump[], cell: number, color: THREE.ColorRepresentation, blushes: readonly Blush[] = []) {
    this.lumps = lumps.map((lump) => ({ distance: distanceTo(lump), melt: lump.melt ?? 0.02, isHole: lump.isHole ?? false, color: new THREE.Color(lump.color ?? color) }));
    this.blushes = blushes;
    this.geometry = this.skin(boundsOf(lumps).expandByScalar(cell * 1.6), cell);
  }
  distance(point: THREE.Vector3): number {
    let nearest = Infinity;
    for (const { distance, melt, isHole } of this.lumps) {
      const next = distance(point);
      if (nearest === Infinity) nearest = next;
      else {
        const [a, b] = isHole ? [-nearest, next] : [nearest, next];
        const mixed = THREE.MathUtils.clamp(0.5 + (a - b) / (2 * melt), 0, 1);
        const joined = THREE.MathUtils.lerp(a, b, mixed) - melt * mixed * (1 - mixed);
        nearest = isHole ? -joined : joined;
      }
    }
    return nearest;
  }
  out(point: THREE.Vector3): THREE.Vector3 {
    // Four corners of a cube say as much as its six sides.
    const [slope, probe] = [new THREE.Vector3(), new THREE.Vector3()];
    for (const [x, y, z] of [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]] as const) {
      const far = this.distance(probe.set(point.x + x * 8e-4, point.y + y * 8e-4, point.z + z * 8e-4));
      slope.set(slope.x + x * far, slope.y + y * far, slope.z + z * far);
    }
    return slope.normalize();
  }
  /** Where somebody coming from far off in this direction touches it. */
  touch(through: Where, from: Where = [0, 0, 1]): Spot {
    const way = new THREE.Vector3(...from).normalize();
    const at = new THREE.Vector3(...through).addScaledVector(way, 0.3);
    for (let i = 0; i < 90; i++) {
      const left = this.distance(at);
      if (left < 1e-4) break;
      at.addScaledVector(way, -left * 0.8);
    }
    return { at, out: this.out(at) };
  }
  private colorAt(point: THREE.Vector3, into: THREE.Color): THREE.Color {
    let sum = 0;
    into.setRGB(0, 0, 0);
    for (const { distance, color } of this.lumps) {
      const share = Math.exp(-Math.abs(distance(point)) / 0.0022) + 1e-9;
      sum += share;
      into.r += color.r * share;
      into.g += color.g * share;
      into.b += color.b * share;
    }
    into.multiplyScalar(1 / sum);
    for (const { at, radius, color } of this.blushes) into.lerp(new THREE.Color(color), 0.85 * THREE.MathUtils.smoothstep(1 - point.distanceTo(new THREE.Vector3(...at)) / radius, 0, 0.7));
    return into;
  }
  /** One point in every cube that the surface goes through, and a square across every edge that it cuts. */
  private skin(box: THREE.Box3, cell: number): THREE.BufferGeometry {
    const size = box.getSize(new THREE.Vector3());
    const [nx, ny, nz] = [Math.ceil(size.x / cell) + 1, Math.ceil(size.y / cell) + 1, Math.ceil(size.z / cell) + 1];
    const values = new Float32Array(nx * ny * nz);
    const point = new THREE.Vector3();
    const index = (i: number, j: number, k: number) => i + nx * (j + ny * k);
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) values[index(i, j, k)] = this.distance(point.set(box.min.x + i * cell, box.min.y + j * cell, box.min.z + k * cell));
    const points = new Map<number, number>();
    const [positions, normals, colors, triangles, dye] = [[] as number[], [] as number[], [] as number[], [] as number[], new THREE.Color()];
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const sum = new THREE.Vector3();
      let crossed = 0;
      for (const [a, b] of EDGES) {
        const [first, second] = [values[index(i + a[0], j + a[1], k + a[2])]!, values[index(i + b[0], j + b[1], k + b[2])]!];
        if (first < 0 === second < 0) continue;
        const t = first / (first - second);
        sum.add(point.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t));
        crossed++;
      }
      if (!crossed) continue;
      const at = sum.divideScalar(crossed).add(point.set(i, j, k)).multiplyScalar(cell).add(box.min);
      for (let turn = 0; turn < 3; turn++) at.addScaledVector(this.out(at), -THREE.MathUtils.clamp(this.distance(at), -cell / 2, cell / 2));
      points.set(index(i, j, k), positions.length / 3);
      positions.push(...at.toArray());
      normals.push(...this.out(at).toArray());
      colors.push(...this.colorAt(at, dye).toArray(), 0);
    }
    const square = (a: number, b: number, c: number, d: number, isTurned: boolean) => {
      const [p, q, r, s] = [a, b, c, d].map((at) => points.get(at)!) as [number, number, number, number];
      if (isTurned) triangles.push(p, r, q, p, s, r);
      else triangles.push(p, q, r, p, r, s);
    };
    for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const isInside = values[index(i, j, k)]! < 0;
      if (isInside !== values[index(i + 1, j, k)]! < 0) square(index(i, j - 1, k - 1), index(i, j, k - 1), index(i, j, k), index(i, j - 1, k), !isInside);
      if (isInside !== values[index(i, j + 1, k)]! < 0) square(index(i - 1, j, k - 1), index(i - 1, j, k), index(i, j, k), index(i, j, k - 1), !isInside);
      if (isInside !== values[index(i, j, k + 1)]! < 0) square(index(i - 1, j - 1, k), index(i, j - 1, k), index(i, j, k), index(i - 1, j, k), !isInside);
    }
    return new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3)).setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3)).setAttribute("aOwn", new THREE.Float32BufferAttribute(colors, 4)).setIndex(triangles);
  }
}
const CORNERS = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2] as const);
const EDGES = CORNERS.flatMap((a, i) => CORNERS.slice(i + 1).filter((b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) === 1).map((b) => [a, b] as const));
function boundsOf(lumps: readonly Lump[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const lump of lumps) {
    if (lump.isHole) continue;
    if ("from" in lump) for (const [end, fat] of [[lump.from, lump.fat[0]], [lump.to, lump.fat[1]]] as const) box.union(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...end), new THREE.Vector3().setScalar(fat * 2)));
    else {
      const isStraight = !lump.tilt && !lump.lean && !lump.turn;
      box.union(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...lump.at), isStraight ? new THREE.Vector3(...lump.size).multiplyScalar(2) : new THREE.Vector3().setScalar(Math.max(...lump.size) * (2 + (lump.boxy ?? 0)))));
    }
  }
  return box;
}

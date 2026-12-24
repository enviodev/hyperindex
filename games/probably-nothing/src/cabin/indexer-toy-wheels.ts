import * as THREE from "three";
import { approach, clamp } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { patch, readable } from "../world/toys.ts";
import { WHEELS } from "./indexer-toy-parts.ts";

/** Round each wheel: nothing, 1 to 9, and 0. */
const FACES = 11;
const MOST_WHEELS = 11;
/** Faces a second that can still be read. A faster wheel is painted as a blur, or it would flicker. */
const READABLE = 5;
/** Seconds without anything new, and it is no longer counting. */
const COUNTED = 0.12;

/** The most that this many wheels can say. */
export const mostOn = (wheels: number) => 10 ** wheels - 1;
/** Which face each wheel shows, from the left. No zeros before the number: those wheels are blank. */
export function facesOf(value: number, wheels: number): number[] {
  const digits = String(Math.min(Math.floor(value), mostOn(wheels)));
  return Array.from({ length: wheels }, (_, i) => {
    const digit = digits[i - wheels + digits.length];
    return digit === undefined ? 0 : digit === "0" ? FACES - 1 : Number(digit);
  });
}

/** How high one digit is, how round a wheel looks, and how much of it can be seen, in metres. */
const DIGIT = 0.047;
const ARC = { radius: 0.05, high: 0.066 };

/** Every face, one above the other. Beside them are the same faces going by too fast to read. */
function strip(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [256, 128 * FACES];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#f7ecd0";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `400 134px ${FONTS.hand}`;
  context.fillStyle = "#3a2218";
  context.strokeStyle = "#3a2218";
  context.lineWidth = 6;
  for (let face = 1; face < FACES; face++) {
    const at = [String(face % 10), 64, canvas.height * (1 - face / FACES) + 6] as const;
    context.fillText(...at);
    context.strokeText(...at);
  }
  for (const [x, width, strength] of [[162, 14, 0.3], [178, 28, 0.16], [208, 14, 0.3]] as const) {
    context.fillStyle = `rgba(60,36,26,${strength})`;
    context.fillRect(x, 0, width, canvas.height);
  }
  context.fillStyle = "rgba(120,80,40,.35)";
  for (const x of [0, 122, 128, 250]) context.fillRect(x, 0, 6, canvas.height);
  const map = canvasTexture(canvas);
  map.wrapT = THREE.RepeatWrapping;
  return map;
}
/** The wheel itself stands still. What is painted on it goes round: `aFace` is which of the two strips, and how far along it. */
function wheelPaint(): THREE.MeshStandardMaterial {
  const map = strip();
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.8, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.1, envMapIntensity: 0.4 });
  litByHalls(material);
  return patch(readable(material), "number-wheel", (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aFace;").replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv += aFace; vEmissiveMapUv += aFace;");
  });
}
/** The front of a wheel, one metre wide. */
function wheelShape(): THREE.BufferGeometry {
  const rows = 12;
  const [position, normal, uv, index]: number[][] = [[], [], [], []];
  const most = Math.asin(ARC.high / 2 / ARC.radius);
  for (let i = 0; i <= rows; i++) {
    const angle = (i / rows - 0.5) * 2 * most;
    for (const side of [0, 1]) {
      position!.push(side - 0.5, Math.sin(angle) * ARC.radius, (Math.cos(angle) - 1) * ARC.radius);
      normal!.push(0, Math.sin(angle), Math.cos(angle));
      uv!.push(side * 0.5, (angle * ARC.radius) / (DIGIT * FACES));
    }
    if (i < rows) index!.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const geometry = new THREE.BufferGeometry();
  for (const [name, array, size] of [["position", position!, 3], ["normal", normal!, 3], ["uv", uv!, 2]] as const) geometry.setAttribute(name, new THREE.Float32BufferAttribute(array, size));
  geometry.setAttribute("aFace", new THREE.InstancedBufferAttribute(new Float32Array(MOST_WHEELS * 2), 2));
  return geometry.setIndex(index!);
}

/** A row of number wheels. They roll to whatever they are told, and past it to nowhere. */
export class Wheels {
  readonly mesh: THREE.InstancedMesh;
  /** How far round each one is, in faces. */
  private turns: number[] = [];
  private goal = 0;
  /** How fast that goes up, in ones a second, and for how long it hasn't. */
  private rate = 0;
  private rise = 0;
  private sameFor = 1;
  private count = 0;

  constructor() {
    this.mesh = new THREE.InstancedMesh(wheelShape(), wheelPaint(), MOST_WHEELS);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.use(7);
  }
  /** More, narrower wheels for money. */
  use(count: number): void {
    if (count === this.count) return;
    this.count = count;
    this.turns = Array.from({ length: count }, () => 0);
    this.goal = this.rise = this.rate = 0;
    this.update(0);
  }
  set(value: number): void {
    // A new count starts from blank wheels, and that isn't counting.
    this.rise += Math.max(0, value - this.goal);
    this.goal = value;
  }
  get value(): number {
    return this.goal;
  }
  /** Every wheel stands where it should. */
  get isStill(): boolean {
    const faces = facesOf(this.goal, this.count);
    return this.turns.every((turn, i) => turn === faces[i]);
  }
  update(dt: number): void {
    const { count, turns } = this;
    this.sameFor = this.rise > 0 ? 0 : this.sameFor + dt;
    if (dt > 0) this.rate = this.sameFor > COUNTED ? 0 : approach(this.rate, this.rise / dt, 9, dt);
    this.rise = 0;
    const { mesh } = this;
    const painted = mesh.geometry.getAttribute("aFace") as THREE.InstancedBufferAttribute;
    for (const [i, face] of facesOf(this.goal, count).entries()) {
      const isBlur = face !== 0 && this.rate / 10 ** (count - 1 - i) > READABLE;
      const now = turns[i]!;
      const behind = (((face - now) % FACES) + FACES) % FACES;
      // Only ever forwards. The nearer it is, the slower: it clicks into place.
      const isThere = behind < 1e-3 || behind > FACES - 1e-3;
      turns[i] = isThere ? face : now + Math.min(behind, clamp(behind * 7, 2.5, 16) * dt);
      painted.setXY(i, isBlur ? 0.5 : 0, turns[i]! / FACES);
    }
    const gap = 0.011;
    const width = (WHEELS.wide - gap * Math.floor((count - 1) / 3)) / count;
    const matrix = new THREE.Matrix4();
    const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3(width * 0.95, 1, 1)];
    for (let i = 0; i < count; i++) {
      const fromRight = count - 1 - i;
      at.set(WHEELS.wide / 2 - width * (fromRight + 0.5) - gap * Math.floor(fromRight / 3), WHEELS.y, WHEELS.z);
      mesh.setMatrixAt(i, matrix.compose(at, turn, size));
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = painted.needsUpdate = true;
  }
  dispose(): void {
    const { material } = this.mesh as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    material.map!.dispose();
    material.dispose();
    this.mesh.dispose();
  }
}

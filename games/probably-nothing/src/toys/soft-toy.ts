import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { stuckOnSmoothly } from "../engine/raytrace-surface.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable, toyMaterial } from "../world/toys.ts";
import { metreUv } from "../world/toy-shapes.ts";
import type { SoftBody, Spot, Where } from "./soft-body.ts";
import { TOY_BUDGET, TOY_SIZE, type ToyModel } from "./toy-model.ts";

// The bench for toys that move. A toy may cost three meshes, and a pony has more parts than that, so whatever
// is of one stuff is one mesh, and the joints move its points.

type Color = THREE.ColorRepresentation;
type Stuff = "felt" | "knit" | "plush" | "matt" | "gloss" | "card" | "wood" | "paper";
export const INK = "#2b1d18";
/** What these look like in the sun, which turns greys into browns. engine/cartoon.ts lifts whatever is a little brighter than nearly black, so the dark ones have to be this dark. */
export const SUNLIT = { white: new THREE.Color(1.15, 1.25, 1.6), silver: new THREE.Color(0.5, 0.62, 0.86), steel: new THREE.Color(0.027, 0.031, 0.039), black: new THREE.Color(0.017, 0.02, 0.027) } as const;
/** How many metres one drawing of the stuff covers. */
const WEAVE: Record<Stuff, number> = { felt: 0.2, knit: 0.11, plush: 0.14, matt: 1, gloss: 1, card: 0.24, wood: 0.2, paper: 1 };

export interface How {
  /** Turns first about x, then z, then y. */
  tilt?: number;
  lean?: number;
  turn?: number;
  stuff?: Stuff;
  joint?: string;
}
interface Print {
  /** Where it is in the picture, in dots. */
  cell: { x: number; y: number; width: number; height: number };
  draw: (context: CanvasRenderingContext2D, width: number, height: number) => void;
}
interface Range {
  joint: string;
  start: number;
  count: number;
}
interface Skin {
  position: THREE.BufferAttribute;
  normal: THREE.BufferAttribute;
  rest: { position: Float32Array; normal: Float32Array };
  ranges: Range[];
}
/** What a toy does. `life` is how long it has been there and `trick` how far its trick is, both in seconds. Everything is at rest again before each call. */
export type Pose = (joint: (name: string) => THREE.Object3D, times: { life: number; trick: number }) => void;

export class SoftToy {
  private readonly stuff: Stuff;
  private readonly pieces = new Map<Stuff | "print", { geometry: THREE.BufferGeometry; joint: string }[]>();
  private readonly joints = new Map<string, THREE.Object3D>();
  private readonly prints: Print[] = [];
  private pen = { x: 0, y: 0, row: 0 };
  /** What `add` puts pieces on. */
  private current = "all";
  constructor(stuff: Stuff) {
    this.stuff = stuff;
    this.joints.set("all", new THREE.Object3D());
  }

  /** Whatever is added from here on moves with this one, about this place. */
  on(name: string, at?: Where, parent = "all"): this {
    if (at) {
      const joint = new THREE.Object3D();
      const above = this.joints.get(parent)!;
      above.add(joint);
      above.updateWorldMatrix(true, false);
      joint.position.copy(above.worldToLocal(new THREE.Vector3(...at)));
      this.joints.set(name, joint);
    }
    this.current = name;
    return this;
  }
  add(source: THREE.BufferGeometry, color: Color | null, [x, y, z]: Where = [0, 0, 0], { tilt = 0, lean = 0, turn = 0, stuff = this.stuff, joint = this.current }: How = {}): this {
    const loose = source.index ? source.toNonIndexed() : source;
    loose.clearGroups();
    loose.rotateX(tilt).rotateZ(lean).rotateY(turn).translate(x, y, z);
    const geometry = metreUv(loose, WEAVE[stuff]);
    if (color !== null) {
      const { count } = geometry.getAttribute("position");
      const { r, g, b } = new THREE.Color(color);
      geometry.setAttribute("aOwn", new THREE.BufferAttribute(new Float32Array(count * 4).map((_, i) => [r, g, b, 0][i % 4]!), 4));
    }
    return this.keep(stuff, geometry, joint);
  }
  body({ geometry }: SoftBody, how?: How): this {
    return this.add(geometry, null, undefined, how);
  }
  ball(size: number | Where, color: Color, at: Where, { around = 12, ...how }: How & { around?: number } = {}): this {
    const [x, y, z] = typeof size === "number" ? [size, size, size] : size;
    return this.add(new THREE.SphereGeometry(1, around, Math.max(4, Math.round(around * 0.62))).scale(x, y, z), color, at, how);
  }
  /** Something turned on a lathe: its outline from the bottom up, as how far out and how high. */
  lathe(outline: readonly (readonly [out: number, up: number])[], color: Color, at: Where, { around = 24, ...how }: How & { around?: number } = {}): this {
    return this.add(new THREE.LatheGeometry(outline.map(([out, up]) => new THREE.Vector2(out, up)), around), color, at, how);
  }
  ring(radius: number, fat: number, color: Color, at: Where, { around = 20, ...how }: How & { around?: number } = {}): this {
    return this.add(new THREE.TorusGeometry(radius, fat, 6, around), color, at, how);
  }
  /** Wool, rope or hair through some points. `fat` is asked from 0 at the start to 1 at the end. */
  strand(points: readonly Where[], fat: number | ((along: number) => number), color: Color, { segments = 12, sides = 6, ...how }: How & { segments?: number; sides?: number } = {}): this {
    const curve = new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point)));
    if (typeof fat === "number") return this.add(new THREE.TubeGeometry(curve, segments, fat, sides), color, undefined, how);
    const tube = new THREE.TubeGeometry(curve, segments, 1, sides);
    const position = tube.getAttribute("position");
    const [middle, point] = [new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < position.count; i++) {
      const along = Math.floor(i / (sides + 1)) / segments;
      curve.getPointAt(along, middle);
      point.fromBufferAttribute(position, i).sub(middle).multiplyScalar(fat(along)).add(middle);
      position.setXYZ(i, point.x, point.y, point.z);
    }
    return this.add(tube, color, undefined, how);
  }
  /** A box with round edges. */
  box([width, height, deep]: Where, round: number, color: Color, at: Where, how?: How): this {
    return this.add(new RoundedBoxGeometry(width, height, deep, 1, round), color, at, how);
  }
  /** A thick flat shape, facing +z, with round edges. */
  slab(shape: THREE.Shape, thick: number, color: Color, at: Where, { round = Math.min(0.004, thick * 0.4), curves = 8, ...how }: How & { round?: number; curves?: number } = {}): this {
    return this.add(new THREE.ExtrudeGeometry(shape, { depth: thick - round * 2, bevelSize: round, bevelThickness: round, bevelOffset: -round, bevelSegments: round < 0.0035 ? 1 : 2, curveSegments: curves }).translate(0, 0, round - thick / 2), color, at, how);
  }
  /** On the skin of something, looking out of it. `sunk` metres deep. */
  stick(source: THREE.BufferGeometry, color: Color, { at, out }: Spot, { sunk = 0, roll = 0, ...how }: How & { sunk?: number; roll?: number } = {}): this {
    const geometry = (source.index ? source.toNonIndexed() : source).rotateZ(roll).applyMatrix4(lookingOut(out)).translate(...at.clone().addScaledVector(out, -sunk).toArray());
    return this.add(geometry, color, undefined, how);
  }
  /** A dark bead with one light in it, upper left. Each eye is a joint of its own if `joint` is given for it. */
  eye(spot: Spot, size: number, how: How = {}): this {
    const bead = { stuff: "gloss", ...how } satisfies How;
    return this.stick(new THREE.SphereGeometry(size, 14, 8).scale(1, 1.18, 0.55), INK, spot, bead).stick(new THREE.SphereGeometry(size * 0.32, 8, 5).scale(1, 1.1, 0.5).translate(-0.3 * size, 0.42 * size, size * 0.5), "#ffffff", spot, bead);
  }
  /** A smile, or a mouth turned the other way with `roll`. */
  smile(spot: Spot, size: number, color: Color = INK, { bend = 0.8, thick = 0.2, ...how }: How & { roll?: number; bend?: number; thick?: number } = {}): this {
    return this.stick(new THREE.TorusGeometry(size, size * thick, 5, 10, Math.PI * bend).rotateZ(Math.PI * (1.5 - bend / 2)), color, spot, how);
  }
  /** A picture drawn by hand, on a flat piece that faces +z. `dots` is its size in the one picture a toy may have. With `round` it lies round a post that is so thick, or round a ball. */
  print([width, height]: readonly [number, number], dots: readonly [number, number], draw: Print["draw"], at: Where, { round = 0, isBall = false, ...how }: How & { round?: number; isBall?: boolean } = {}): this {
    const side = TOY_BUDGET.pictureSide;
    if (this.pen.x + dots[0] > side) this.pen = { x: 0, y: this.pen.y + this.pen.row, row: 0 };
    const cell = { x: this.pen.x, y: this.pen.y, width: dots[0], height: dots[1] };
    if (cell.y + cell.height > side) throw new Error("There is no room left in the picture of this toy: draw something smaller.");
    this.pen = { x: cell.x + cell.width, y: cell.y, row: Math.max(this.pen.row, cell.height) };
    this.prints.push({ cell, draw });
    const flat = new THREE.PlaneGeometry(width, height, round ? 8 : 1, round && isBall ? 6 : 1);
    const [position, uv] = [flat.getAttribute("position"), flat.getAttribute("uv")];
    for (let i = 0; i < position.count; i++) {
      uv.setXY(i, (cell.x + uv.getX(i) * cell.width) / side, 1 - (cell.y + (1 - uv.getY(i)) * cell.height) / side);
      if (!round) continue;
      const [across, up] = [position.getX(i) / round, isBall ? position.getY(i) / round : 0];
      position.setXYZ(i, Math.sin(across) * Math.cos(up) * round, isBall ? Math.sin(up) * round : position.getY(i), (Math.cos(across) * Math.cos(up) - 1) * round);
    }
    flat.computeVertexNormals();
    const { tilt = 0, lean = 0, turn = 0, joint = this.current } = how;
    return this.keep("print", flat.toNonIndexed().rotateX(tilt).rotateZ(lean).rotateY(turn).translate(...at), joint);
  }
  private keep(stuff: Stuff | "print", geometry: THREE.BufferGeometry, joint: string): this {
    if (!this.joints.has(joint)) throw new Error(`There is no joint called ${joint} yet.`);
    const pieces = this.pieces.get(stuff);
    if (pieces) pieces.push({ geometry, joint });
    else this.pieces.set(stuff, [{ geometry, joint }]);
    return this;
  }

  /** Puts it together. `trick` lasts so many seconds, and `still` is the moment of it that shows best, for whoever asked for less motion: a press goes there, and the next one back. `drawAgain` before each trick, for a picture that changes. `wears` is something that moves by itself, made in the same space. `turn` is for a toy that is best seen a little from the side. */
  async finish(pose: Pose, { seconds, still, isStill, drawAgain = false, wears, turn = 0 }: { seconds: number; still: number; isStill: boolean; drawAgain?: boolean; wears?: THREE.Mesh; turn?: number }): Promise<ToyModel> {
    const [group, inner, skins] = [new THREE.Group(), new THREE.Group(), [] as Skin[]];
    group.add(inner);
    const picture = this.prints.length ? await this.picture() : undefined;
    for (const [stuff, pieces] of this.pieces) {
      const geometry = mergeGeometries(pieces.map((piece) => piece.geometry))!;
      const [position, normal] = [geometry.getAttribute("position") as THREE.BufferAttribute, geometry.getAttribute("normal") as THREE.BufferAttribute];
      let start = 0;
      const ranges = pieces.map(({ geometry: { attributes }, joint }) => {
        const range = { joint, start, count: attributes["position"]!.count };
        start += range.count;
        return range;
      });
      skins.push({ position, normal, rest: { position: (position.array as Float32Array).slice(), normal: (normal.array as Float32Array).slice() }, ranges });
      geometry.computeBoundingSphere();
      // An arm may reach out of it.
      geometry.boundingSphere!.radius *= 1.7;
      const mesh = new THREE.Mesh(geometry, stuff === "print" ? picture!.material : await toyMaterial(stuff));
      mesh.receiveShadow = true;
      mesh.castShadow = stuff !== "print";
      inner.add(mesh);
    }
    if (wears) inner.add(wears);
    for (const mesh of inner.children) mesh.rotation.y = turn;
    const box = new THREE.Box3().setFromObject(inner);
    const [middle, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3())];
    const scale = Math.min(1, TOY_SIZE / Math.max(size.x, size.y, size.z)) * 0.9999;
    for (const mesh of inner.children) {
      mesh.scale.setScalar(scale);
      mesh.position.set(-middle.x, -box.min.y, -middle.z).multiplyScalar(scale);
      mesh.updateMatrix();
    }
    const all = this.joints.get("all")!;
    all.updateMatrixWorld(true);
    const joints = new Map([...this.joints].map(([name, node]) => [name, { node, rest: { position: node.position.clone(), back: node.matrixWorld.clone().invert() }, last: new THREE.Matrix4() }]));
    const [moved, normals, point] = [new THREE.Matrix4(), new THREE.Matrix3(), new THREE.Vector3()];
    const jointOf = (name: string) => joints.get(name)!.node;
    const show = (life: number, trick: number) => {
      for (const { node, rest } of joints.values()) {
        node.position.copy(rest.position);
        node.quaternion.identity();
        node.scale.setScalar(1);
      }
      pose(jointOf, { life, trick });
      // The whole of it moves without its points.
      all.updateMatrix();
      all.matrix.decompose(inner.position, inner.quaternion, inner.scale);
      all.position.set(0, 0, 0);
      all.quaternion.identity();
      all.scale.setScalar(1);
      all.updateMatrixWorld(true);
      for (const [name, joint] of joints) {
        moved.multiplyMatrices(joint.node.matrixWorld, joint.rest.back);
        if (moved.equals(joint.last)) continue;
        joint.last.copy(moved);
        normals.getNormalMatrix(moved);
        for (const { position, normal, rest, ranges } of skins) for (const range of ranges) {
          if (range.joint !== name) continue;
          for (let i = range.start; i < range.start + range.count; i++) {
            point.fromArray(rest.position, i * 3).applyMatrix4(moved).toArray(position.array, i * 3);
            point.fromArray(rest.normal, i * 3).applyMatrix3(normals).normalize().toArray(normal.array, i * 3);
          }
          position.needsUpdate = normal.needsUpdate = true;
        }
      }
    };
    let [life, trick] = [0, 0];
    show(0, 0);
    return {
      group,
      trick: () => {
        if (trick > 0 && !isStill) return;
        if (drawAgain) picture?.draw();
        trick = trick > 0 ? 0 : isStill ? still : 1e-4;
        if (isStill) show(0, trick);
      },
      update: (dt) => {
        if (isStill) return;
        life += dt;
        if (trick > 0) trick = trick + dt >= seconds ? 0 : trick + dt;
        show(life, trick);
      },
    };
  }
  private async picture(): Promise<{ material: THREE.MeshStandardMaterial; draw(): void }> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = TOY_BUDGET.pictureSide;
    const context = canvas.getContext("2d")!;
    const map = canvasTexture(canvas);
    const draw = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      for (const { cell, draw: each } of this.prints) {
        context.save();
        context.beginPath();
        context.rect(cell.x, cell.y, cell.width, cell.height);
        context.clip();
        context.translate(cell.x, cell.y);
        context.lineCap = context.lineJoin = "round";
        each(context, cell.width, cell.height);
        context.restore();
      }
      map.needsUpdate = true;
    };
    draw();
    const material = new THREE.MeshStandardMaterial({ map, alphaTest: 0.45, roughness: 0.85, envMapIntensity: 0.4, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    litByHalls(material);
    return { material: readable(stuckOnSmoothly(material)), draw };
  }
}

const Z = new THREE.Vector3(0, 0, 1);
/** Turns +z to look that way and keeps up as up as it can, which the shortest way there does not. */
function lookingOut(out: THREE.Vector3): THREE.Matrix4 {
  const across = new THREE.Vector3(0, 1, 0).cross(out);
  if (across.lengthSq() < 1e-6) return new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(Z, out));
  across.normalize();
  return new THREE.Matrix4().makeBasis(across, out.clone().cross(across), out);
}

/** Lines of handwriting, as big as fits. Without paper they stand by themselves. */
export function writing(lines: readonly string[], ink: string, paper?: string): Print["draw"] {
  return (context, width, height) => {
    if (paper) {
      context.fillStyle = paper;
      context.fillRect(0, 0, width, height);
    }
    context.fillStyle = context.strokeStyle = ink;
    context.textAlign = "center";
    context.textBaseline = "middle";
    const row = height / (lines.length + 0.25);
    for (const [i, line] of lines.entries()) {
      let size = row * 1.08;
      for (context.font = `400 ${size}px ${FONTS.hand}`; size > 6 && context.measureText(line).width > width * 0.9; ) context.font = `400 ${(size *= 0.95)}px ${FONTS.hand}`;
      // Gone over twice, or it is too thin to read from an arm's length.
      context.lineWidth = Math.max(1, size * 0.045);
      const y = row * (i + 0.66);
      context.fillText(line, width / 2, y);
      context.strokeText(line, width / 2, y);
    }
  };
}

const ease = (t: number) => t * t * (3 - 2 * t);
/** From 0 to 1 between two moments. */
export const rise = (now: number, from: number, to: number): number => ease(THREE.MathUtils.clamp((now - from) / (to - from), 0, 1));
/** Up from 0 to 1, stays, and down again. */
export const hold = (now: number, from: number, to: number, soft = 0.25): number => rise(now, from, from + soft) * (1 - rise(now, to - soft, to));
/** A spring that comes to rest: from 0, over 0, in about a second. */
export const wobble = (now: number, from: number, times = 2.2): number => (now <= from ? 0 : Math.sin((now - from) * Math.PI * 2 * times) * Math.exp(-(now - from) * 3.4));
/** How far open the eyes are. Everybody blinks at another time. */
export const blink = (life: number, every = 4.6): number => 1 - 0.93 * hold(life % every, every - 0.7, every - 0.46, 0.1);
/** Slowly in and out, by so much. */
export const breathe = (life: number, by: number, every = 3.4): number => by * Math.sin((life / every) * Math.PI * 2);

import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { wrap } from "../world/screen.ts";
import { cord, PAINT, plain, put, Workbench } from "../world/workshop.ts";
import { BACK } from "./floor-plan.ts";

const WIDTH = 0.4;
/** Dots of its picture, across. */
const DOTS = 640;
const [SIZE, LINE, MARGIN] = [45, 51, 30];
/** Dots between the edge of the paper and the lettering: the holes are in there. */
const INDENT = 38;
/** Letters on a line. They are typed, so all of them are as wide. */
const ON_A_LINE = 20;
/** What strangers write has words that are longer than a line, such as the name of a program: broken after a slash, if there is one. */
export const breakLongWords = (line: string): string => line.replace(new RegExp(`\\S{${ON_A_LINE + 1},}`, "g"), (word) => word.match(new RegExp(`.{1,${ON_A_LINE}}$|.{1,${ON_A_LINE - 1}}/|.{1,${ON_A_LINE}}`, "g"))!.join(" "));
/** How tall the lettering is on the wall, in metres. */
export const LIST_LETTER = (SIZE / DOTS) * WIDTH;
/** Where it comes out: from behind the rail along the wall, over the desk. */
const AT = { x: 0.88, y: 0.965, z: BACK + 0.016 };
/** On the holes along its left side: beside it, a phone held upright would cut the handle in half. */
const HANDLE_X = AT.x - WIDTH / 2 + 0.005;
/**
 * What to look at while it does: the newest piece, and what it is pulled down by. The lettering is as large in the
 * picture then as on the card with what is being said. Any further away, and the paper in the printer is before it, and before that card.
 * It is seen from a little further left than its middle: that is where the handle is, and the lettering ends before its right side.
 */
export const LIST_IN_VIEW = { at: new THREE.Vector3(AT.x - 0.038, AT.y + 0.185, AT.z), away: 0.5, width: 0.43, height: 0.47 };
/** Metres of the wall that a picture of this shape shows from top to bottom, with the share that the card with what is being said `takes` kept clear. */
export const wallInView = (aspect: number, takes: number): number => Math.max(LIST_IN_VIEW.height / (1 - takes), LIST_IN_VIEW.width / aspect);
/** Seconds that a piece takes to come up, and that the lamp has to stay on it. */
const [CRAWLS, LIT] = [1.5, 0.9];
/** Metres between the middle of the light and a piece that it is on: not so many that it is there without being asked. */
const ON_IT = 0.1;
/** Metres of a piece that look out while it is stuck: the tops of its first words. */
const LOOKS_OUT = 0.034;
const FALLS = 0.9;
const THROWN = 0.8;
/** Where it is held once it is a ball, from the eye. */
const IN_HAND = new THREE.Vector3(0.1, -0.1, -0.5);

const BALL = 0.056;
/** Folds across it, and how sharp they are. */
const [CREASES, SHARP] = [11, 7];

/**
 * Crumpled up, with what was on it still to be seen. It is held right beside the lamp, which would only make it
 * white, so it brings its own light and shade.
 */
function paperBall(): THREE.Group {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#ffeec4";
  context.fillRect(0, 0, 256, 256);
  context.fillStyle = "#33261b";
  context.font = `700 34px ${FONTS.typed}`;
  for (let i = 0; i < 6; i++) context.fillText(`${i + 1}. YOU. ${i + 7}. YOU.`, -34 + (i % 2) * 22, 36 + i * 42);
  const random = new Random("list-ball");
  const across = () => random.next() * 2 - 1;
  const creases = Array.from({ length: CREASES }, () => ({ way: new THREE.Vector3(across(), across(), across()).normalize(), at: across() * 0.7 }));
  const geometry = new THREE.IcosahedronGeometry(1, 7);
  const position = geometry.getAttribute("position");
  const point = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    const folded = creases.reduce((most, { way, at }) => Math.max(most, 1 - Math.abs(point.dot(way) - at) * SHARP), 0);
    point.multiplyScalar(BALL * (1 - 0.2 * folded));
    position.setXYZ(i, point.x, point.y, point.z);
    // Printed on from the front, where somebody is looking.
    geometry.getAttribute("uv").setXY(i, 0.5 + point.x / BALL / 2, 0.5 + point.y / BALL / 2);
  }
  geometry.computeVertexNormals();
  const normal = geometry.getAttribute("normal");
  const shade = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const light = 0.34 + 0.26 * normal.getY(i) + 0.2 * normal.getX(i) + 0.12 * normal.getZ(i);
    // In steps, like everything else that is drawn.
    const step = light > 0.52 ? 0.78 : light > 0.3 ? 0.52 : 0.28;
    shade.set([step, step * 0.9, step * 0.7], i * 3);
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(shade, 3));
  const ink = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: "#140d08", side: THREE.BackSide }));
  ink.scale.setScalar(1.05);
  return new THREE.Group().add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: canvasTexture(canvas), vertexColors: true })), ink);
}

interface Piece {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  height: number;
  /** Seconds the lamp has been on it. */
  lit: number;
}

/** What is known about somebody, on one long piece of paper that crawls up the wall. It is too dark to read without the lamp. */
export class List {
  readonly group = new THREE.Group();
  /** The lamp has been on the newest piece for long enough. */
  onRead: (() => void) | null = null;
  readonly handle: THREE.Object3D;
  private readonly strip = new THREE.Group();
  private readonly ball = paperBall();
  private readonly pieces: Piece[] = [];
  /** Metres that are still to come up. */
  private below = 0;
  /** It comes no further by itself. */
  private isStuck = false;
  private time = 0;
  private strikeIn = 0;
  private state: "hangs" | "falls" | "held" | "thrown" | "gone" = "hangs";
  private since = 0;
  private readonly thrownFrom = new THREE.Vector3();
  private onLanded: (() => void) | null = null;
  private readonly onStrike: () => void;

  static async load(onStrike: () => void): Promise<List> {
    const handle = await new Workbench("list-handle").add("paint", put(plain(new THREE.SphereGeometry(0.02, 18, 14)), 0, 0, 0), PAINT.red).add("matt", cord([[0, 0.015, 0], [0.004, 0.05, 0], [-0.012, 0.09, -0.012]], 0.0022, 12), "#33271d").glue();
    return new List(handle, onStrike);
  }
  private constructor(handle: THREE.Object3D, onStrike: () => void) {
    [this.handle, this.onStrike] = [handle, onStrike];
    this.strip.position.set(AT.x, AT.y, AT.z);
    this.group.add(this.strip, handle, this.ball);
    handle.visible = this.ball.visible = false;
  }

  /** Another piece comes up, under those that are there. */
  add(lines: string[]): void {
    // Whoever is quicker than the paper still gets to see all of the last one.
    this.below = 0;
    this.cutOff();
    const piece = this.draw(lines);
    for (const { mesh } of this.pieces) mesh.position.y += piece.height;
    piece.mesh.position.y = piece.height / 2;
    this.pieces.push(piece);
    this.strip.add(piece.mesh);
    this.below = piece.height;
  }
  /** Another piece that only looks out, and what there is to take hold of. Whoever wants to read it pulls it up along `path`. */
  offer(lines: string[]): { object: THREE.Object3D; path(t: number): THREE.Vector3; onMove(t: number): void } {
    this.add(lines);
    this.isStuck = true;
    const hidden = (this.below = this.pieces.at(-1)!.height - LOOKS_OUT);
    return {
      object: this.pieces.at(-1)!.mesh,
      path: (t) => new THREE.Vector3(AT.x, AT.y + t * hidden, AT.z),
      onMove: (t) => (this.below = (1 - t) * hidden),
    };
  }
  /** Whatever is still to come up of it does, and it counts as read. */
  comeUp(): void {
    this.isStuck = false;
    this.pieces.at(-1)!.lit = LIT;
  }
  private draw(lines: string[]): Piece {
    const canvas = document.createElement("canvas");
    canvas.width = DOTS;
    const context = canvas.getContext("2d")!;
    const font = `700 ${SIZE}px ${FONTS.typed}`;
    context.font = font;
    const wrapped = lines.flatMap((line) => wrap(context, breakLongWords(line), DOTS - INDENT * 2));
    canvas.height = Math.max(3, wrapped.length) * LINE + MARGIN * 2;
    context.fillStyle = "#e4dabd";
    context.fillRect(0, 0, DOTS, canvas.height);
    context.fillStyle = "rgba(60,44,26,.55)";
    for (let y = 14; y < canvas.height; y += 28) for (const x of [15, DOTS - 15]) {
      context.beginPath();
      context.arc(x, y, 5, 0, 7);
      context.fill();
    }
    // Where it can be torn, if anybody asks.
    for (let x = 36; x < DOTS - 36; x += 18) context.fillRect(x, canvas.height - 3, 9, 2);
    context.fillStyle = "#1e1813";
    context.font = font;
    const top = (canvas.height - wrapped.length * LINE) / 2;
    for (const [i, line] of wrapped.entries()) context.fillText(line, INDENT, top + i * LINE + SIZE * 0.82);
    const map = canvasTexture(canvas);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, side: THREE.DoubleSide, emissive: "#ffe9c8", emissiveMap: map, emissiveIntensity: 0 });
    litByHalls(material);
    const height = (WIDTH * canvas.height) / DOTS;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH, height), material);
    // It lies on the wall, and its own shadow would only be on itself.
    mesh.receiveShadow = true;
    return { mesh, height, lit: 0 };
  }
  /** Where the newest piece will be. */
  get newest(): THREE.Vector3 {
    return new THREE.Vector3(AT.x, AT.y + (this.pieces.at(-1)?.height ?? 0) / 2, AT.z);
  }
  /** It moves on its wall, so that nobody can miss it. */
  flutter(): void {
    this.flutteredAt = this.time;
  }
  private flutteredAt = -9;
  /** Something to pull it down by. */
  offerHandle(): void {
    this.handle.visible = true;
  }
  readonly handlePath = (t: number) => new THREE.Vector3(HANDLE_X, AT.y + 0.3 - t * 0.2, AT.z + 0.035);

  /** Off the wall and into a ball, in the player's own hand. */
  tear(): void {
    if (this.state !== "hangs") return;
    this.handle.visible = false;
    this.go("falls");
  }
  /** Resolves once it has landed. */
  throwInto(at: THREE.Vector3): Promise<void> {
    if (this.state === "gone") return Promise.resolve();
    this.strip.visible = this.handle.visible = false;
    this.ball.visible = true;
    this.ball.getWorldPosition(this.thrownFrom);
    this.target.copy(at);
    this.go("thrown");
    return new Promise((done) => (this.onLanded = done));
  }
  private readonly target = new THREE.Vector3();
  private go(state: List["state"]): void {
    [this.state, this.since] = [state, 0];
  }

  /** Where on the paper, or on the wall beside it, somebody points. */
  pointedAt({ origin, direction }: THREE.Ray): THREE.Vector3 {
    return direction.clone().multiplyScalar(Math.min(3, (AT.z - origin.z) / Math.min(direction.z, -0.1))).add(origin);
  }

  update(dt: number, camera: THREE.Camera, lampOn: THREE.Vector3): void {
    this.time += dt;
    this.since += dt;
    if (this.state === "hangs") this.hang(dt, lampOn);
    else if (this.state === "falls") {
      const t = this.since / FALLS;
      this.strip.position.y = AT.y - 0.75 * t * t;
      this.strip.rotation.set(0.5 * t, 0, -0.55 * t);
      this.strip.scale.set(1 - 0.35 * t, 1 - 0.7 * t, 1);
      if (t < 1) return;
      this.strip.visible = false;
      this.ball.visible = true;
      this.go("held");
    }
    if (this.state === "held") {
      this.ball.position.copy(IN_HAND).applyQuaternion(camera.quaternion).add(camera.position);
      this.ball.quaternion.copy(camera.quaternion);
      this.ball.scale.setScalar(smoothstep(0, 0.25, this.since));
    } else if (this.state === "thrown") {
      const t = clamp(this.since / THROWN, 0, 1);
      this.ball.position.lerpVectors(this.thrownFrom, this.target, t).y += Math.sin(t * Math.PI) * 0.35;
      this.ball.rotation.set(t * 7, t * 5, 0);
      if (t < 1) return;
      this.ball.visible = false;
      this.go("gone");
      this.onLanded?.();
    }
  }
  private hang(dt: number, lampOn: THREE.Vector3): void {
    if (!this.isStuck && this.below > 0) {
      this.below = Math.max(0, this.below - (dt * (this.pieces.at(-1)?.height ?? 0)) / CRAWLS);
      this.strikeIn -= dt;
      if (this.strikeIn <= 0) {
        this.strikeIn = 0.07;
        this.onStrike();
      }
    }
    this.strip.position.y = AT.y - this.below;
    this.cutOff();
    // Nothing holds the top of it.
    const since = this.time - this.flutteredAt;
    this.strip.rotation.x = 0.012 + 0.008 * Math.sin(this.time * 0.9) + 0.16 * Math.abs(Math.sin(since * 9)) * Math.exp(-since * 2.5);
    const newest = this.pieces.at(-1);
    for (const piece of this.pieces) {
      const isDone = piece.lit >= LIT;
      piece.mesh.material.emissiveIntensity = approach(piece.mesh.material.emissiveIntensity, isDone ? 0.08 : 0.012 * (1 + Math.sin(this.time * 2.6)), 5, dt);
      if (piece !== newest || isDone || this.below > 0) continue;
      piece.lit = lampOn.distanceTo(this.newest) < ON_IT ? piece.lit + dt : 0;
      if (piece.lit >= LIT) this.onRead?.();
    }
  }
  /** Whatever of the newest piece is still behind the rail isn't drawn: the boards below it are no thicker than paper. */
  private cutOff(): void {
    const newest = this.pieces.at(-1);
    if (!newest) return;
    const { height, mesh: { geometry } } = newest;
    const hidden = clamp(this.below / height, 0, 1);
    // The lower two corners of a plane come last.
    for (const corner of [2, 3]) {
      geometry.getAttribute("position").setY(corner, height * (hidden - 0.5));
      geometry.getAttribute("uv").setY(corner, hidden);
    }
    geometry.getAttribute("position").needsUpdate = geometry.getAttribute("uv").needsUpdate = true;
  }
  dispose(): void {
    for (const { mesh } of this.pieces) {
      mesh.geometry.dispose();
      mesh.material.map!.dispose();
      mesh.material.dispose();
    }
  }
}

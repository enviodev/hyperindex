import * as THREE from "three";
import { approach, clamp, Random } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { loadModel, place } from "./assets.ts";
import { litByHalls } from "./hall-light.ts";
import { Printer } from "./printer.ts";
import { Screen } from "./screen.ts";
import { toySurface } from "./toys.ts";
import { board, buttonShape, cord, crumb, cutOut, glassMaterial, Label, PAINT, plain, put, roundedShape, scrap, turned, Workbench } from "./workshop.ts";

/** The picture on its television. */
export const TUBE = { width: 0.262, height: 0.197 };
/** What the front wheels roll on, whichever track it is, and how big they are. */
const WHEEL = { radius: 0.34, bottom: 0.17, x: 0.45, z: 1.42 };
/** The top of its walls. Nothing on the wagon but the lamp and the whistle stands higher than 1.35 m, or it would hide the tray. */
const RIM = 0.835;
const SHELF = 0.82;

export type PartId = "wheel" | "bumper";
export type PartState = "fine" | "off" | "bun" | "croissant" | "perfect";
const ANCHORS = {
  /** The seat of the duck. */
  perch: [0.09, 1.155, -0.88],
  /** Where a keepsake rides home. */
  shelf: [0.8, 0.875, -0.76],
  jar: [-0.42, SHELF, -0.74],
  lever: [-0.67, RIM, -0.46],
  brake: [0.67, RIM, -0.46],
  whistle: [-0.72, 1.06, -1.02],
  /** On the front rim, side by side, to the left of the television. */
  plugOld: [-0.5, 0.87, -1.05],
  plugNew: [-0.3, 0.87, -1.05],
  /** What the parts are fixed to. */
  wheel: [-WHEEL.x, WHEEL.bottom + WHEEL.radius, -WHEEL.z],
  bumper: [0, 0.6, -1.88],
  lamp: [0.7, 1.09, -1.13],
} satisfies Record<string, [number, number, number]>;
export type AnchorId = keyof typeof ANCHORS;

/** A dial with a needle, drawn by hand on card. */
class Gauge {
  readonly group = new THREE.Group();
  private readonly needle: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly face: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private shown = 0;
  value = 0;
  constructor(label: string) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fbf0d4";
    context.fillRect(0, 0, 256, 256);
    context.translate(128, 146);
    context.lineCap = "round";
    for (const [from, to, color] of [[0, 0.24, PAINT.red], [0.24, 0.6, PAINT.yellow], [0.6, 1, PAINT.green]] as const) {
      context.strokeStyle = color;
      context.lineWidth = 20;
      context.beginPath();
      context.arc(0, 0, 88, -Math.PI * (1.2 - from * 1.4), -Math.PI * (1.2 - to * 1.4));
      context.stroke();
    }
    context.fillStyle = "#33271d";
    context.textAlign = "center";
    context.font = `400 46px ${FONTS.hand}`;
    context.fillText(label, 0, 86);
    const map = canvasTexture(canvas);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.8, emissiveMap: map, emissive: "#fff", emissiveIntensity: 0.22 });
    litByHalls(material);
    this.face = new THREE.Mesh(new THREE.CircleGeometry(0.053, 32), material);
    const red = new THREE.MeshStandardMaterial({ color: "#8c1f14", roughness: 0.5 });
    litByHalls(red);
    this.needle = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.05, 0.003).translate(0, 0.02, 0), red);
    this.needle.position.set(0, -0.0075, 0.005);
    this.group.add(this.face, this.needle);
  }
  update(dt: number, tremble = 0): void {
    this.shown = approach(this.shown, this.value, 5, dt);
    this.needle.rotation.z = Math.PI * 0.7 - clamp(this.shown + (Math.random() - 0.5) * tremble, 0, 1) * Math.PI * 1.4;
  }
  dispose(): void {
    this.face.material.map!.dispose();
    for (const mesh of [this.face, this.needle]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}

/** What a child would draw a wheel as: five dots, so that it can be seen to turn. Its axle is along x. */
async function woodenWheel(perfect = false): Promise<THREE.Group> {
  const { radius } = WHEEL;
  const bench = new Workbench(perfect ? "perfect" : "wheel");
  const wear = perfect ? -1 : 0.75;
  const flat = { lean: Math.PI / 2 };
  bench.add("paint", put(turned(radius, radius, 0.1, 40, 0.016), 0, 0, 0, flat), perfect ? "#e9e6df" : PAINT.blue, wear);
  bench.add("paint", put(turned(radius * 0.74, radius * 0.74, 0.116, 36, 0.01), 0, 0, 0, flat), perfect ? "#f7f5ef" : PAINT.cream, wear);
  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    bench.add("paint", put(turned(0.042, 0.042, 0.124, 16, 0.006), 0, Math.cos(angle) * radius * 0.5, Math.sin(angle) * radius * 0.5, flat), perfect ? "#c9c8c4" : PAINT.red, wear);
  }
  bench.add("paint", put(turned(0.07, 0.07, 0.17, 20, 0.02), 0, 0, 0, flat), perfect ? "#c9c8c4" : PAINT.yellow, wear);
  // On the rim it only shows from the driver's seat, where the turning would otherwise be lost.
  if (!perfect) for (let i = 0; i < 10; i++) bench.add("paint", put(board(0.045, 0.012, 0.05, 0.004), 0, radius - 0.001, 0).rotateX((i / 10) * Math.PI * 2), PAINT.cream, 0.6);
  return bench.glue();
}

/** Two buns, squashed back to back with a leaf between them. The model is three in a row, in one mesh. */
async function bunWheel(): Promise<THREE.Group> {
  const { parts } = await loadModel("hamburger_buns");
  const { geometry, material } = parts[0]!;
  const whole = geometry.toNonIndexed();
  const position = whole.getAttribute("position");
  const group = new THREE.Group();
  // Photographed before it went in the oven.
  const toasted = material.clone();
  toasted.color.setRGB(1.12, 0.78, 0.46);
  toasted.onBeforeCompile = material.onBeforeCompile;
  toasted.customProgramCacheKey = material.customProgramCacheKey;
  for (const side of [-1, 1]) {
    const half = new THREE.BufferGeometry();
    const picked: number[] = [];
    for (let i = 0; i < position.count; i += 3) if (side < 0 ? position.getX(i) < -0.075 : Math.abs(position.getX(i)) < 0.075) picked.push(i, i + 1, i + 2);
    for (const name of Object.keys(whole.attributes)) {
      const from = whole.getAttribute(name);
      const to = new Float32Array(picked.length * from.itemSize);
      for (const [i, index] of picked.entries()) for (let j = 0; j < from.itemSize; j++) to[i * from.itemSize + j] = from.getComponent(index, j);
      half.setAttribute(name, new THREE.BufferAttribute(to, from.itemSize));
    }
    half.computeBoundingBox();
    const { min } = half.boundingBox!;
    const middle = half.boundingBox!.getCenter(new THREE.Vector3());
    const size = half.boundingBox!.getSize(new THREE.Vector3());
    const wide = (WHEEL.radius * 2) / Math.max(size.x, size.z);
    // Crust outwards.
    half.translate(-middle.x, -min.y, -middle.z).scale(wide, 0.16 / size.y, wide).rotateZ((-side * Math.PI) / 2);
    const mesh = new THREE.Mesh(half, toasted);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  const leaf = new THREE.CylinderGeometry(WHEEL.radius * 1.04, WHEEL.radius * 1.04, 0.012, 48, 1);
  const edge = leaf.getAttribute("position");
  for (let i = 0; i < edge.count; i++) edge.setY(i, edge.getY(i) + Math.sin(Math.atan2(edge.getZ(i), edge.getX(i)) * 9) * 0.03 * (Math.hypot(edge.getX(i), edge.getZ(i)) / WHEEL.radius));
  leaf.computeVertexNormals();
  group.add(await new Workbench("leaf").add("felt", put(plain(leaf), 0, 0, 0, { lean: Math.PI / 2 }), "#79a94b").glue());
  return group;
}

/** A strip of sticking plaster on y = 0, `length` along x. */
function stickingPlaster(bench: Workbench, x: number, y: number, z: number, turns: Parameters<typeof put>[4] = {}, length = 0.2): void {
  const strip = (width: number, high: number, deep: number, color: string) => bench.add("matt", put(plain(new THREE.ExtrudeGeometry(roundedShape(width, deep, deep * 0.45), { depth: high, bevelEnabled: false }).rotateX(-Math.PI / 2)), 0, 0, 0).applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(turns.tilt ?? 0, turns.turn ?? 0, turns.lean ?? 0, "YXZ")).setPosition(x, y, z)), color);
  strip(length, 0.005, length * 0.32, "#e3a884");
  strip(length * 0.34, 0.009, length * 0.26, "#f4d9bd");
}
async function crossedPlasters(): Promise<THREE.Group> {
  const bench = new Workbench("plasters");
  stickingPlaster(bench, 0, 0, 0, { turn: 0.5 }, 0.19);
  stickingPlaster(bench, 0, 0.004, 0, { turn: -0.85 }, 0.19);
  return bench.glue();
}
/** Beside what they hold together, where the driver sees them. */
const PLASTERS: Record<PartId, { at: [number, number, number] }> = { wheel: { at: [-0.32, RIM + 0.004, -1.05] }, bumper: { at: [0.3, RIM + 0.004, -1.05] } };
const TAPE = "#e9d9a6";

async function chassis(): Promise<THREE.Group> {
  const bench = new Workbench("wagon");
  const { red, cream, teal, navy, yellow } = PAINT;
  for (let i = 0; i < 6; i++) bench.add("wood", put(board(0.2, 0.05, 2, 0.008), -0.51 + i * 0.204, 0.43, 0, { turn: Math.sin(i * 9) * 0.006 }));
  for (const side of [-1, 1]) {
    // Three boards to a side. One has been replaced by whoever had teal left over.
    for (let i = 0; i < 3; i++) bench.add("paint", put(board(0.05, 0.125, 2.08, 0.014), side * 0.655, 0.455 + i * 0.127, 0, { lean: Math.sin(i * 5 + side) * 0.02 }), side > 0 && i === 1 ? teal : red, 0.6);
    bench.add("paint", put(board(0.1, 0.06, 2.2, 0.018), side * 0.66, RIM - 0.03, 0), cream, 0.95);
    for (const z of [-0.98, 0.98]) bench.add("paint", put(board(0.09, 0.42, 0.09, 0.012), side * 0.62, 0.6, z), navy, 0.6);
    for (const z of [-0.6, 0, 0.6]) bench.add("gold", put(turned(0.014, 0.014, 0.012, 10, 0.004), side * 0.683, 0.72, z, { lean: Math.PI / 2 }), "#b9b2a2");
  }
  for (const end of [-1, 1]) {
    for (let i = 0; i < 3; i++) bench.add("paint", put(board(1.3, 0.125, 0.05, 0.014), 0, 0.455 + i * 0.127, end * 1.03), red, 0.6);
    bench.add("paint", put(board(1.42, 0.06, 0.1, 0.018), 0, RIM - 0.028, end * 1.05), cream, 0.95);
    // Between the wheels at each end: a nose, and a tail like it.
    bench.add("paint", put(board(0.68, 0.24, 0.66, 0.05), 0, 0.53, end * 1.37), red, 0.7);
    bench.add("paint", put(board(0.7, 0.05, 0.6, 0.02), 0, 0.655, end * 1.35), cream, 0.8);
    bench.add("wood", put(turned(0.034, 0.034, 1.06, 14, 0.008), 0, WHEEL.bottom + WHEEL.radius, end * WHEEL.z, { lean: Math.PI / 2 }));
    for (const side of [-1, 1]) bench.add("wood", put(turned(0.035, 0.035, 0.22, 14), side * 0.24, 0.57, end * 1.77, { tilt: Math.PI / 2 }));
  }
  // It has a face. Only others ever see it.
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.062, 18, 12).scale(1, 1, 0.45)), side * 0.13, 0.715, -1.6), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.033, 14, 10).scale(1, 1, 0.4)), side * 0.13 + 0.012, 0.71, -1.623), "#17120f");
  // The shelf across the front that everything stands on, on two lolly sticks.
  for (let i = 0; i < 2; i++) bench.add("oak", put(board(1.26, 0.035, 0.225, 0.008), 0, SHELF - 0.018, -0.87 + i * 0.23, { turn: i * 0.004 }));
  for (const x of [-0.55, 0.55]) bench.add("wood", put(board(0.05, 0.012, 0.4, 0.006), x, 0.72, -0.8, { tilt: 0.45 }));
  // Taped, plastered, and patched with a bit of a cereal box.
  bench.add("card", put(board(0.012, 0.2, 0.3, 0.004, 1.4), 0.626, 0.6, -0.12, { tilt: 0.09 }));
  for (const [y, z, tilt] of [[0.69, -0.25, 0.8], [0.69, 0.02, -0.7], [0.51, -0.26, -0.75], [0.51, 0.01, 0.9]] as const) bench.add("matt", put(board(0.004, 0.035, 0.12, 0.001), 0.618, y, z, { tilt }), TAPE);
  bench.add("matt", put(board(0.115, 0.066, 0.055, 0.02), -0.659, RIM - 0.03, -0.14), TAPE).add("matt", put(board(0.115, 0.067, 0.05, 0.02), -0.661, RIM - 0.029, -0.09, { turn: 0.12 }), TAPE);
  stickingPlaster(bench, 0.4, RIM + 0.004, -1.05, { turn: 0.35 }, 0.15);
  stickingPlaster(bench, 0.4, RIM + 0.007, -1.05, { turn: -0.9 }, 0.15);
  // Somebody has eaten here.
  const random = new Random("crumbs");
  for (let i = 0; i < 17; i++) bench.add("matt", put(crumb(random.range(0.004, 0.011), i), random.range(-0.36, 0.3) - (i % 3 ? 0.06 : 0), SHELF + 0.006, random.range(-0.69, -0.6), { turn: i }), random.pick(["#d9a25c", "#c58a45", "#e8bd7c"]));
  // The shelf for a keepsake hangs outside.
  bench.add("wood", put(board(0.24, 0.022, 0.24, 0.008), ANCHORS.shelf[0], ANCHORS.shelf[1] - 0.012, ANCHORS.shelf[2]));
  for (const z of [-0.09, 0.09]) bench.add("paint", put(board(0.2, 0.03, 0.02, 0.006), 0.78, 0.79, ANCHORS.shelf[2] + z, { lean: 0.6 }), yellow);
  // A cradle for the torch, sawn from a block.
  const [x, y, z] = ANCHORS.lamp;
  bench.add("paint", put(board(0.13, 0.13, 0.13, 0.014), x, RIM + 0.055, z), navy, 0.7).add("wood", put(turned(0.03, 0.03, 0.12), x, y - 0.13, z));
  return bench.glue();
}

/** The television, with both dials beside its screen. Its front is at z = 0 and it stands on y = 0. */
export async function television(): Promise<THREE.Group> {
  const bench = new Workbench("television");
  bench.add("paint", put(board(0.46, 0.312, 0.19, 0.022), 0, 0.166, -0.1), PAINT.teal, 0.55);
  const frame = roundedShape(TUBE.width + 0.05, TUBE.height + 0.046, 0.034);
  frame.holes.push(new THREE.Path(roundedShape(TUBE.width - 0.006, TUBE.height - 0.006, 0.026).getPoints(8).reverse()));
  bench.add("paint", put(cutOut(frame, 0.024, 0.005), -0.066, 0.19, -0.006), PAINT.cream, 0.5);
  bench.add("matt", put(plain(new THREE.PlaneGeometry(TUBE.width, TUBE.height)), -0.066, 0.19, -0.004), "#0a0806");
  for (const y of [0.246, 0.128]) bench.add("paint", put(plain(new THREE.TorusGeometry(0.056, 0.0095, 10, 36)), 0.163, y, 0.001), PAINT.red);
  for (const x of [-0.17, 0.17]) bench.add("wood", put(turned(0.024, 0.02, 0.02, 14), x, 0.006, -0.1));
  // One ear is a pipe cleaner with a bead of wool on it. The other was lost.
  bench.add("felt", put(cord([[0, 0, 0], [-0.01, 0.05, 0], [-0.045, 0.1, -0.01], [-0.05, 0.16, -0.01]], 0.0065), -0.16, 0.32, -0.12), PAINT.pink);
  bench.add("knit", put(plain(new THREE.SphereGeometry(0.024, 14, 10), 0.3), -0.21, 0.49, -0.13), PAINT.orange);
  bench.add("matt", put(board(0.05, 0.004, 0.1, 0.001), -0.16, 0.324, -0.12, { turn: 0.5 }), TAPE);
  return bench.glue();
}

/** A radio made from one block, a yoghurt lid and two buttons. It stands on y = 0 and faces +z. */
export async function radio(): Promise<THREE.Group> {
  const bench = new Workbench("radio");
  bench.add("paint", put(board(0.2, 0.225, 0.12, 0.018), 0, 0.114, 0), PAINT.orange, 0.7);
  bench.add("paint", put(plain(new THREE.TorusGeometry(0.062, 0.01, 10, 32)), 0, 0.135, 0.061), PAINT.cream);
  bench.add("knit", put(plain(new THREE.SphereGeometry(0.06, 20, 10).scale(1, 1, 0.24), 0.45), 0, 0.135, 0.058), "#7a4a2f");
  for (const [side, color] of [[-1, PAINT.navy], [1, PAINT.green]] as const) bench.add("gloss", put(buttonShape().scale(0.042, 0.06, 0.042), side * 0.05, 0.038, 0.06, { tilt: Math.PI / 2 }), color);
  bench.add("wood", put(board(0.014, 0.2, 0.004, 0.002), 0.075, 0.3, -0.03, { lean: -0.16 }));
  bench.add("paint", put(turned(0.014, 0.014, 0.024, 12), 0.092, 0.4, -0.03), PAINT.red);
  return bench.glue();
}

export interface WagonControls {
  /** The red lever, pulled down. */
  onLever(): void;
  onBrake(): void;
  onWhistle(): void;
}

/** A painted wooden wagon, once somebody's best one. Mended by whoever was there. */
export class Wagon {
  readonly group = new THREE.Group();
  /** What the driver sits in: sways a little, unlike the wheels. Everything but those hangs on it. */
  readonly body = new THREE.Group();
  readonly anchors: Record<AnchorId, THREE.Object3D>;
  /** Front left, front right, back left, back right. */
  readonly wheels: readonly THREE.Object3D[];
  /** The torch. It turns about its handle and shines along -z. */
  readonly lamp = new THREE.Group();
  readonly bumper = new THREE.Group();
  readonly screen = new Screen(640, 480, { ...TUBE, bulge: 0.012 });
  readonly printer: Printer;
  readonly charge = new Gauge("LAMP");
  readonly speed = new Gauge("SPEED");
  readonly buttons: readonly THREE.Mesh[];
  private readonly lever: THREE.Object3D;
  private readonly brake: THREE.Object3D;
  private readonly whistleCord: THREE.Object3D;
  private readonly parts: Record<PartId, Partial<Record<PartState, THREE.Object3D>>>;
  private readonly states: Record<PartId, PartState> = { wheel: "fine", bumper: "fine" };
  private readonly plasters: Record<PartId, THREE.Object3D>;
  private readonly labels: Label[] = [];
  private readonly glow: THREE.MeshBasicMaterial;
  private readonly seat: THREE.MeshStandardMaterial;
  private readonly lens = new THREE.MeshBasicMaterial({ color: "#000" });
  private turnedBy = 0;
  private time = 0;
  /** 0 to 1: how loudly the seat asks for the duck, and the ends of the axle for a wheel. */
  seatGlow = 0;
  axleGlow = 0;

  static async load(): Promise<Wagon> {
    const pieces = {
      chassis: chassis(), television: television(), radio: radio(), wheel: woodenWheel(), perfect: woodenWheel(true),
      bun: bunWheel(), croissant: place("croissant", { scale: 4.4 }), torch: place("pastic_torch_6v", { scale: 1.72 }),
      bumper: bumper(), levers: Promise.all([lever(PAINT.red), lever(PAINT.blue)]), whistle: whistle(), jar: jar(), printerCase: printerCase(), plasters: Promise.all([crossedPlasters(), crossedPlasters()]),
      seat: toySurface("felt", { fuzz: 0.7 }), printerPaint: toySurface("paint", { color: PAINT.green, rough: 0.7 }),
    };
    const made = Object.fromEntries(await Promise.all(Object.entries(pieces).map(async ([id, piece]) => [id, await piece]))) as { [Id in keyof typeof pieces]: Awaited<(typeof pieces)[Id]> };
    return new Wagon(made);
  }

  private constructor(made: { [Id in "chassis" | "television" | "radio" | "wheel" | "perfect" | "bun" | "croissant" | "torch" | "bumper"]: THREE.Group } & { levers: [THREE.Group, THREE.Group]; whistle: { post: THREE.Group; cord: THREE.Group }; jar: { group: THREE.Group; buttons: THREE.Mesh[] }; printerCase: THREE.Group; plasters: THREE.Group[]; seat: THREE.MeshStandardMaterial; printerPaint: THREE.MeshStandardMaterial }) {
    const { body } = this;
    this.group.add(body);
    this.anchors = Object.fromEntries(Object.entries(ANCHORS).map(([id, at]) => {
      const anchor = new THREE.Object3D();
      anchor.position.set(...at);
      body.add(anchor);
      return [id, anchor];
    })) as Record<AnchorId, THREE.Object3D>;
    body.add(made.chassis);

    const set = new THREE.Group();
    set.position.set(0.02, SHELF, -0.77);
    // Tipped back, to be looked down on.
    set.rotation.x = -0.2;
    this.screen.mesh.position.set(-0.066, 0.19, 0.001);
    this.charge.group.position.set(0.163, 0.246, 0);
    this.speed.group.position.set(0.163, 0.128, 0);
    const controls = this.label([{ text: "HOLD THE LIGHT ON A THING TO READ IT", size: 20 }, { text: "SPACE  FAST      ESC  BRAKE", size: 20 }], 0.42, 0.05, 0.25);
    controls.mesh.position.set(-0.005, 0.034, 0.0045);
    controls.mesh.rotation.z = -0.012;
    set.add(made.television, this.screen.mesh, this.charge.group, this.speed.group, controls.mesh);
    body.add(set);

    made.radio.position.set(-0.565, SHELF, -0.86);
    made.radio.rotation.y = 0.42;
    body.add(made.radio);
    this.printer = new Printer(made.printerPaint, 0.25);
    this.printer.group.position.set(0.47, SHELF + 0.03, -0.76);
    this.printer.group.rotation.y = -0.34;
    this.printer.group.add(made.printerCase);
    body.add(this.printer.group);

    made.jar.group.position.set(...ANCHORS.jar);
    body.add(made.jar.group);
    this.buttons = made.jar.buttons;
    const jarLabel = this.label([{ text: "BUTTONS", size: 22, font: FONTS.hand, weight: 400 }], 0.074, 0.03, 0.15);
    jarLabel.mesh.position.set(0.012, 0.045, 0.0635);
    jarLabel.mesh.rotation.set(-0.02, 0.18, 0.05);
    made.jar.group.add(jarLabel.mesh);

    const maker = this.label([{ text: "ENVOY No. 9", size: 25, font: FONTS.hand, weight: 400 }], 0.16, 0.032, 0.1);
    maker.mesh.position.set(-0.2, SHELF - 0.018, -0.5255);
    body.add(maker.mesh);
    for (const side of [-1, 1]) {
      const name = this.label([{ text: "ENVOY No. 9", size: 104, font: FONTS.hand, weight: 400 }], 0.62, 0.115, 0.05);
      name.mesh.position.set(side * 0.683, 0.585, 0.24);
      name.mesh.rotation.y = (side * Math.PI) / 2;
      body.add(name.mesh);
    }

    [this.lever, this.brake] = made.levers;
    for (const [stick, at, text] of [[this.lever, ANCHORS.lever, "FAST"], [this.brake, ANCHORS.brake, "STOP"]] as const) {
      // In a holder, because hands move whatever is right on the wagon along with them.
      const holder = new THREE.Group().add(stick);
      holder.position.set(...at);
      const label = this.label([{ text, size: 38, font: FONTS.hand, weight: 400 }], 0.09, 0.045, 0.15);
      label.mesh.position.set(at[0] - Math.sign(at[0]) * 0.02, RIM + 0.0015, at[2] + 0.13);
      label.mesh.rotation.set(-Math.PI / 2, 0, -Math.sign(at[0]) * 0.08);
      body.add(holder, label.mesh);
    }
    body.add(made.whistle.post);
    this.whistleCord = made.whistle.cord;
    const hook = new THREE.Group().add(this.whistleCord);
    hook.position.set(ANCHORS.whistle[0], 1.27, ANCHORS.whistle[2]);
    body.add(hook);

    this.seat = made.seat;
    this.seat.color.set(PAINT.pink);
    this.seat.emissive.set("#ff8a5c");
    const cushion = new THREE.Mesh(new THREE.SphereGeometry(0.085, 24, 12).scale(1, 0.24, 0.9), this.seat);
    cushion.position.set(ANCHORS.perch[0], ANCHORS.perch[1] - 0.012, ANCHORS.perch[2]);
    cushion.castShadow = cushion.receiveShadow = true;
    body.add(cushion);

    this.wheels = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([side, end]) => {
      const wheel = new THREE.Group();
      wheel.position.set(side! * WHEEL.x, WHEEL.bottom + WHEEL.radius, end! * WHEEL.z);
      if (side === -1 && end === -1) wheel.add(made.wheel, made.perfect, made.bun);
      else wheel.add(made.wheel.clone());
      wheel.rotation.x = side! + end!;
      this.group.add(wheel);
      return wheel;
    });
    this.bumper.position.set(...ANCHORS.bumper);
    made.croissant.position.set(0, -0.13, 0.03);
    made.croissant.rotation.x = 0.35;
    this.bumper.add(made.bumper, made.croissant);
    body.add(this.bumper);

    this.lamp.position.set(...ANCHORS.lamp);
    made.torch.position.y = -0.105;
    made.torch.rotation.y = Math.PI;
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.088, 28).rotateY(Math.PI), this.lens);
    glass.position.set(0, 0.0, -0.176);
    this.lamp.add(made.torch, glass);
    body.add(this.lamp);
    this.parts = { wheel: { fine: made.wheel, bun: made.bun, perfect: made.perfect }, bumper: { fine: made.bumper, croissant: made.croissant } };

    const [wheel, bumper] = made.plasters as [THREE.Group, THREE.Group];
    this.plasters = { wheel, bumper };
    for (const [part, object] of Object.entries(this.plasters) as [PartId, THREE.Object3D][]) {
      object.position.set(...PLASTERS[part].at);
      body.add(object);
    }

    this.glow = new THREE.MeshBasicMaterial({ color: "#000", transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.02, 10, 40).rotateY(Math.PI / 2), this.glow);
    ring.position.set(...ANCHORS.wheel);
    body.add(ring);
    for (const part of ["wheel", "bumper"] as const) this.show(part, "fine");
  }

  private label(lines: ConstructorParameters<typeof Label>[0], width: number, height: number, glow: number): Label {
    const label = new Label(lines, width, height, { background: "#f1e6c9", ink: "#2b211a", wear: 0.5 }, glow);
    this.labels.push(label);
    return label;
  }

  /** What a part is now. `Damage` decides when it changes. */
  show(part: PartId, state: PartState): void {
    this.states[part] = state;
    for (const [id, object] of Object.entries(this.parts[part])) object.visible = id === state;
    this.plaster(part, ["bun", "croissant"].includes(state) ? 1 : 0);
  }
  /** How far the sticking plaster over a mend is down, from 0 to 1. */
  plaster(part: PartId, down: number): void {
    const plaster = this.plasters[part];
    plaster.visible = down > 0;
    plaster.scale.setScalar(2 - down);
    plaster.position.y = PLASTERS[part].at[1] + (1 - down) * 0.15;
  }
  state(part: PartId): PartState {
    return this.states[part];
  }
  /** What hangs on a part in some state, to copy it for something that rolls away. */
  model(part: PartId, state: PartState): THREE.Object3D {
    return this.parts[part][state]!;
  }
  set lensColor(color: THREE.Color) {
    this.lens.color.copy(color);
  }

  /** The lever, the brake and the whistle, for the driver's hands. */
  controls({ onLever, onBrake, onWhistle }: WagonControls): Grip[] {
    const handle = (id: "lever" | "brake", stick: THREE.Object3D, onDone: () => void): Grip => {
      const at = (t: number) => new THREE.Vector3(0, 0.3, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), leverAngle(t)).add(this.anchors[id].position);
      return { id, on: this.body, object: stick, radius: 0.09, enabled: true, verb: "pull", path: at, springsBack: true, onMove: (t) => (stick.rotation.x = leverAngle(t)), onDone };
    };
    const { x, y, z } = this.anchors.whistle.position;
    return [
      handle("lever", this.lever, onLever),
      handle("brake", this.brake, onBrake),
      { id: "whistle", on: this.body, object: this.whistleCord, radius: 0.08, enabled: true, verb: "pull", path: (t) => new THREE.Vector3(x, y - t * 0.13, z), springsBack: true, onMove: (t) => (this.whistleCord.position.y = -t * 0.13), onDone: onWhistle },
    ];
  }

  update(dt: number, speed: number): void {
    this.time += dt;
    const turn = (speed * dt) / WHEEL.radius;
    this.turnedBy += turn;
    for (const wheel of this.wheels) wheel.rotation.x -= turn;
    const run = clamp(speed / 6, 0, 1.5);
    const { body } = this;
    // Track joints, and a chassis that has seen better days. A bun is not quite round.
    const limp = this.states.wheel === "bun" ? (0.5 - 0.5 * Math.cos(this.turnedBy * 2)) * Math.min(run, 1) : 0;
    body.rotation.z = Math.sin(this.time * 2.1) * 0.0045 * run + limp * 0.007;
    body.rotation.x = Math.sin(this.time * 3.3) * 0.002 * run - limp * 0.003;
    body.position.y = Math.max(0, Math.sin(this.turnedBy * WHEEL.radius * 0.97)) ** 14 * 0.006 * run - limp * 0.006;
    this.whistleCord.rotation.set(Math.sin(this.time * 2.7) * 0.05 * run, 0, Math.sin(this.time * 2.1 + 1) * 0.07 * run);
    this.printer.update(dt);
    this.charge.update(dt);
    this.speed.value = clamp(speed / 14, 0, 1);
    this.speed.update(dt, 0.015 * run);
    const pulse = 0.65 + 0.35 * Math.sin(this.time * 4);
    this.seat.emissiveIntensity = this.seatGlow * pulse * 1.2;
    this.glow.color.set("#ffb45e").multiplyScalar(this.axleGlow * pulse);
  }

  dispose(): void {
    scrap(this.group);
    this.screen.dispose();
    this.printer.dispose();
    for (const thing of [...this.labels, this.charge, this.speed]) thing.dispose();
    for (const material of [this.lens, this.glow, this.seat]) material.dispose();
  }
}
const leverAngle = (t: number) => -0.42 + t * 1.25;

async function bumper(): Promise<THREE.Group> {
  const bench = new Workbench("bumper");
  // A stuffed stripe of knitting with a button at each end.
  const sausage = new THREE.CapsuleGeometry(0.085, 1.0, 8, 20, 12).rotateZ(Math.PI / 2);
  const position = sausage.getAttribute("position");
  for (let i = 0; i < position.count; i++) position.setZ(i, position.getZ(i) + (position.getX(i) / 0.6) ** 2 * 0.09);
  sausage.computeVertexNormals();
  bench.add("knit", plain(sausage, 0.5), PAINT.yellow);
  for (const x of [-0.42, -0.14, 0.14, 0.42]) bench.add("felt", put(plain(new THREE.TorusGeometry(0.088, 0.012, 8, 24).rotateY(Math.PI / 2)), x, 0, (x / 0.6) ** 2 * 0.09), PAINT.red);
  return bench.glue();
}
async function lever(color: string): Promise<THREE.Group> {
  const bench = new Workbench(color);
  bench.add("wood", put(turned(0.016, 0.018, 0.3, 14, 0.003), 0, 0.15, 0));
  bench.add("paint", put(plain(new THREE.SphereGeometry(0.046, 22, 16)), 0, 0.32, 0), color, 0.6);
  bench.add("paint", put(turned(0.05, 0.05, 0.06, 20), 0, 0, 0, { lean: Math.PI / 2 }), PAINT.cream, 0.6);
  const stick = await bench.glue();
  stick.rotation.x = leverAngle(0);
  return stick;
}
async function whistle(): Promise<{ post: THREE.Group; cord: THREE.Group }> {
  const [x, , z] = ANCHORS.whistle;
  const stand = new Workbench("whistle");
  stand.add("paint", put(turned(0.02, 0.02, 0.5, 14, 0.004), x + 0.02, 1.06, z - 0.02), PAINT.cream, 0.8);
  for (let i = 0; i < 3; i++) stand.add("paint", put(turned(0.0212, 0.0212, 0.05, 14, 0.002), x + 0.02, 0.95 + i * 0.12, z - 0.02), PAINT.red, 0.6);
  // Three pipes, like the one on a real engine, and none of them the same length.
  for (const [i, length] of [0.17, 0.14, 0.11].entries()) {
    stand.add("paint", put(turned(0.021, 0.021, length, 16, 0.004), x + 0.02 + (i - 1) * 0.043, 1.3 + length / 2, z - 0.02), [PAINT.red, PAINT.yellow, PAINT.blue][i], 0.6);
    stand.add("matt", put(board(0.022, 0.016, 0.01, 0.002), x + 0.02 + (i - 1) * 0.043, 1.335, z + 0.0), "#2b1d14");
  }
  stand.add("paint", put(board(0.15, 0.03, 0.055, 0.008), x + 0.02, 1.295, z - 0.02), PAINT.navy, 0.6);
  const rope = new Workbench("cord");
  rope.add("knit", cord([[0, 0.01, 0.02], [0.004, -0.06, 0.03], [-0.004, -0.13, 0.026], [0, -0.21, 0.02]], 0.007), PAINT.red);
  rope.add("paint", put(plain(new THREE.SphereGeometry(0.03, 18, 14)), 0, -0.21, 0.02), PAINT.yellow, 0.6);
  rope.add("knit", cord([[0, -0.235, 0.02], [0.006, -0.26, 0.022], [0.0, -0.285, 0.02]], 0.0085), PAINT.red);
  return { post: await stand.glue(), cord: await rope.glue() };
}
async function printerCase(): Promise<THREE.Group> {
  const bench = new Workbench("printer");
  bench.add("paint", put(board(0.33, 0.05, 0.2, 0.014), 0, -0.004, 0.01), PAINT.green, 0.7);
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.022, 0.115, 0.17, 0.008), side * 0.163, 0.05, 0), PAINT.cream, 0.7);
    bench.add("paint", put(turned(0.03, 0.03, 0.024, 18), side * 0.187, 0.082, 0.012, { lean: Math.PI / 2 }), PAINT.red, 0.7);
  }
  // It eats till rolls.
  bench.add("paper", put(turned(0.045, 0.045, 0.24, 26, 0.004), 0, 0.075, -0.085, { lean: Math.PI / 2 }), "#fbf4e2");
  return bench.glue();
}
/** Twelve coat buttons, no two the same. Each is its own thing, to be picked out. */
async function jar(): Promise<{ group: THREE.Group; buttons: THREE.Mesh[] }> {
  const group = new THREE.Group();
  const outline = [[0, 0.004], [0.05, 0.004], [0.06, 0.014], [0.06, 0.098], [0.047, 0.116], [0.049, 0.134], [0.053, 0.136]].map(([x, y]) => new THREE.Vector2(x, y));
  const bottle = new THREE.Mesh(new THREE.LatheGeometry(outline, 28), glassMaterial());
  // Glass is drawn last, over what is in it.
  bottle.renderOrder = 2;
  const colors = Object.values(PAINT);
  const buttons: THREE.Mesh[] = [];
  const random = new Random("buttons");
  for (let i = 0; i < 12; i++) {
    const button = (await new Workbench(`button ${i}`).add("gloss", buttonShape().scale(0.056, 0.056, 0.056), colors[i % colors.length]).glue()).children[0] as THREE.Mesh;
    const angle = i * 2.4;
    button.position.set(Math.cos(angle) * 0.024, 0.011 + Math.floor(i / 3) * 0.0155 + (i % 3) * 0.004, Math.sin(angle) * 0.024);
    button.rotation.set(random.range(-0.45, 0.45), random.range(0, 6), random.range(-0.45, 0.45));
    buttons.push(button);
  }
  group.add(bottle, ...buttons);
  return { group, buttons };
}

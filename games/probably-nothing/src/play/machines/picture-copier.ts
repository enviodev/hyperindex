import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { canvasTexture, FONTS } from "../../engine/text.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { board, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Task } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const COPIES = 3;
const BOX = { height: 0.32, depth: 0.27, z: -0.08 };
const FRONT = BOX.z + BOX.depth / 2;
const PICTURE = 0.41;
const ORIGINAL = { x: -0.75, y: BOX.height + 0.335, z: -0.09 };
const BUTTON = { x: 0.02, y: 0.088, z: 0.185, radius: 0.115 };
const copyX = (i: number) => -0.2 + i * 0.48;
const COPY_Y = BOX.height + 0.23;
/** Who had it, oldest first, in a row under each picture. Under a copy there is nobody. */
const OWNERS = 4;
const LINE = { y: 0.215, apart: 0.142, radius: 0.068 };
const EMPTY = { apart: 0.112, radius: 0.047 };
const COIN_Z = FRONT + 0.008;
const seat = (middle: number, i: number, { apart }: { apart: number } = LINE) => middle + (i - (OWNERS - 1) / 2) * apart;

/** However fast somebody presses, the light goes by at most twice a second. */
const SCAN_SECONDS = 0.5;
const POP_SECONDS = 0.5;
/** Seconds after the last copy has come up. */
const SHOW = { first: 0.45, next: 0.36, label: 1.95, over: 3.1 };

/** A duck with sunglasses. It is worth a house. */
function drawDuck(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const c = canvas.getContext("2d")!;
  c.lineJoin = c.lineCap = "round";
  const shape = (color: string, draw: () => void, ink = 13) => {
    c.beginPath();
    draw();
    c.fillStyle = color;
    c.fill();
    if (!ink) return;
    c.strokeStyle = "#20140f";
    c.lineWidth = ink;
    c.stroke();
  };
  c.fillStyle = "#43b7b0";
  c.fillRect(0, 0, 512, 512);
  c.fillStyle = "#5cc9c0";
  for (let i = 0; i < 8; i++) {
    c.beginPath();
    c.moveTo(256, 250);
    c.arc(256, 250, 460, (i / 8) * Math.PI * 2, ((i + 0.5) / 8) * Math.PI * 2);
    c.fill();
  }
  shape("#ffd23c", () => c.ellipse(262, 440, 178, 130, 0, 0, Math.PI * 2));
  shape("#f2b52a", () => c.ellipse(346, 448, 66, 48, -0.35, 0, Math.PI * 2), 10);
  shape("#ffd23c", () => c.arc(236, 218, 128, 0, Math.PI * 2));
  shape("#f2762c", () => {
    c.moveTo(138, 258);
    c.quadraticCurveTo(60, 236, 42, 282);
    c.quadraticCurveTo(96, 336, 176, 306);
    c.closePath();
  });
  // They're a little crooked. He doesn't mind.
  c.save();
  c.translate(226, 200);
  c.rotate(-0.07);
  shape("#20140f", () => c.roundRect(-126, -42, 108, 76, 26));
  shape("#20140f", () => c.roundRect(10, -42, 112, 76, 26));
  c.fillRect(-30, -30, 60, 16);
  c.fillRect(112, -30, 38, 14);
  c.fillStyle = "#ffffff";
  for (const x of [-104, 34]) {
    c.beginPath();
    c.moveTo(x, 14);
    c.lineTo(x + 34, -28);
    c.lineTo(x + 52, -28);
    c.lineTo(x + 18, 14);
    c.fill();
  }
  c.restore();
  shape("#d2452f", () => {
    c.moveTo(150, 116);
    c.quadraticCurveTo(170, 24, 262, 34);
    c.quadraticCurveTo(334, 48, 338, 138);
    c.quadraticCurveTo(244, 88, 150, 116);
  });
  shape("#d2452f", () => c.ellipse(140, 122, 62, 16, -0.2, 0, Math.PI * 2));
  return canvasTexture(canvas);
}

/** Somebody on a wooden coin, that faces +z. */
function owner(who: number): Promise<THREE.Group> {
  const bench = new Workbench(`owner${who}`);
  const { radius } = LINE;
  const at = (x: number, y: number, z: number) => [x * 1.36, y * 1.36, 0.008 + z] as const;
  bench.add("paint", put(lathed(radius, radius, 0.02, 28, 0.004), 0, 0, 0, { tilt: Math.PI / 2 }), [PAINT.cream, PAINT.pink, PAINT.blue, PAINT.yellow][who]!, 0.1);
  const face = (color: string, wide = 0.037) => bench.add("paint", put(lathed(wide, wide, 0.012, 22, 0.003), ...at(0, -0.006, 0.004), { tilt: Math.PI / 2 }), color, 0);
  const triangle = (width: number, height: number) => cutOut(new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(0, height).lineTo(-width / 2, 0), 0.01, 0.002);
  if (who === 0) {
    face("#e8b48c");
    bench.add("paint", put(triangle(0.076, 0.061), ...at(0, 0.004, 0.008)), PAINT.red, 0);
  } else if (who === 1) {
    for (const side of [-1, 1]) bench.add("paint", put(triangle(0.033, 0.038), ...at(side * 0.017, 0.01, 0.002), { lean: -side * 0.25 }), "#4d4a55", 0);
    face("#4d4a55");
  } else if (who === 2) {
    for (const side of [-1, 1]) bench.add("paint", put(lathed(0.022, 0.022, 0.01, 18, 0.002), ...at(side * 0.027, 0.004, 0.002), { tilt: Math.PI / 2 }), "#a7a9b5", 0);
    face("#a7a9b5", 0.034);
    bench.add("paint", put(board(0.015, 0.043, 0.012, 0.005), ...at(0, -0.022, 0.012)), "#a7a9b5", 0);
  }
  if (who < OWNERS - 1) for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.0072, 10, 8)), ...at(side * 0.0115, -0.004, 0.0125)), who === 1 ? "#ffe07a" : "#1b1210");
  return bench.glue();
}
async function boxShape(): Promise<THREE.Group> {
  const bench = new Workbench("copier");
  const { height, depth, z } = BOX;
  bench.add("paint", put(board(2.08, height - 0.03, depth, 0.02), 0, (height - 0.03) / 2, z), PAINT.teal, 0.5);
  bench.add("paint", put(board(2.12, 0.032, depth + 0.03, 0.012), 0, height - 0.018, z), PAINT.cream, 0.4);
  // What copies come out of.
  for (let i = 0; i < COPIES; i++) {
    bench.add("matt", put(board(PICTURE + 0.05, 0.008, 0.05, 0.003), copyX(i), height, z), "#1f1a22");
    bench.add("paint", put(cutOut(roundedShape(0.455, 0.12, 0.05), 0.008, 0.002), copyX(i), LINE.y, FRONT), PAINT.cream, 0.1);
    for (let who = 0; who < OWNERS; who++) bench.add("matt", put(lathed(EMPTY.radius, EMPTY.radius, 0.006, 24, 0.001), seat(copyX(i), who, EMPTY), LINE.y, FRONT + 0.009, { tilt: Math.PI / 2 }), "#8f8168");
  }
  // The line of whoever had the first one.
  bench.add("paint", put(cutOut(roundedShape(0.586, 0.158, 0.07), 0.01, 0.003), ORIGINAL.x, LINE.y, FRONT), PAINT.navy, 0.1);
  // It stands on legs of its own.
  for (const side of [-1, 1]) bench.add("gold", put(lathed(0.014, 0.018, 0.09, 14), ORIGINAL.x + side * 0.16, height + 0.02, ORIGINAL.z), "#dba53f");
  // The ring round the button.
  bench.add("paint", put(board(0.32, 0.05, 0.24, 0.02), BUTTON.x, 0.025, BUTTON.z), PAINT.navy, 0.4);
  bench.add("paint", put(lathed(BUTTON.radius + 0.012, BUTTON.radius + 0.022, 0.035, 34, 0.008), BUTTON.x, BUTTON.y - 0.028, BUTTON.z), PAINT.cream, 0.2);
  return bench.glue();
}
function frameShape(): Promise<THREE.Group> {
  const bench = new Workbench("gold frame");
  const [side, half] = [PICTURE + 0.13, PICTURE / 2 + 0.033];
  for (const way of [-1, 1]) {
    bench.add("gold", put(board(side, 0.066, 0.05, 0.016), 0, way * half, 0), "#e2ab3e").add("gold", put(board(0.066, side, 0.05, 0.016), way * half, 0, 0), "#e2ab3e");
    for (const up of [-1, 1]) bench.add("gold", put(plain(new THREE.SphereGeometry(0.045, 18, 12)), way * half, up * half, 0.01), "#f2c65a");
  }
  return bench.add("card", put(board(PICTURE + 0.02, PICTURE + 0.02, 0.02, 0.003), 0, 0, -0.012)).glue();
}
const copyShape = (i: number) => new Workbench(`copy${i}`).add("paint", put(board(PICTURE + 0.035, PICTURE + 0.035, 0.014, 0.005), 0, 0, 0), "#fbf6e8", 0).glue();
interface Copy {
  object: THREE.Group;
  /** Seconds since it began to come up. Null: it hasn't yet. */
  age: number | null;
}
interface Seat {
  object: THREE.Group;
  /** How far it has jumped out, 0 to 1. */
  jump: number;
}
type State = "closed" | "waitingForPress" | "copying" | "showingWhoHadIt" | "settled";

/** A picture in a gold frame, and a button that makes another one just like it. What it can't copy is the row underneath, of whoever had it. */
export class PictureCopier extends Machine {
  /** How many copies there are. */
  goes = 0;
  private state: State = "closed";
  private since = 0;
  private readonly original: THREE.Object3D;
  private readonly copies: Copy[];
  private readonly owners: Seat[];
  private readonly glass: THREE.MeshStandardMaterial;
  private readonly beam: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly labels: { yours: Label; you: Label };
  private readonly button: Grip;
  private labelGlow = 0;
  private readonly isGentle: boolean;

  static async load(sounds: MachineSounds, isGentle: boolean): Promise<PictureCopier> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const button = new Workbench("button").add("gloss", plain(new THREE.SphereGeometry(BUTTON.radius, 36, 14, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.62, 1)), "#d8402b").add("gloss", put(lathed(BUTTON.radius, BUTTON.radius, 0.03, 34, 0.004), 0, -0.012, 0), "#a82c1d");
    const [box, frame, dome, copies, coins] = await Promise.all([boxShape(), frameShape(), button.glue(), Promise.all(Array.from({ length: COPIES }, (_, i) => copyShape(i))), Promise.all([0, 1, 2, 3].map(owner))]);
    return new PictureCopier(sounds, { box, frame, dome, copies, coins }, isGentle);
  }
  private constructor(sounds: MachineSounds, { box, frame, dome, copies, coins }: Record<"box" | "frame" | "dome", THREE.Group> & Record<"copies" | "coins", THREE.Group[]>, isGentle: boolean) {
    super(sounds);
    this.isGentle = isGentle;
    this.group.add(box);
    // One drawing, four times: there is no telling them apart.
    const map = drawDuck();
    this.glass = new THREE.MeshStandardMaterial({ map, roughness: 0.8, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.14, envMapIntensity: 0.4 });
    litByHalls(this.glass);
    const picture = (z: number) => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(PICTURE, PICTURE), this.glass);
      mesh.position.z = z;
      mesh.receiveShadow = true;
      return mesh;
    };
    this.original = this.moving(frame.add(picture(0.006)), ORIGINAL.x, ORIGINAL.y, ORIGINAL.z);
    const label = (text: string, width: number, height: number, size: number, background: string) => new Label([{ text, size, font: FONTS.hand, weight: 400 }], width, height, { background, ink: "#3a2412" }, 0.2);
    this.labels = { yours: label("YOURS", 0.25, 0.08, 78, "#f7cf52"), you: label("YOU", 0.092, 0.054, 46, PAINT.yellow) };
    this.labels.yours.mesh.position.set(0, -PICTURE / 2 - 0.036, 0.0285);
    this.original.add(this.labels.yours.mesh);
    this.labels.you.mesh.position.z = 0.0115;
    coins[3]!.add(this.labels.you.mesh);
    this.owners = coins.map((object, i) => ({ object: this.moving(object, seat(ORIGINAL.x, i), LINE.y, COIN_Z), jump: 0 }));
    this.copies = copies.map((object, i) => {
      this.moving(object.add(picture(0.0085)), copyX(i), COPY_Y, BOX.z);
      object.visible = false;
      return { object, age: null };
    });
    this.beam = this.moving(new THREE.Mesh(new THREE.PlaneGeometry(0.05, PICTURE), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.3, 1.5), transparent: true, opacity: 0.75, depthWrite: false, fog: false })), 0, 0, 0);
    this.beam.position.set(ORIGINAL.x, ORIGINAL.y, ORIGINAL.z + 0.02);
    this.beam.visible = false;
    this.moving(dome, BUTTON.x, BUTTON.y, BUTTON.z);
    this.button = { id: "copy-button", on: this.group, object: dome, radius: 0.13, enabled: false, verb: "press", onPress: () => this.copy() };
    this.grips.push(this.button);
  }

  open(): void {
    if (this.state !== "closed") return;
    this.state = "waitingForPress";
    this.button.enabled = true;
  }
  get next(): Task | null {
    return this.button.enabled ? { do: "press", grip: this.button } : null;
  }
  get isSettled(): boolean {
    return this.state === "settled";
  }
  private copy(): void {
    this.state = "copying";
    this.since = 0;
    this.button.enabled = false;
    this.sounds.ratchet(this.goes / COPIES);
  }
  finish(): void {
    this.goes = COPIES;
    this.state = "settled";
    this.button.enabled = this.beam.visible = false;
    for (const copy of this.copies) copy.age ??= POP_SECONDS;
  }
  /** Lets go of a copy, for somebody to walk off with. */
  give(i: number): THREE.Object3D {
    return this.copies[i]!.object;
  }

  override update(dt: number): void {
    super.update(dt);
    const before = this.since;
    this.since += dt;
    const at = (moment: number) => before < moment && this.since >= moment;
    if (this.state === "copying") this.scan();
    if (this.state === "showingWhoHadIt") this.showWhoHadIt(at);
    for (const [i, copy] of this.copies.entries()) this.rise(copy, i, dt);
    for (const owner of this.owners) {
      owner.object.scale.setScalar(1 + owner.jump * 0.75);
      owner.object.position.z = COIN_Z + owner.jump * 0.08;
      owner.jump = approach(owner.jump, 0, 3.4, dt);
    }
    const isGlad = this.state === "settled" || (this.state === "showingWhoHadIt" && this.since > SHOW.label);
    this.labelGlow = approach(this.labelGlow, isGlad ? 1 : 0, 4, dt);
    const { mesh } = this.labels.yours;
    mesh.material.emissiveIntensity = 0.2 + this.labelGlow * 0.25;
    mesh.scale.setScalar(1 + this.labelGlow * 0.3);
  }
  /** A bar of light goes over the picture, and only the picture. */
  private scan(): void {
    const share = this.since / SCAN_SECONDS;
    this.beam.visible = share < 1;
    this.beam.position.x = ORIGINAL.x + (smoothstep(0, 1, share) - 0.5) * (PICTURE - 0.05);
    if (share < 1) return;
    const copy = this.copies[this.goes++]!;
    copy.age = 0;
    this.sounds.boing();
    this.sounds.pop(0.9 + this.goes * 0.12);
    this.since = 0;
    this.state = this.goes < COPIES ? "waitingForPress" : "showingWhoHadIt";
    this.button.enabled = this.state === "waitingForPress";
  }
  /** Out of the slot like toast: too far, and back. */
  private rise(copy: Copy, i: number, dt: number): void {
    if (copy.age === null || copy.age > POP_SECONDS) return;
    copy.age += dt;
    const { object } = copy;
    const t = clamp(copy.age / POP_SECONDS, 0, 1);
    const spring = this.isGentle ? smoothstep(0, 0.5, t) : 1 - Math.exp(-7 * t) * Math.cos(t * 13);
    object.visible = true;
    object.scale.set(1 + (1 - spring) * 0.25, Math.max(0.05, spring), 1);
    object.position.y = BOX.height + (COPY_Y - BOX.height) * object.scale.y;
    object.quaternion.copy(turned(-0.04, 0, (i - 1) * -0.012));
  }
  /** One after the other, up to you. */
  private showWhoHadIt(at: (moment: number) => boolean): void {
    for (const [i, owner] of this.owners.entries()) {
      if (!at(SHOW.first + i * SHOW.next)) continue;
      owner.jump = 1;
      this.sounds.tock(i);
    }
    if (at(SHOW.label)) this.sounds.bell(0.4);
    if (this.since > SHOW.over) this.state = "settled";
  }
  override dispose(): void {
    super.dispose();
    for (const label of Object.values(this.labels)) label.dispose();
    this.glass.map!.dispose();
    this.glass.dispose();
    this.beam.material.dispose();
  }
}

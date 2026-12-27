import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { canvasTexture, FONTS } from "../../engine/text.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { board, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { HEAD_BALL, Jury } from "./jury.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const PRINTS = 3;
const PRINT = 0.19;
const PICTURE = 0.4;
const ORIGINAL = { x: -0.79, y: 0.45, z: -0.12 };
/** One wall, with a sheet of paper on it and a folded one. */
const EASEL = { x: 0.02, y: 0.45, z: -0.13, width: 0.9, height: 0.74 };
const FRONT = EASEL.z + 0.025;
const SHEET = { x: -0.19, y: 0.47, width: 0.44, height: 0.6 };
const FOLDED = { x: 0.26, y: 0.44, side: 0.33 };
const SIZE = 0.62;
/** Everybody who collects pictures. The second one has the hat. */
const COLLECTORS = [new THREE.Vector3(0.66, 0, -0.08), new THREE.Vector3(0.98, 0, 0.02)] as const;
/** Up from the middle of the head. */
const FOREHEAD = 0.52;
/** Of somebody a metre tall, where a coat is nearly upright. */
const TUMMY = { y: 0.27, top: 0.214, bottom: 0.262 };
const PAD = { x: -0.24, y: 0.055, z: 0.13 };
const HOME = new THREE.Vector3(PAD.x, PAD.y, PAD.z);
const STAMP = { side: 0.2, high: 0.29 };
/** Its rubber is underneath. Now it faces the wall. */
const AT_THE_WALL = turned(Math.PI / 2);

/** Seconds after the stamp has come down. */
const PRESSED = { squash: 0.12, lifts: 0.34, home: 0.42 };
const REFUSED = { lifts: 0.1, home: 0.6 };
/** What was folded away comes to light, and goes back. */
const FOLD = { opens: 0.3, open: 0.75, hatGoes: 0.7, hatBack: 1.75, shuts: 1.95, shut: 2.35 };
/** Seconds after the third one. */
const SHOW = { first: 0.55, next: 0.36, label: 1.75, over: 2.9 };

type PlaceId = "sheet" | "forehead" | "corner" | "tummy" | "folded";
const PLACES: readonly PlaceId[] = ["sheet", "forehead", "corner", "tummy", "folded"];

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
/** The paper, before anybody has unfolded it, and what was inside. */
function drawFold(isInside: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const c = canvas.getContext("2d")!;
  c.fillStyle = isInside ? "#ffe9a8" : "#fff8e6";
  c.fillRect(0, 0, 512, 512);
  c.fillStyle = "#3a2412";
  c.textAlign = "center";
  const write = (text: string, y: number, size: number) => {
    c.font = `400 ${size}px ${FONTS.hand}`;
    c.fillText(text, 256, y);
  };
  if (isInside) {
    write("...and I get", 118, 102);
    write("all your hats", 216, 102);
    c.strokeStyle = "#6a5a86";
    c.lineWidth = 16;
    c.lineJoin = c.lineCap = "round";
    for (const [x, size] of [[130, 1], [262, 1.15], [396, 0.95]] as const) {
      c.fillStyle = x === 262 ? "#c93c2c" : "#4a82bd";
      c.beginPath();
      c.arc(x, 390, 52 * size, Math.PI, 0);
      c.closePath();
      c.fill();
      c.beginPath();
      c.moveTo(x - 72 * size, 392);
      c.lineTo(x + 72 * size, 392);
      c.stroke();
    }
    return canvasTexture(canvas);
  }
  write("STAMP HERE", 98, 100);
  c.strokeStyle = "#c93c2c";
  c.lineWidth = 12;
  c.setLineDash([34, 24]);
  c.strokeRect(116, 150, 280, 280);
  return canvasTexture(canvas);
}

function easelShape(): Promise<THREE.Group> {
  const { x, y, z, width, height } = EASEL;
  const bench = new Workbench("easel");
  bench.add("paint", put(board(width, height, 0.04, 0.018), x, y, z), PAINT.teal, 0.5);
  for (const side of [-1, 1]) bench.add("wood", put(board(0.06, 0.12, 0.26, 0.016), x + side * (width / 2 - 0.1), 0.05, z + 0.02));
  const paper = roundedShape(SHEET.width, SHEET.height, 0.012);
  bench.add("paint", put(cutOut(paper, 0.008, 0.002), SHEET.x, SHEET.y, FRONT - 0.006), "#fffaf0", 0);
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.016, 14, 10)), SHEET.x + side * 0.19, SHEET.y + SHEET.height / 2 - 0.025, FRONT + 0.008), PAINT.red);
  // The pad that the stamp stands on, and a foot for the gold frame.
  bench.add("paint", put(board(STAMP.side + 0.11, 0.05, STAMP.side + 0.06, 0.018), PAD.x, 0.025, PAD.z), PAINT.navy, 0.5).add("felt", put(board(STAMP.side + 0.05, 0.012, STAMP.side + 0.01, 0.005), PAD.x, 0.05, PAD.z), "#f0a13c");
  bench.add("paint", put(board(0.36, 0.17, 0.22, 0.03), ORIGINAL.x, 0.085, ORIGINAL.z), PAINT.red, 0.5);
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
/** Its rubber is at y = 0, and it is held by the ball on top. */
function stampShape(): Promise<THREE.Group> {
  const { side, high } = STAMP;
  const bench = new Workbench("stamp").add("felt", put(board(side - 0.008, 0.024, side - 0.008, 0.006), 0, 0.012, 0), "#c98c5e");
  bench.add("paint", put(board(side, 0.07, side, 0.022), 0, 0.055, 0), PAINT.orange, 0.5);
  bench.add("paint", put(lathed(0.036, 0.055, 0.11, 24, 0.016), 0, 0.14, 0), PAINT.cream, 0.4);
  return bench.add("paint", put(plain(new THREE.SphereGeometry(0.07, 26, 18)), 0, high - 0.07, 0), PAINT.red, 0.4).glue();
}

interface Print {
  object: THREE.Object3D;
  /** Seconds since it was made. */
  age: number;
}

/** A stamp with a picture on it that is worth a house, and everybody lets themselves be stamped. Only the gold label won't have it. */
export class PictureStamp extends Machine {
  /** What has been stamped, in that order. */
  readonly stamped: PlaceId[] = [];
  private readonly stamp: THREE.Object3D;
  private readonly grip: Grip;
  private readonly original: THREE.Object3D;
  private readonly fold: { flap: THREE.Object3D; since: number | null };
  private readonly prints: Record<PlaceId, Print | null> = { sheet: null, corner: null, forehead: null, tummy: null, folded: null };
  private readonly jury: Jury;
  private readonly ink: THREE.MeshStandardMaterial;
  private readonly papers: THREE.MeshStandardMaterial[];
  private readonly label: Label;
  /** What the stamp is on now, and for how long. */
  private pressing: { on: PlaceId | "label"; since: number; at: THREE.Vector3; turn: THREE.Quaternion } | null = null;
  private refusedFor = 9;
  private shown = 0;
  private glow = 0;
  private isOpen = false;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<PictureStamp> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const [easel, frame, stamp, jury] = await Promise.all([easelShape(), frameShape(), stampShape(), Jury.load(COLLECTORS, isCalm, SIZE)]);
    return new PictureStamp(sounds, isCalm, { easel, frame, stamp, jury });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, { easel, frame, stamp, jury }: Record<"easel" | "frame" | "stamp", THREE.Group> & { jury: Jury }) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.jury = jury;
    this.group.add(easel, jury.group);
    const drawn = (map: THREE.CanvasTexture) => {
      const material = new THREE.MeshStandardMaterial({ map, roughness: 0.8, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.14, envMapIntensity: 0.4, side: THREE.DoubleSide });
      litByHalls(material);
      return material;
    };
    // One drawing for all of them: there is no telling them apart.
    this.ink = drawn(drawDuck());
    this.papers = [drawn(drawFold(false)), drawn(drawFold(true))];
    const picture = new THREE.Mesh(new THREE.PlaneGeometry(PICTURE, PICTURE), this.ink);
    picture.position.z = 0.006;
    picture.receiveShadow = true;
    this.original = this.moving(frame.add(picture), ORIGINAL.x, ORIGINAL.y, ORIGINAL.z);
    this.label = new Label([{ text: "YOURS", size: 92, font: FONTS.hand, weight: 400 }], 0.29, 0.1, { background: "#f7cf52", ink: "#3a2412" }, 0.2);
    this.label.mesh.position.set(0, -PICTURE / 2 - 0.036, 0.0285);
    this.original.add(this.label.mesh);

    const paper = (material: THREE.Material) => new THREE.Mesh(new THREE.PlaneGeometry(FOLDED.side, FOLDED.side), material);
    const inside = paper(this.papers[1]!);
    inside.position.set(FOLDED.x, FOLDED.y, FRONT + 0.002);
    inside.receiveShadow = true;
    this.group.add(inside);
    // It is fixed along its lower edge.
    const outside = paper(this.papers[0]!);
    outside.position.y = FOLDED.side / 2;
    outside.castShadow = outside.receiveShadow = true;
    this.fold = { flap: this.moving(new THREE.Group().add(outside), FOLDED.x, FOLDED.y - FOLDED.side / 2, FRONT + 0.006), since: null };

    this.stamp = this.moving(stamp, ...HOME.toArray());
    this.grip = {
      id: "stamp", on: this.group, object: this.stamp, radius: 0.15, enabled: false, verb: "carry", mass: 0.7, sockets: this.sockets,
      onDrop: (socket) => socket && this.press(socket),
    };
    this.grips.push(this.grip);
    const flat = (id: PlaceId | "label", x: number, y: number, z: number) => this.sockets.push({ id, on: this.group, at: new THREE.Vector3(x, y, z), turn: AT_THE_WALL, snapsWithin: 0.05, accepts: () => id === "label" || (this.isOpen && this.prints[id] === null) });
    for (const id of PLACES) {
      if (id === "sheet") flat(id, SHEET.x - 0.08, SHEET.y + 0.14, FRONT + 0.004);
      else if (id === "corner") flat(id, SHEET.x + 0.09, SHEET.y - 0.12, FRONT + 0.004);
      else if (id === "folded") flat(id, FOLDED.x, FOLDED.y - 0.025, FRONT + 0.01);
      else {
        this.sockets.push({ id, on: this.group, ...this.placeOn(id), snapsWithin: 0.05, accepts: () => this.isOpen && this.prints[id] === null });
      }
    }
    flat("label", ORIGINAL.x, ORIGINAL.y - PICTURE / 2 - 0.036, ORIGINAL.z + 0.035);
  }
  /** Where a stamp comes down on somebody who holds still for it. */
  private placeOn(id: "forehead" | "tummy"): Pick<Socket, "at" | "turn"> {
    if (id === "tummy") return { at: COLLECTORS[1].clone().add(new THREE.Vector3(0, TUMMY.y * SIZE, TUMMY.bottom * SIZE)), turn: AT_THE_WALL };
    const { high, radius } = HEAD_BALL;
    return { at: COLLECTORS[0].clone().add(new THREE.Vector3(0, high + Math.sin(FOREHEAD) * radius, Math.cos(FOREHEAD) * radius).multiplyScalar(SIZE)), turn: turned(Math.PI / 2 - FOREHEAD) };
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = this.grip.enabled = true;
  }
  get goes(): number {
    return this.stamped.length;
  }
  get next(): Task | null {
    const to = this.sockets.find(({ id }) => id !== "label" && !this.stamped.includes(id as PlaceId));
    return this.grip.enabled && to ? { do: "carry", grip: this.grip, to } : null;
  }
  /** Everybody has seen that they are all the same, and that one of them has a label. */
  get isOver(): boolean {
    return this.goes >= PRINTS && this.shown >= SHOW.over;
  }
  applaud(): void {
    this.jury.clap();
  }

  private press({ id, at, turn }: Socket): void {
    this.grip.enabled = false;
    const on = id as PlaceId | "label";
    this.pressing = { on, since: 0, at: at.clone(), turn: turn!.clone() };
    if (on === "label") {
      this.refusedFor = 0;
      this.jury.isPuzzled = true;
      this.sounds.boing(1.1, 1.3);
      this.sounds.bell(0.4);
      return;
    }
    this.sounds.thump();
    this.sounds.impact(1.2, 4, "felt");
    this.jury.isPuzzled = false;
  }
  private print(on: PlaceId): void {
    this.stamped.push(on);
    this.shown = 0;
    const { radius, middle } = HEAD_BALL;
    // On somebody round it is as round as they are.
    const half = PRINT / 2 / SIZE / (on === "tummy" ? TUMMY.bottom : radius);
    const paper = on === "forehead" ? new THREE.SphereGeometry(radius * 1.012, 12, 12, Math.PI / 2 - half, half * 2, Math.PI / 2 - half, half * 2) : on === "tummy" ? new THREE.CylinderGeometry(TUMMY.top, TUMMY.bottom, PRINT / SIZE, 12, 1, true, -half, half * 2) : new THREE.PlaneGeometry(PRINT, PRINT);
    const object = new THREE.Mesh(paper, this.ink);
    object.receiveShadow = true;
    if (on === "forehead") {
      object.position.y = middle;
      object.rotation.x = -FOREHEAD;
      const head = new THREE.Group();
      head.matrixAutoUpdate = false;
      head.matrix = this.jury.heads[0]!;
      this.group.add(head.add(object));
    } else if (on === "tummy") {
      object.position.y = TUMMY.y;
      const coat = new THREE.Group().add(object);
      coat.position.copy(COLLECTORS[1]);
      coat.scale.setScalar(SIZE);
      this.group.add(coat);
    } else if (on === "folded") {
      object.position.set(0, FOLDED.side / 2 - 0.025, 0.002);
      this.fold.flap.add(object);
      this.fold.since = 0;
    } else {
      const { x, y } = this.sockets.find(({ id }) => id === on)!.at;
      object.position.set(x, y, FRONT + 0.004);
      object.rotation.z = on === "sheet" ? 0.07 : -0.09;
      this.group.add(object);
    }
    this.prints[on] = { object, age: 0 };
  }
  /** Three of them, the stamp at home and nothing unfolded, whoever did it. */
  finish(): void {
    for (const id of PLACES) if (this.goes < PRINTS && !this.prints[id]) this.print(id);
    this.pressing = null;
    this.fold.since = null;
    this.stop(this.stamp);
    this.group.attach(this.stamp);
    this.stamp.position.copy(HOME);
    this.stamp.quaternion.identity();
    this.stamp.scale.setScalar(1);
    this.shown = SHOW.over;
    this.grip.enabled = this.jury.isPuzzled = false;
    this.jury.hat = null;
  }

  override update(dt: number): void {
    super.update(dt);
    this.refusedFor += dt;
    this.comeDown(dt);
    this.unfold(dt);
    const before = this.shown;
    // First everybody finds out what they have stamped.
    if (this.goes >= PRINTS && !this.pressing && this.fold.since === null) this.shown += dt;
    this.showThemAll((moment) => before < moment && this.shown >= moment);
    for (const print of Object.values(this.prints)) {
      if (!print) continue;
      print.age += dt;
      print.object.scale.setScalar(1 + Math.sin(clamp(print.age / 0.32, 0, 1) * Math.PI) * 0.22);
    }
    const isGlad = this.shown > SHOW.label;
    this.glow = approach(this.glow, isGlad ? 1 : 0, 4, dt);
    const { mesh } = this.label;
    mesh.material.emissiveIntensity = 0.2 + this.glow * 0.3;
    mesh.scale.setScalar(1 + this.glow * 0.42);
    mesh.position.z = 0.0285 + this.glow * 0.03;
    this.original.rotation.z = Math.exp(-this.refusedFor * 5) * Math.sin(this.refusedFor * 19) * 0.07 * this.sway;
    this.jury.watching = this.stamp.position.distanceTo(HOME) > 0.06 ? this.stamp.position : null;
    this.jury.update(dt);
  }
  private comeDown(dt: number): void {
    const { pressing, stamp } = this;
    if (!pressing) return;
    const before = pressing.since;
    pressing.since += dt;
    const { on, since, at, turn } = pressing;
    const isRefused = on === "label";
    const moments = isRefused ? REFUSED : PRESSED;
    const flat = since < PRESSED.squash * 2 ? Math.sin((since / (PRESSED.squash * 2)) * Math.PI) * this.sway : 0;
    stamp.scale.set(1 + flat * 0.1, 1 - flat * 0.22, 1 + flat * 0.1);
    if (!isRefused && before < PRESSED.squash && since >= PRESSED.squash) this.print(on);
    if (since < moments.lifts) return;
    this.pressing = null;
    stamp.scale.setScalar(1);
    // First away from the wall, or it would go through whatever it has just stamped.
    const away = at.clone().add(new THREE.Vector3(0, isRefused ? 0.25 : 0.02, isRefused ? 0.34 : 0.2));
    this.send(stamp, away, { seconds: 0.16, hop: 0, turn: isRefused ? turned(0.5, 0.4, 0.6) : turn, then: () =>
      this.send(stamp, HOME, { seconds: moments.home, hop: 0.12, then: () => {
        this.sounds.tock(0);
        this.jury.isPuzzled = false;
        this.grip.enabled = this.isOpen && this.goes < PRINTS;
      } }) });
  }
  /** Whoever stamps without reading has said yes to what is underneath, for as long as it takes to notice. */
  private unfold(dt: number): void {
    const { fold } = this;
    if (fold.since === null) return void (fold.flap.rotation.x = 0);
    const before = fold.since;
    fold.since += dt;
    const { since } = fold;
    const at = (moment: number) => before < moment && since >= moment;
    const { opens, open, hatGoes, hatBack, shuts, shut } = FOLD;
    if (at(opens)) this.sounds.creak(0.4);
    if (at(hatGoes)) this.sounds.pop(0.7);
    if (at(hatBack)) this.sounds.pop(1.2);
    const swing = smoothstep(opens, open, since) * (1 - smoothstep(shuts, shut, since));
    fold.flap.rotation.x = swing * (Math.PI - 0.35);
    const out = smoothstep(hatGoes, hatGoes + 0.4, since) * (1 - smoothstep(hatBack - 0.4, hatBack, since));
    this.jury.hat = out > 0 ? { to: new THREE.Vector3(FOLDED.x, FOLDED.y + FOLDED.side / 2 - 0.16, FRONT + 0.1), out } : null;
    this.jury.isPuzzled = since > hatGoes && since < hatBack;
    if (since >= shut) fold.since = null;
  }
  /** Each of them, and then the one that nobody else has. */
  private showThemAll(at: (moment: number) => boolean): void {
    for (const [i, id] of this.stamped.entries()) {
      if (!at(SHOW.first + i * SHOW.next)) continue;
      this.prints[id]!.age = 0;
      this.sounds.tock(i);
    }
    if (at(SHOW.label)) this.sounds.bell(0.6);
  }
  override dispose(): void {
    super.dispose();
    this.jury.dispose();
    this.label.dispose();
    for (const material of [this.ink, ...this.papers]) {
      material.map!.dispose();
      material.dispose();
    }
  }
}

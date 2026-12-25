import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { place } from "../../world/assets.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, scrapWithPictures, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket } from "../hands.ts";
import { Hatch } from "./hatch.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });

const SHOP = new THREE.Vector3(-0.21, 0, -0.02);
const CART = new THREE.Vector3(0.6, 0, 0.16);
const CART_TOP = 0.085;
const TICKET = { width: 0.32, height: 0.245, thick: 0.012 };
/** In the seat of the cart, where a duck ought to be. */
const ON_CART = { at: new THREE.Vector3(CART.x, CART_TOP - 0.008, CART.z), turn: turned(-0.12) };
const ON_COUNTER = { at: new THREE.Vector3(SHOP.x, 0.215, 0.06), turn: turned(-1.05) };
const LYING = turned(-Math.PI / 2 + 0.05);
/** Under the glass and into the dark. */
const INSIDE = new THREE.Vector3(SHOP.x, 0.235, -0.32);
const ELEPHANT = { at: new THREE.Vector3(0.97, 0, -0.06), height: 0.56, turn: 0.4, bow: 0.2 };
/** The carved one is nearly black under a roof, and here he is who it is about. */
const ELEPHANT_LIGHTER = 2.5;

/** When things happen once the ticket is on the counter, in seconds. */
const VISIT = { taken: 0.35, processing: 0.95, dot: 0.6, hides: 2.7, back: 3, hops: 3.7, shuts: 4, bows: 4.7, over: 6 };

/** A duck from the side, looking left, on y = 0. */
function duckShape(size: number): { body: THREE.Shape; beak: THREE.Shape } {
  const s = size;
  const body = new THREE.Shape().moveTo(-0.3 * s, 0).lineTo(0.28 * s, 0).quadraticCurveTo(0.52 * s, 0.12 * s, 0.56 * s, 0.5 * s).quadraticCurveTo(0.38 * s, 0.34 * s, 0.12 * s, 0.42 * s);
  body.quadraticCurveTo(0.04 * s, 0.5 * s, 0.07 * s, 0.62 * s).absarc(-0.16 * s, 0.7 * s, 0.24 * s, -0.33, Math.PI * 1.22, false).quadraticCurveTo(-0.3 * s, 0.44 * s, -0.42 * s, 0.34 * s).quadraticCurveTo(-0.56 * s, 0.12 * s, -0.3 * s, 0);
  const beak = new THREE.Shape().moveTo(-0.37 * s, 0.76 * s).quadraticCurveTo(-0.52 * s, 0.76 * s, -0.62 * s, 0.68 * s).quadraticCurveTo(-0.5 * s, 0.6 * s, -0.36 * s, 0.62 * s).lineTo(-0.37 * s, 0.76 * s);
  return { body, beak };
}
/** The same duck in wood, with an eye. */
function addDuck(bench: Workbench, size: number, thick: number, x: number, y: number, z: number): void {
  const { body, beak } = duckShape(size);
  bench.add("paint", put(cutOut(body, thick, thick * 0.2), x, y, z), PAINT.yellow, 0.2).add("paint", put(cutOut(beak, thick * 1.1, thick * 0.2), x, y, z), PAINT.orange, 0.1);
  bench.add("gloss", put(plain(new THREE.SphereGeometry(0.075 * size, 18, 12).scale(1, 1, 0.5)), x - 0.22 * size, y + 0.76 * size, z + thick), "#17120f");
}

/** A picture of a duck, and what it is worth to him. It stands on its lower edge. */
async function ticket(): Promise<THREE.Group> {
  const { width, height, thick } = TICKET;
  const outline = new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(width / 2, height * 0.38).absarc(width / 2, height / 2, height * 0.12, -Math.PI / 2, Math.PI / 2, true).lineTo(width / 2, height).lineTo(-width / 2, height).lineTo(-width / 2, height * 0.62).absarc(-width / 2, height / 2, height * 0.12, Math.PI / 2, -Math.PI / 2, true).lineTo(-width / 2, 0) as THREE.Shape;
  const bench = new Workbench("duck ticket").add("matt", cutOut(outline, thick, 0.002), PAINT.pink);
  addDuck(bench, 0.15, 0.004, 0.01, 0.082, thick);
  const made = await bench.glue();
  const words = new Label([hand("ONE DUCK", 62)], width * 0.86, 0.064, { background: "#f6ecd2", ink: "#3a2a1c" }, 0.16);
  words.mesh.position.set(0, 0.042, thick + 0.001);
  return made.add(words.mesh);
}

/** Four wheels, a seat, and a string to pull it by. */
function cart(): Promise<THREE.Group> {
  const bench = new Workbench("empty cart");
  bench.add("paint", put(board(0.33, 0.03, 0.15, 0.01), 0, CART_TOP - 0.023, 0), PAINT.blue, 0.6);
  for (const x of [-0.11, 0.11]) for (const z of [-0.08, 0.08]) bench.add("paint", put(lathed(0.036, 0.036, 0.02, 22, 0.005), x, 0.036, z, { tilt: Math.PI / 2 }), PAINT.red, 0.5).add("paint", put(lathed(0.012, 0.012, 0.026, 12, 0.003), x, 0.036, z, { tilt: Math.PI / 2 }), PAINT.cream, 0.2);
  // A lip in front and behind, that whatever rides on it stands between.
  for (const side of [-1, 1]) bench.add("paint", put(board(0.33, 0.022, 0.014, 0.005), 0, CART_TOP, side * 0.034), PAINT.cream, 0.4);
  return bench.glue();
}

/** A window that minds a duck, and an elephant who would like it back. All he has is a ticket, and that is all he has afterwards. */
export class DuckShop extends Machine {
  /** Everything there is to see has been seen. */
  isOver = false;
  private readonly hatch: Hatch;
  private readonly ticket: THREE.Group;
  private readonly elephant: THREE.Object3D;
  /** Seconds since the ticket was put on the counter. Null: it hasn't been. */
  private since: number | null = null;
  private bow = 0;

  static async load(sounds: MachineSounds): Promise<DuckShop> {
    const roof = new Workbench("duck roof");
    addDuck(roof, 0.25, 0.03, 0, 0.9, -0.12);
    const [hatch, made, wheels, elephant, sign, string] = await Promise.all([
      Hatch.load(sounds, PAINT.teal, [hand("WE MIND YOUR DUCK", 104)]),
      ticket(), cart(), place("carved_wooden_elephant", { height: ELEPHANT.height }), roof.glue(),
      new Workbench("empty string").add("knit", cord([[0.165, 0.07, 0], [0.16, 0.2, -0.01], [0.13, 0.36, -0.03], [0.11, 0.46, -0.05]], 0.0065), PAINT.red).glue(),
    ]);
    return new DuckShop(sounds, hatch, { ticket: made, cart: wheels.add(string), elephant, roof: sign });
  }
  private constructor(sounds: MachineSounds, hatch: Hatch, { ticket, cart, elephant, roof }: Record<"ticket" | "cart" | "elephant" | "roof", THREE.Group>) {
    super(sounds);
    this.hatch = hatch;
    hatch.group.position.copy(SHOP);
    hatch.group.add(roof);
    cart.position.copy(CART);
    this.group.add(hatch.group, cart);
    elephant.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      const { material: shared } = node as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      const material = shared.clone();
      // Three leaves these behind when it copies, and with them how things here are drawn and lit.
      material.onBeforeCompile = shared.onBeforeCompile;
      material.customProgramCacheKey = shared.customProgramCacheKey;
      material.color.multiplyScalar(ELEPHANT_LIGHTER);
      node.material = material;
    });
    this.elephant = this.moving(elephant, ...ELEPHANT.at.toArray());
    this.ticket = this.moving(ticket, ...ON_CART.at.toArray());
    this.ticket.quaternion.copy(ON_CART.turn);
    this.place(0);
    const socket: Socket = { id: "counter", on: this.group, ...ON_COUNTER, accepts: () => this.since === null };
    this.sockets.push(socket);
    const grip: Grip = {
      id: "ticket", on: this.group, object: this.ticket, radius: 0.13, enabled: false, verb: "carry", mass: 0.05, sockets: this.sockets,
      onDrop: (landed) => {
        if (!landed) return;
        grip.enabled = false;
        this.since = 0;
        this.sounds.tock();
        this.hatch.gaze = "down";
      },
    };
    this.grips.push(grip);
  }

  /** The ticket can be picked up. */
  open(): void {
    this.grips[0]!.enabled = !this.isGiven;
  }
  /** Whether the ticket has been on the counter. */
  get isGiven(): boolean {
    return this.since !== null;
  }
  /** The blind has come down in front of him. */
  get isShut(): boolean {
    return this.isGiven && this.hatch.isShut;
  }
  /** Shut, and he has his ticket back. */
  finish(): void {
    this.since = VISIT.over;
    this.isOver = true;
    this.stop(this.ticket);
    this.ticket.position.copy(ON_CART.at);
    this.ticket.quaternion.copy(ON_CART.turn);
    this.ticket.visible = true;
    this.grips[0]!.enabled = false;
    this.hatch.gaze = "hiding";
    this.hatch.close();
    this.hatch.say(processing(3));
  }

  override update(dt: number): void {
    super.update(dt);
    this.hatch.update(dt);
    if (this.since !== null && !this.isOver) this.visit(dt, this.since);
    this.bow = approach(this.bow, this.since !== null && this.since >= VISIT.bows ? 1 : 0, 2.2, dt);
    this.place(this.leaning());
  }
  private visit(dt: number, before: number): void {
    const { hatch, ticket } = this;
    const since = (this.since = before + dt);
    const at = (moment: number) => before < moment && since >= moment;
    if (at(VISIT.taken)) this.send(ticket, INSIDE, { seconds: 0.6, hop: 0, turn: LYING });
    if (at(VISIT.processing)) hatch.gaze = "away";
    for (const dots of [0, 1, 2, 3]) if (at(VISIT.processing + dots * VISIT.dot)) hatch.say(processing(dots));
    if (at(VISIT.processing + VISIT.dot * 1.5)) hatch.gaze = "about";
    if (at(VISIT.hides)) hatch.gaze = "hiding";
    if (at(VISIT.back)) this.send(ticket, ON_COUNTER.at, { seconds: 0.55, hop: 0, turn: ON_COUNTER.turn });
    if (at(VISIT.hops)) this.send(ticket, ON_CART.at, { seconds: 0.5, hop: 0.12, turn: ON_CART.turn, then: () => this.sounds.tock() });
    if (at(VISIT.shuts)) hatch.close(0.75);
    if (at(VISIT.bows)) this.sounds.creak(0.9);
    if (since >= VISIT.over) this.isOver = true;
  }
  /** He leans in while there is hope. */
  private leaning(): number {
    const since = this.since ?? 0;
    return smoothstep(0, VISIT.processing, since) * (1 - smoothstep(VISIT.hides, VISIT.shuts, since));
  }
  private place(leaning: number): void {
    const { elephant, bow } = this;
    elephant.position.copy(ELEPHANT.at).x -= 0.03 * leaning;
    elephant.rotation.set(0, ELEPHANT.turn, ELEPHANT.bow * clamp(bow - leaning * 0.35, -1, 1), "YXZ");
  }
  override dispose(): void {
    scrapWithPictures(this.ticket);
    this.elephant.traverse((node) => {
      if (node instanceof THREE.Mesh) (node.material as THREE.Material).dispose();
    });
    super.dispose();
    this.hatch.dispose();
  }
}
const processing = (dots: number) => [hand(`PROCESSING${".".repeat(dots)}`, 104)];

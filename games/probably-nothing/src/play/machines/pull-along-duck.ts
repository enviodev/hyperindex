import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS, type TextLine } from "../../engine/text.ts";
import { animalShape } from "../../life/bodies.ts";
import { face, flatFront } from "../../world/face.ts";
import { cutOut, Label, PAINT, plain, put, scrapWithPictures, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip } from "../hands.ts";
import { Hatch } from "./hatch.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const hand = (text: string, size: number): TextLine => ({ text, size, font: FONTS.hand, weight: 400 });

const SHOP = new THREE.Vector3(-0.42, 0, -0.04);
/** Under the shutter, over the counter, down to the floor and along it: the way that the string has to go. */
const WAY = new THREE.CatmullRomCurve3([[-0.3, 0.235, -0.24], [-0.27, 0.232, 0.0], [-0.22, 0.215, 0.13], [-0.1, 0.1, 0.15], [0.06, 0.06, 0.1], [0.28, 0.055, 0.07], [0.84, 0.055, 0.12]].map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, "centripetal");
const LONG = WAY.getLength();
/** Metres from the shutter to the ball at the end of the string: before anybody pulls, and after. */
const BALL = { from: LONG - 0.53, to: LONG - 0.03, radius: 0.082 };
/** Where the ball is, this share of the way. */
const ballAt = (t: number) => WAY.getPointAt((BALL.from + (BALL.to - BALL.from) * t) / LONG).setY(BALL.radius);
/** Metres from the ball back to what the string is tied to. */
const TIED = BALL.to - 0.27;
const BEADS = { apart: 0.062, radius: 0.022 };
const TICKET = { width: 0.4, height: 0.3, thick: 0.014 };
const ELEPHANT = { at: new THREE.Vector3(0.98, 0, -0.1), height: 0.6, turn: 0.35 - Math.PI / 2, bow: 0.24 };
/** Seconds after the end of the string has come out. */
const ENDS = { bows: 1, over: 3.4 };
const KNOCK = { seconds: 0.45, deep: 0.01 };

/** A duck from the side, looking right, on y = 0. */
function duckShape(size: number): { body: THREE.Shape; beak: THREE.Shape } {
  const s = size;
  const body = new THREE.Shape().moveTo(0.3 * s, 0).lineTo(-0.28 * s, 0).quadraticCurveTo(-0.52 * s, 0.12 * s, -0.56 * s, 0.5 * s).quadraticCurveTo(-0.38 * s, 0.34 * s, -0.12 * s, 0.42 * s);
  body.quadraticCurveTo(-0.04 * s, 0.5 * s, -0.07 * s, 0.62 * s).absarc(0.16 * s, 0.7 * s, 0.24 * s, Math.PI + 0.33, -Math.PI * 0.22, true).quadraticCurveTo(0.3 * s, 0.44 * s, 0.42 * s, 0.34 * s).quadraticCurveTo(0.56 * s, 0.12 * s, 0.3 * s, 0);
  const beak = new THREE.Shape().moveTo(0.37 * s, 0.76 * s).quadraticCurveTo(0.52 * s, 0.76 * s, 0.62 * s, 0.68 * s).quadraticCurveTo(0.5 * s, 0.6 * s, 0.36 * s, 0.62 * s).lineTo(0.37 * s, 0.76 * s);
  return { body, beak };
}
/** The same duck in wood, on four wheels, as every child has had one. */
function addDuck(bench: Workbench, size: number, thick: number, x: number, y: number, z: number): void {
  const { body, beak } = duckShape(size);
  const wheel = size * 0.15;
  const floor = y + wheel * 1.35;
  bench.add("paint", put(cutOut(body, thick, thick * 0.2), x, floor, z), PAINT.yellow, 0.2).add("paint", put(cutOut(beak, thick * 1.1, thick * 0.2), x, floor, z), PAINT.orange, 0.1);
  bench.add("gloss", put(plain(new THREE.SphereGeometry(0.075 * size, 18, 12).scale(1, 1, 0.5)), x + 0.22 * size, floor + 0.76 * size, z + thick), "#2a1a1c");
  for (const side of [-1, 1]) bench.add("paint", put(lathed(wheel, wheel, thick * 0.7, 22, thick * 0.15), x + side * size * 0.24, y + wheel, z + thick * 1.2, { tilt: Math.PI / 2 }), PAINT.red, 0.3).add("paint", put(lathed(wheel * 0.35, wheel * 0.35, thick * 0.8, 14, thick * 0.1), x + side * size * 0.24, y + wheel, z + thick * 1.3, { tilt: Math.PI / 2 }), PAINT.cream, 0.1);
}

/** A picture of the duck. Its origin is in its middle. */
async function ticketShape(): Promise<THREE.Group> {
  const { width, height, thick } = TICKET;
  const [w, h, bite] = [width / 2, height / 2, height * 0.12];
  const outline = new THREE.Shape().moveTo(-w, -h).lineTo(w, -h).lineTo(w, -bite).absarc(w, 0, bite, -Math.PI / 2, Math.PI / 2, true).lineTo(w, h).lineTo(-w, h).lineTo(-w, bite).absarc(-w, 0, bite, Math.PI / 2, -Math.PI / 2, true).lineTo(-w, -h) as THREE.Shape;
  const bench = new Workbench("duck ticket").add("matt", cutOut(outline, thick, 0.002), PAINT.pink);
  addDuck(bench, 0.15, 0.005, -0.005, -0.045, thick);
  const made = await bench.glue();
  const words = new Label([hand("ONE DUCK", 68)], width * 0.8, 0.066, { background: "#f6ecd2", ink: "#3a2a1c" }, 0.2);
  words.mesh.position.set(0, -0.09, thick + 0.001);
  return made.add(words.mesh);
}

/** A shop that minds a duck, and its string, which comes out under the shutter. Whoever pulls it finds out what is on the other end. */
export class PullAlongDuck extends Machine {
  /** Everything there is to see has been seen. */
  isOver = false;
  private readonly hatch: Hatch;
  private readonly ticket: THREE.Group;
  private readonly elephant: THREE.Object3D;
  private readonly beads: THREE.Object3D[];
  /** 0 to 1: how much of the string has come out. */
  private pulled = 0;
  /** Seconds since all of it has. Null: it hasn't. */
  private since: number | null = null;
  private knocked = 9;
  private bow = 0;
  private readonly sway: number;

  static async load(sounds: MachineSounds, isCalm = false): Promise<PullAlongDuck> {
    const roof = new Workbench("duck on the roof");
    addDuck(roof, 0.34, 0.05, 0, 0.9, -0.14);
    const ball = new Workbench("ball on a string").add("paint", plain(new THREE.SphereGeometry(BALL.radius, 26, 18)), PAINT.red, 0.3);
    face(ball, "paint", { at: [0, 0, 0], width: BALL.radius * 1.7, front: flatFront(BALL.radius * 0.9) });
    const bead = (i: number) => new Workbench(`bead ${i}`).add("paint", plain(new THREE.SphereGeometry(BEADS.radius, 12, 9)), i % 2 ? PAINT.cream : PAINT.red, 0).glue();
    const [hatch, sign, handle, ticket, elephant, beads] = await Promise.all([
      Hatch.load(sounds, PAINT.teal, [hand("WE MIND YOUR DUCK", 104)]), roof.glue(), ball.glue(), ticketShape(), animalShape("elephant"), Promise.all(Array.from({ length: Math.floor(TIED / BEADS.apart) }, (_, i) => bead(i))),
    ]);
    return new PullAlongDuck(sounds, isCalm, hatch, { sign, handle, ticket, elephant }, beads);
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, hatch: Hatch, { sign, handle, ticket, elephant }: Record<"sign" | "handle" | "ticket" | "elephant", THREE.Group>, beads: THREE.Group[]) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.hatch = hatch;
    hatch.lift(0);
    hatch.group.position.copy(SHOP);
    hatch.group.add(sign);
    this.group.add(hatch.group);
    elephant.scale.setScalar(ELEPHANT.height);
    this.elephant = this.moving(elephant, ...ELEPHANT.at.toArray());
    this.ticket = this.moving(ticket);
    this.beads = beads.map((bead) => this.moving(bead));
    this.grips.push(
      {
        id: "string", on: this.group, object: this.moving(handle, ...ballAt(0).toArray()), radius: 0.12, enabled: false, verb: "pull", springsBack: false, isTrack: true, byItself: 1.5,
        path: ballAt,
        onMove: (t) => (this.pulled = t),
        onDone: () => {
          this.since = 0;
          this.sounds.tock();
        },
      },
      { id: "shutter", on: this.group, object: hatch.group, radius: 0.2, enabled: false, verb: "press", onPress: () => this.knock() },
    );
    this.place(0);
  }

  /** The string can be pulled, and the shop can be knocked at. */
  open(): void {
    const [string, shutter] = this.grips as [Grip, Grip];
    string.enabled = !this.isPulled;
    shutter.enabled = true;
  }
  /** Whether what was on the other end has come out. */
  get isPulled(): boolean {
    return this.since !== null;
  }
  /** Nobody comes. */
  private knock(): void {
    this.knocked = 0;
    this.sounds.impact(1, 2.4, "box");
  }
  finish(): void {
    this.pulled = 1;
    this.since = ENDS.over;
    this.isOver = true;
    for (const grip of this.grips) grip.enabled = false;
    this.grips[0]!.object.position.copy(ballAt(1));
  }

  override update(dt: number): void {
    super.update(dt);
    this.hatch.update(dt);
    this.knocked += dt;
    if (this.since !== null) {
      const before = this.since;
      this.since += dt;
      if (before < ENDS.bows && this.since >= ENDS.bows) this.sounds.creak(0.9);
      this.isOver ||= this.since >= ENDS.over;
    }
    this.place(dt);
  }
  private place(dt: number): void {
    const { pulled, elephant, hatch } = this;
    const ball = BALL.from + (BALL.to - BALL.from) * pulled;
    for (const [i, bead] of this.beads.entries()) {
      const at = ball - (i + 1) * BEADS.apart;
      bead.visible = at > 0.02;
      if (bead.visible) WAY.getPointAt(at / LONG, bead.position);
    }
    // It comes out lying down, and leans back once it is over the edge of the counter.
    const at = ball - TIED;
    const isOut = smoothstep(0.1, 0.25, at);
    this.ticket.visible = at > 0.02;
    if (this.ticket.visible) WAY.getPointAt(clamp(at / LONG, 0, 1), this.ticket.position);
    this.ticket.position.x -= 0.05;
    this.ticket.position.y += 0.02 + isOut * 0.13;
    this.ticket.quaternion.copy(turned(-Math.PI / 2 + 0.1 + isOut * 0.98));

    const shakes = Math.max(0, 1 - this.knocked / KNOCK.seconds) * this.sway;
    hatch.group.position.z = SHOP.z + Math.sin(this.knocked * 40) * KNOCK.deep * shakes;
    // He leans in while there is hope.
    this.bow = approach(this.bow, this.since === null ? -0.3 * pulled : this.since >= ENDS.bows ? 1 : -0.3, 2.2, dt);
    elephant.rotation.set(ELEPHANT.bow * this.bow, ELEPHANT.turn, 0, "YXZ");
  }
  override dispose(): void {
    scrapWithPictures(this.ticket);
    super.dispose();
    this.hatch.dispose();
  }
}

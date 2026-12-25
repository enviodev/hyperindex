import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { drawnWayHome } from "../cabin/crayon.ts";
import { lerp, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS, type TextLine } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { type Ending, endWall, solid } from "../ride/endings.ts";
import type { Ride } from "../ride/ride.ts";
import type { Line } from "../story/script.ts";
import type { Gap } from "../world/daylight.ts";
import { beam } from "../world/surfaces.ts";
import { toySurface } from "../world/toys.ts";
import { Label, PAINT, scrapWithPictures } from "../world/workshop.ts";
import { DAY_SIGNS } from "./any-day-lines.ts";
import type { Outcome } from "./sharing.ts";

/** Where somebody goes from the end of a day. */
export type AfterDay = { to: "home" } | { to: "whole ride" } | { to: "another day"; day: string };

/** The last hall opens into a cardboard box on its side. In metres, `depth` along the line. */
const BOX = { half: 2.45, height: 3.6, depth: 5 };
/** What was cut out of its lid: `into` the box, `along` the line and `across` it. It is behind the signs: the sun comes down onto the drawing at the back, and nothing that has to be read stands in it. */
const HOLE = { x: 0.45, into: 4.45, along: 0.85, across: 3.6 };
/** The same in its right side: this sun lands beside the signs, as low as they hang. */
const WINDOW = { into: 4.3, along: 1.05, y: 2.4, high: 1.5 };
/** Degrees to the right of straight ahead. For the sun to be on what faces the wagon it has to be behind it, and it goes round over these metres before the box. */
const SUN = { from: 60, to: 150, starts: 20, ends: 3 };
/**
 * A post with the date on it, and what can be pressed below. `before` is how far it is from the back of the box: a hand
 * reaches 4.5 m. All of it is no wider than a phone held upright shows from the wagon.
 */
const POST = { before: 1.5, width: 2.86, date: { y: 2.35, height: 0.98 }, sign: { height: 0.44, rows: [1.57, 1.08], gap: 0.12 } };
/** How high the player's eyes rest. What is said hangs in the top of the picture, and the date stays below it. */
const LOOK_AT = 1.45;
const STOPS_BEFORE = 5.2;
/** Eight halls would be over before anybody had read one: a share of the usual speed. */
const PACE = 0.4;
/** Seconds a sign says what became of the link before it can be sent again. */
const ANSWER_SECONDS = 8;
const PAPER = { background: "#f1e2bd", ink: "#1c0c08" };
const INK_OF_THE_FACT = "#5a1409";
/** Share of their own light that the papers bring, so that they can be read in the shade. */
const GLOW = 0.3;

/** What there is to tell about a day, on as few lines as leave it large, and all of them about as long. */
function linesOf(fact: string): string[] {
  const words = fact.split(" ");
  const most = Math.ceil(fact.length / 31);
  for (let width = Math.ceil(fact.length / most); ; width++) {
    const lines = [words[0]!];
    for (const word of words.slice(1)) {
      const longer = `${lines.at(-1)} ${word}`;
      if (longer.length <= width) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    if (lines.length <= most) return lines;
  }
}
function dateAndFact(date: string, fact: string): TextLine[] {
  const style = { font: FONTS.hand, weight: 700 };
  const lines = linesOf(fact);
  // As large as leaves all of it on the board.
  const size = lines.length > 2 ? { date: 330, fact: 165 } : { date: 400, fact: 195 };
  return [{ text: date, size: size.date, ...style }, ...lines.map((text) => ({ text, size: size.fact, color: INK_OF_THE_FACT, ...style }))];
}

/** On two lines, if it needs them. */
function lettering(text: string): TextLine[] {
  const style = { font: FONTS.hand, weight: 700 };
  const words = text.split(" ");
  if (text.length < 14) return [{ text, size: 230, ...style }];
  const half = Math.ceil(words.length / 2);
  return [words.slice(0, half), words.slice(half)].map((part) => ({ text: part.join(" "), size: 168, ...style }));
}

interface Sign {
  label: Label;
  grip: Grip;
}
export interface DayEndingOptions {
  date: string;
  /** What there is to tell about it. */
  fact: string;
  isFamous: boolean;
  /** Somebody came by a friend's link, and hasn't had a day of their own. */
  isSomebodyElses: boolean;
  farewell: Line[];
  send: () => Promise<Outcome>;
}

/** The end of a day's line: the date, what there is to tell about it, and signs to press under it. */
export class DayEnding implements Ending {
  readonly stopShort = STOPS_BEFORE - BOX.depth;
  readonly depth = BOX.depth;
  /** Which way was chosen. */
  next: AfterDay = { to: "home" };
  private readonly options: DayEndingOptions;
  private readonly group = new THREE.Group();
  private readonly signs: Sign[] = [];
  private choose!: () => void;
  private readonly chosen = new Promise<void>((done) => (this.choose = done));
  private answered: { label: Label; left: number } | null = null;
  private onRemoved: (() => void) | null = null;

  constructor(options: DayEndingOptions) {
    this.options = options;
  }

  start(ride: Ride): void {
    const { endZ, openings } = ride.tunnel;
    this.buildBox(endZ);
    this.buildPost(ride, endZ - BOX.depth + POST.before);
    ride.scene.add(this.group);
    const hole: Gap = { hall: ride.tunnel.halls.length, side: 0, x: HOLE.x, y: BOX.height, z: endZ - HOLE.into, width: HOLE.along, height: HOLE.across, bars: [0, 0] };
    const window: Gap = { hall: hole.hall, side: 1, x: BOX.half, y: WINDOW.y, z: endZ - WINDOW.into, width: WINDOW.along, height: WINDOW.high, bars: [0, 0] };
    ride.daylight.setOpenings([...openings, hole, window]);
    ride.brakes.set("a short line", PACE);
    this.onRemoved = () => ride.brakes.delete("a short line");
  }

  private buildBox(endZ: number): void {
    const card = toySurface("card");
    // Painted like the sky, so that the sun has something blue to be gold on.
    const sky = toySurface("paint", { color: "#8fc9e0" });
    const { half, height, depth } = BOX;
    const back = endZ - depth;
    const mouth = new THREE.Path([[-half, 0], [-half, height], [half, height], [half, 0]].map(([x, y]) => new THREE.Vector2(x, y)));
    const [left, right] = [HOLE.x - HOLE.across / 2, HOLE.x + HOLE.across / 2];
    const [near, far] = [endZ - HOLE.into + HOLE.along / 2, endZ - HOLE.into - HOLE.along / 2];
    const lid = (x0: number, x1: number, z0: number, z1: number) => beam(x1 - x0, 0.07, z0 - z1, (x0 + x1) / 2, height + 0.035, (z0 + z1) / 2);
    const wall = (side: number, from: number, to: number, y0: number, y1: number) => beam(0.07, y1 - y0, to - from, side * (half + 0.035), (y0 + y1) / 2, endZ - (from + to) / 2);
    const [sill, top] = [WINDOW.y - WINDOW.high / 2, WINDOW.y + WINDOW.high / 2];
    const [opens, closes] = [WINDOW.into - WINDOW.along / 2, WINDOW.into + WINDOW.along / 2];
    const walls = [wall(-1, 0, depth, 0, height), wall(1, 0, opens, 0, height), wall(1, closes, depth, 0, height), wall(1, opens, closes, 0, sill), wall(1, opens, closes, top, height)];
    const flap = beam(0.3, 0.05, HOLE.along * 0.96, -0.15, 0, 0).rotateZ(0.9).translate(left, height, endZ - HOLE.into);
    const front = endWall(card, endZ, mouth);
    // It goes up past the lid, and would stand between the sun and the hole.
    front.castShadow = false;
    this.group.add(
      front,
      endWall(sky, back),
      solid(mergeGeometries([...walls, lid(-half, left, endZ, back), lid(right, half + 0.07, endZ, back), lid(left, right, endZ, near), lid(left, right, far, back), flap]), sky),
      solid(beam(half * 2, 0.04, depth, 0, -0.02, endZ - depth / 2), card),
    );
    const drawing = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.74), new THREE.MeshStandardMaterial({ map: canvasTexture(drawnWayHome()), transparent: true, roughness: 1, depthWrite: false }));
    drawing.position.set(0, 1.9, back + 0.03);
    drawing.receiveShadow = true;
    this.group.add(drawing);
  }

  private buildPost(ride: Ride, z: number): void {
    const { width, date, sign } = POST;
    const wood = toySurface("wood");
    const top = date.y + date.height / 2;
    this.group.add(
      solid(mergeGeometries([-1, 1].map((side) => beam(0.1, top + 0.16, 0.1, side * (width / 2 - 0.3), (top + 0.16) / 2, z - 0.09))), wood),
      solid(mergeGeometries([beam(1.9, 0.3, 0.34, 0, 0.5, z + 0.35), beam(0.24, 0.7, 0.24, -0.6, 0.3, z + 0.25), beam(0.24, 0.7, 0.24, 0.6, 0.3, z + 0.25)]), wood),
      solid(beam(width, date.height + 0.08, 0.06, 0, date.y, z), toySurface("paint", { color: PAINT.orange })),
    );
    const board = new Label(dateAndFact(this.options.date, this.options.fact), width - 0.1, date.height, PAPER, GLOW);
    board.mesh.position.set(0, date.y, z + 0.034);
    this.group.add(board.mesh);

    const goes = (next: AfterDay) => () => {
      this.next = next;
      this.choose();
    };
    const [upper, lower] = sign.rows as [number, number];
    const half = (width - sign.gap) / 2;
    const [left, right] = [-(half + sign.gap) / 2, (half + sign.gap) / 2];
    const { isFamous, isSomebodyElses } = this.options;
    this.hang(ride, isSomebodyElses ? DAY_SIGNS.yours : DAY_SIGNS.another, PAINT.yellow, isFamous ? { x: left, y: upper, z, width: half } : { x: 0, y: upper, z, width }, () => void this.askWhichDay(ride));
    const sending = this.hang(ride, DAY_SIGNS.send, PAINT.red, { x: left, y: lower, z, width: half }, () => void this.share(sending));
    this.hang(ride, DAY_SIGNS.home, PAINT.blue, { x: right, y: lower, z, width: half }, goes({ to: "home" }));
    if (isFamous) this.hang(ride, DAY_SIGNS.whole, PAINT.green, { x: right, y: upper, z, width: half }, goes({ to: "whole ride" }));
  }
  private hang(ride: Ride, text: string, color: THREE.ColorRepresentation, { x, y, z, width }: { x: number; y: number; z: number; width: number }, press: () => void): Sign {
    const { height } = POST.sign;
    const board = new THREE.Group();
    const label = new Label(lettering(text), width - 0.1, height - 0.09, PAPER, GLOW);
    label.mesh.position.z = 0.034;
    board.add(solid(beam(width, height, 0.06), toySurface("paint", { color })), label.mesh);
    board.position.set(x, y, z);
    // Somebody with small hands did the nails.
    board.rotation.z = Math.sin(x * 7 + y * 5) * 0.012;
    this.group.add(board);
    const grip: Grip = { id: `day-${text}`, on: this.group, object: board, radius: width / 2, enabled: false, verb: "press", onPress: press };
    ride.hands.add(grip);
    const sign = { label, grip };
    this.signs.push(sign);
    return sign;
  }

  private async askWhichDay(ride: Ride): Promise<void> {
    const day = await ride.askWhichDay();
    if (!day) return;
    this.next = { to: "another day", day };
    this.choose();
  }
  private async share({ label, grip }: Sign): Promise<void> {
    grip.enabled = false;
    const outcome = await this.options.send();
    label.write(lettering(outcome === "cancelled" ? DAY_SIGNS.kept : outcome === "shared" ? DAY_SIGNS.shared : outcome === "copied" ? DAY_SIGNS.copied : DAY_SIGNS.send));
    grip.enabled = true;
    this.answered = { label, left: ANSWER_SECONDS };
  }

  update(ride: Ride, dt: number): void {
    const round = smoothstep(SUN.starts, SUN.ends, ride.remaining);
    if (round > 0) ride.daylight.sunSide = lerp(SUN.from, SUN.to, round);
    if (!this.answered || (this.answered.left -= dt) > 0) return;
    this.answered.label.write(lettering(DAY_SIGNS.send));
    this.answered = null;
  }
  async arrive(ride: Ride): Promise<void> {
    for (const { grip } of this.signs) grip.enabled = true;
    ride.hands.breathing = this.signs.slice(0, 3).map(({ grip }) => grip);
    ride.onLever = () => this.choose();
    ride.glanceAt = new THREE.Vector3(0, LOOK_AT, ride.tunnel.endZ - BOX.depth + POST.before);
    void ride.services.talk.say(this.options.farewell);
    await this.chosen;
  }
  dispose(): void {
    this.onRemoved?.();
    scrapWithPictures(this.group);
  }
}

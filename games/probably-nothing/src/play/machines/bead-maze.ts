import * as THREE from "three";
import { approach, clamp } from "../../engine/math.ts";
import { board, cutOut, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Task } from "../hands.ts";
import { Machine, type MachineSounds } from "./machine.ts";

const DOORS = 5;
const HOUSE = { first: -0.6, apart: 0.375, width: 0.355, height: 0.68, front: -0.06, deep: 0.17 };
const DOOR = { width: 0.225, height: 0.45, thick: 0.024 };
/** Wide enough to look out of with both eyes. */
const SLOT = { y: 0.3, width: 0.172, height: 0.1 };
const PLATE_Y = 0.565;
const WALLS = ["#e79aa2", "#efc35a", "#8fb6d6", "#9cc08a", "#eaa36c"] as const;
const FRONT_DOORS = [PAINT.navy, PAINT.teal, PAINT.red, PAINT.blue, PAINT.green] as const;
const FACES = ["#e9b985", "#c99464", "#f2d3a8", "#b98260", "#e9b985"] as const;
const houseX = (door: number) => HOUSE.first + door * HOUSE.apart;

type Mark = readonly [shape: "round" | "square" | "star" | "triangle", color: string];
/** Who lives where. The last two begin and end alike, and only the middle says which is which. */
const NAMES: readonly (readonly [Mark, Mark, Mark])[] = [
  [["star", PAINT.pink], ["round", PAINT.teal], ["square", PAINT.orange]],
  [["triangle", PAINT.blue], ["square", PAINT.red], ["round", PAINT.yellow]],
  [["square", PAINT.green], ["triangle", PAINT.orange], ["star", PAINT.blue]],
  [["round", PAINT.red], ["star", PAINT.yellow], ["triangle", PAINT.green]],
  [["round", PAINT.red], ["square", PAINT.blue], ["triangle", PAINT.green]],
];
/** The door that the letters are for, at the end of the wire. */
const THEIRS = DOORS - 1;

const LOW = 0.115;
const [LEFT, FRONT] = [-1.03, 0.17];
/** Up the post, over hills, once round, and past every door. */
const WIRE = new THREE.CatmullRomCurve3(([
  [LEFT, 0.05, FRONT], [LEFT, 0.5, FRONT], [-0.93, 0.76, FRONT], [-0.79, 0.66, FRONT], [-0.71, 0.25, FRONT], [houseX(0), LOW, FRONT],
  [-0.49, 0.26, FRONT], [-0.41, 0.6, FRONT], [-0.33, 0.26, FRONT], [houseX(1), LOW, FRONT],
  // Round once, and a little to the side, so that it doesn't run into itself.
  [-0.06, 0.24, 0.16], [0.09, 0.42, 0.14], [-0.03, 0.6, 0.17], [-0.16, 0.42, 0.21], [0.0, 0.22, 0.2], [houseX(2), LOW, FRONT],
  [0.25, 0.3, FRONT], [0.34, 0.74, FRONT], [0.43, 0.3, FRONT], [houseX(3), LOW, FRONT],
  [0.62, 0.25, FRONT], [0.71, 0.6, FRONT], [0.8, 0.28, FRONT], [houseX(THEIRS), LOW, 0.12],
] as const).map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, "centripetal");
WIRE.arcLengthDivisions = 600;
/** Which share of the wire is nearest to each door. */
const STOPS = Array.from({ length: DOORS }, (_, door) => {
  const shares = Array.from({ length: 501 }, (_, i) => i / 500);
  const off = (share: number) => WIRE.getPointAt(share).distanceTo(new THREE.Vector3(houseX(door), LOW, FRONT));
  return shares.reduce((best, share) => (off(share) < off(best) ? share : best));
});
/** A small one goes first. The other two wait below it, and are worth more. */
const LETTERS = [{ size: 0.92, from: 0.12 }, { size: 1.2, from: 0.066 }, { size: 1.2, from: 0.012 }] as const;
const BEAD = { width: 0.19, height: 0.145, thick: 0.05 };
/** How near to a door is in front of it, and how long somebody has to stay there until it opens. */
const AT_DOOR = 0.022;
const OPENS_AFTER = 0.35;
/** Seconds for a door that has to say no. */
const SAYS_NO = { shakes: 0.3, shuts: 1.35 };
/** Seconds after a letter has got to its door. */
const GOES_IN = { opens: 0.05, in: 0.35, gone: 0.65, shuts: 0.85 };
/** Seconds after the first letter is in: the two others go by themselves, and then everybody looks as they always do. */
const FOLLOWS = { from: 0.9, apart: 0.55, seconds: 1.9, over: 4.9 };
const CLAPS = 2.4;

interface House {
  /** Its hinge is on the left. */
  door: THREE.Object3D;
  /** Its hinge is at the top. */
  flap: THREE.Object3D;
  who: THREE.Object3D;
  /** What shines in the room behind it. */
  light: THREE.MeshStandardMaterial;
  /** 0 to 1 each. */
  peeks: number;
  open: number;
  glow: number;
  /** Seconds since somebody stopped here with a letter that isn't theirs. */
  no: number;
}
interface Letter {
  object: THREE.Object3D;
  /** 0 to 1, along the wire. */
  at: number;
  /** Seconds since it got to its door. Null: it hasn't. */
  since: number | null;
}

/** One bead on a wire that goes past five doors. Everybody sees it go by, and only one of them has its name on the door. */
export class BeadMaze extends Machine {
  private readonly letters: Letter[];
  private readonly houses: House[];
  private isOpen = false;
  /** Seconds since the first one is in. Null: it isn't. */
  private delivered: number | null = null;
  private stood = 0;
  private lastAt = 0;
  private clapping = 9;
  private time = 0;
  private readonly sway: number;
  private readonly gazed = new THREE.Vector3();

  static async load(sounds: MachineSounds, isCalm = false): Promise<BeadMaze> {
    const each = Array.from({ length: DOORS }, (_, i) => i);
    const [street, doors, flaps, people, letters] = await Promise.all([streetShape(), Promise.all(each.map(doorShape)), Promise.all(each.map(flapShape)), Promise.all(each.map(personShape)), Promise.all(LETTERS.map((_, i) => letterShape(i)))]);
    return new BeadMaze(sounds, isCalm, { street, doors, flaps, people, letters });
  }
  private constructor(sounds: MachineSounds, isCalm: boolean, made: { street: THREE.Group } & Record<"doors" | "flaps" | "people" | "letters", THREE.Group[]>) {
    super(sounds);
    this.sway = isCalm ? 0 : 1;
    this.group.add(made.street);
    this.houses = made.doors.map((door, i) => {
      const light = new THREE.MeshStandardMaterial({ color: "#8a6a4e", emissive: "#ffa63e", emissiveIntensity: 0, roughness: 0.8 });
      const room = new THREE.Mesh(new THREE.PlaneGeometry(DOOR.width + 0.03, DOOR.height), light);
      room.position.set(houseX(i), DOOR.height / 2 + 0.012, HOUSE.front - HOUSE.deep + 0.012);
      this.group.add(room);
      this.moving(door, houseX(i) - DOOR.width / 2, 0.012, HOUSE.front + 0.006);
      const flap = made.flaps[i]!;
      flap.position.set(DOOR.width / 2, SLOT.y + SLOT.height / 2, 0.004);
      door.add(flap);
      const who = this.moving(made.people[i]!, houseX(i), SLOT.y + 0.008, HOUSE.front - 0.108);
      return { door, flap, who, light, peeks: 0, open: 0, glow: 0, no: 9 };
    });
    this.letters = made.letters.map((object, i) => {
      const { size, from } = LETTERS[i]!;
      object.scale.setScalar(size);
      return { object: this.moving(object, ...WIRE.getPointAt(from).toArray()), at: from, since: null };
    });
    const [first] = this.letters as [Letter, ...Letter[]];
    const { from } = LETTERS[0];
    this.lastAt = from;
    const shareOf = (t: number) => from + (1 - from) * t;
    this.grips.push({
      id: "letter", on: this.group, object: first.object, radius: 0.14, enabled: false, verb: "pull", springsBack: false, isTrack: true, byItself: 3.6,
      path: (t) => WIRE.getPointAt(shareOf(t)),
      // Let go of on a hill, it rolls back to the last door it has passed.
      rest: () => ((STOPS.findLast((stop) => stop <= first.at + 0.004) ?? from) - from) / (1 - from),
      onMove: (t) => (first.at = shareOf(t)),
      onDone: () => this.arrive(first),
    });
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.grips[0]!.enabled = true;
  }
  get next(): Task | null {
    const [grip] = this.grips as [Grip];
    return grip.enabled ? { do: "pull", grip } : null;
  }
  get isDelivered(): boolean {
    return this.delivered !== null;
  }
  /** How many are in. */
  get home(): number {
    return this.letters.filter(({ since }) => since !== null && since >= GOES_IN.gone).length;
  }
  /** Which doors stand open. */
  get openDoors(): number[] {
    return this.houses.flatMap(({ open }, i) => (open > 0.5 ? [i] : []));
  }
  get peeking(): number {
    return this.houses.filter(({ peeks }) => peeks > 0.5).length;
  }
  /** Everybody has theirs, and the street looks as it did. */
  get isOver(): boolean {
    return this.delivered !== null && this.delivered >= FOLLOWS.over;
  }
  /** How brightly the right door shines, 0 to 1. */
  get glow(): number {
    return this.houses[THEIRS]!.glow;
  }
  /** In front of that door, in the group. */
  lightAt(into: THREE.Vector3): THREE.Vector3 {
    return into.set(houseX(THEIRS), 0.4, 0.3);
  }
  /** With whatever they have: a flap each. */
  applaud(): void {
    this.clapping = 0;
  }
  private arrive(letter: Letter): void {
    letter.since = 0;
    if (letter !== this.letters[0]) return;
    this.delivered = 0;
    this.grips[0]!.enabled = false;
  }
  finish(): void {
    this.grips[0]!.enabled = false;
    for (const letter of this.letters) Object.assign(letter, { at: 1, since: GOES_IN.shuts });
    this.delivered = FOLLOWS.over;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.clapping += dt;
    if (this.delivered !== null) this.follow((this.delivered += dt));
    else this.beStopped(dt);
    for (const letter of this.letters) this.run(letter, dt);
    for (const [i, house] of this.houses.entries()) this.live(house, i, dt);
  }
  /** Somebody waits in front of a door. If it isn't theirs, whoever lives there says so. */
  private beStopped(dt: number): void {
    const { at } = this.letters[0]!;
    const moved = Math.abs(at - this.lastAt);
    if (Math.floor(at * 50) !== Math.floor(this.lastAt * 50)) this.sounds.ratchet(at);
    this.lastAt = at;
    const before = this.stood;
    this.stood = moved < 0.002 ? before + dt : 0;
    if (before >= OPENS_AFTER || this.stood < OPENS_AFTER) return;
    const door = STOPS.findIndex((stop, i) => i !== THEIRS && Math.abs(stop - at) < AT_DOOR);
    if (door < 0) return;
    this.houses[door]!.no = 0;
    this.sounds.creak(0.3);
  }
  private follow(since: number): void {
    for (const [i, letter] of this.letters.entries()) {
      if (i === 0 || letter.since !== null) continue;
      const { from } = LETTERS[i]!;
      const share = clamp((since - FOLLOWS.from - (i - 1) * FOLLOWS.apart) / FOLLOWS.seconds, 0, 1);
      letter.at = from + (1 - from) * share * share * (3 - 2 * share);
      if (share === 1) this.arrive(letter);
    }
  }
  private run(letter: Letter, dt: number): void {
    const { object, at } = letter;
    if (letter.since === null) return void WIRE.getPointAt(at, object.position);
    const before = letter.since;
    letter.since += dt;
    const now = (moment: number) => before < moment && letter.since! >= moment;
    if (now(GOES_IN.opens)) this.sounds.creak(0.25);
    if (now(GOES_IN.in)) this.sounds.pop(1.2);
    if (now(GOES_IN.shuts)) this.sounds.impact(0.35, 2.2);
    if (now(GOES_IN.gone)) this.sounds.bell(0.4);
    const part = clamp((letter.since - GOES_IN.in) / (GOES_IN.gone - GOES_IN.in), 0, 1);
    WIRE.getPointAt(1, object.position).lerp(INSIDE, part);
    object.visible = part < 1;
  }
  private live(house: House, i: number, dt: number): void {
    const { door, flap, who, light } = house;
    const first = this.letters[0]!;
    house.no += dt;
    const saysNo = house.no < SAYS_NO.shuts;
    const takes = i === THEIRS && this.letters.some(({ since }) => since !== null && since > GOES_IN.opens && since < GOES_IN.shuts);
    const isOnTheWay = this.letters.some(({ since, at }, letter) => since === null && at > LETTERS[letter]!.from + 0.004);
    // Somebody is always curious, and all of them are once something moves.
    const peeks = isOnTheWay || saysNo || takes || (this.isOpen && !this.isDelivered && (Math.floor(this.time / 1.7) * 2) % DOORS === i && this.time % 1.7 < 1.1);
    house.peeks = approach(house.peeks, peeks ? 1 : 0, peeks ? 13 : 20, dt);
    const claps = this.clapping < CLAPS ? Math.abs(Math.sin((this.clapping / 0.24 + i * 0.3) * Math.PI)) * (0.35 + 0.65 * this.sway) : 0;
    flap.rotation.x = -Math.max(house.peeks, claps) * 1.75;
    const opens = saysNo || takes;
    house.open = approach(house.open, opens ? 1 : 0, opens ? 11 : 17, dt);
    door.rotation.y = -house.open * 1.75;
    house.glow = approach(house.glow, takes ? 1 : 0, takes ? 9 : 2.6, dt);
    light.emissiveIntensity = 0.15 + house.glow * 1.25;

    const seen = isOnTheWay ? this.letters.find(({ since }) => since === null)!.object.position : saysNo ? first.object.position : this.gazed.set(0, 0.9, 2.8);
    const turn = clamp(Math.atan2(seen.x - who.position.x, seen.z - who.position.z), -0.8, 0.8);
    // Not mine. Twice, for whoever didn't see it.
    const shakes = saysNo && house.no > SAYS_NO.shakes ? Math.sin((house.no - SAYS_NO.shakes) * 12) * 0.5 : 0;
    who.rotation.y = approach(who.rotation.y, turn + shakes, 16, dt);
    who.position.y = SLOT.y + 0.008 + (takes ? Math.abs(Math.sin(this.time * 9)) * 0.02 * this.sway : 0);
  }
  override dispose(): void {
    super.dispose();
    for (const { light } of this.houses) light.dispose();
  }
}
const INSIDE = new THREE.Vector3(houseX(THEIRS), 0.16, HOUSE.front - 0.07);

/** Three marks in a row, with their middle at a place. */
function addName(bench: Workbench, marks: readonly Mark[], size: number, y: number, z: number, x = 0): void {
  for (const [i, [shape, color]] of marks.entries()) {
    const r = size / 2;
    const corners = { round: 28, square: 4, star: 10, triangle: 3 }[shape];
    const outline = new THREE.Shape();
    for (let corner = 0; corner < corners; corner++) {
      const angle = Math.PI / 2 + ((corner + (shape === "square" ? 0.5 : 0)) / corners) * Math.PI * 2;
      const out = shape === "star" && corner % 2 ? r * 0.48 : r * (shape === "square" || shape === "star" ? 1.15 : 1);
      outline[corner ? "lineTo" : "moveTo"](Math.cos(angle) * out, Math.sin(angle) * out);
    }
    bench.add("matt", put(cutOut(outline.closePath() as THREE.Shape, 0.008, 0.001), x + (i - 1) * size * 1.18, y, z), color);
  }
}

function doorShape(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`letter door ${i}`);
  const front = roundedShape(DOOR.width, DOOR.height, 0.03);
  const [w, h, y] = [SLOT.width / 2, SLOT.height / 2, SLOT.y - DOOR.height / 2];
  front.holes.push(new THREE.Path([[-w, y - h], [-w, y + h], [w, y + h], [w, y - h]].map(([x, y]) => new THREE.Vector2(x, y))));
  bench.add("paint", put(cutOut(front, DOOR.thick, 0.004), DOOR.width / 2, DOOR.height / 2, -DOOR.thick), FRONT_DOORS[i], 0.6);
  // A brass edge round the slot, and a knob.
  for (const side of [-1, 1]) {
    bench.add("gold", put(board(SLOT.width + 0.022, 0.014, 0.012, 0.004), DOOR.width / 2, SLOT.y + side * (h + 0.005), 0.003), "#e0ad45");
    bench.add("gold", put(board(0.013, SLOT.height + 0.02, 0.012, 0.004), DOOR.width / 2 + side * (w + 0.005), SLOT.y, 0.003), "#e0ad45");
  }
  return bench.add("gold", put(plain(new THREE.SphereGeometry(0.018, 14, 10)), DOOR.width - 0.034, 0.17, 0.014), "#e0ad45").glue();
}
const flapShape = () => new Workbench("flap").add("gold", put(board(SLOT.width - 0.006, SLOT.height - 0.004, 0.009, 0.003), 0, -SLOT.height / 2 + 0.002, 0), "#edc25c").add("gold", put(board(SLOT.width * 0.55, 0.012, 0.008, 0.003), 0, -SLOT.height + 0.018, 0.006), "#b98427").glue();
function personShape(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`behind door ${i}`);
  bench.add("paint", plain(new THREE.SphereGeometry(0.082, 26, 18).scale(1.05, 1, 0.9)), FACES[i], 0);
  bench.add("paint", put(lathed(0.05, 0.078, 0.19, 22, 0.012), 0, -0.17, 0), WALLS[(i + 2) % DOORS], 0.2);
  // Big enough to be seen through a slot from the wagon.
  for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.034, 18, 14).scale(1, 1.08, 0.7)), side * 0.038, 0.004, 0.055), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.018, 14, 10).scale(1, 1.15, 0.6)), side * 0.036, 0.002, 0.0735), "#2a1a1c");
  return bench.glue();
}

/** Five houses that somebody has cut out of card, and a wire in front of them. */
function streetShape(): Promise<THREE.Group> {
  const bench = new Workbench("letter street");
  const { width, height, front, deep } = HOUSE;
  for (let i = 0; i < DOORS; i++) {
    const x = houseX(i);
    const rise = i === 2 ? 0.2 : 0.15;
    const wall = new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(width / 2, height);
    if (i % 2) wall.absarc(0, height, width / 2, 0, Math.PI, false);
    else wall.lineTo(0, height + rise);
    wall.lineTo(-width / 2, height).lineTo(-width / 2, 0);
    const [w, h] = [DOOR.width / 2 + 0.004, DOOR.height + 0.018];
    wall.holes.push(new THREE.Path([[-w, 0.008], [-w, h], [w, h], [w, 0.008]].map(([x, y]) => new THREE.Vector2(x, y))));
    bench.add("paint", put(cutOut(wall, 0.03, 0.004), x, 0, front - 0.034), WALLS[i], 0.4);
    // The room behind the door.
    for (const side of [-1, 1]) bench.add("matt", put(board(0.014, DOOR.height + 0.05, deep - 0.03, 0.002), x + side * (width / 2 - 0.045), DOOR.height / 2 + 0.02, front - deep / 2 - 0.02), "#8a6248");
    bench.add("matt", put(board(width - 0.05, 0.014, deep - 0.03, 0.002), x, DOOR.height + 0.05, front - deep / 2 - 0.02), "#6b4a38").add("matt", put(board(width - 0.05, height, 0.014, 0.002), x, height / 2, front - deep), "#6b4a38").add("matt", put(board(width - 0.05, 0.01, deep, 0.002), x, 0.006, front - deep / 2), "#a87a56");
    bench.add("paint", put(board(0.29, 0.105, 0.014, 0.02), x, PLATE_Y, front + 0.003), PAINT.cream, 0.3);
    addName(bench, NAMES[i]!, 0.074, PLATE_Y, front + 0.009, x);
    bench.add("paint", put(board(DOOR.width + 0.05, 0.02, 0.075, 0.006), x, 0.01, front + 0.042), PAINT.cream, 0.6);
    if (i % 2 === 0) for (const side of [-1, 1]) bench.add("paint", put(board(Math.hypot(width / 2, rise) + 0.04, 0.034, 0.09, 0.01), x + side * (width / 4 + 0.004), height + rise / 2 + 0.014, front - 0.012, { lean: -side * Math.atan2(rise, width / 2) }), FRONT_DOORS[(i + 2) % DOORS], 0.6);
  }
  bench.add("paint", plain(new THREE.TubeGeometry(WIRE, 260, 0.011, 10)), PAINT.blue, 0);
  // It has a foot at each end.
  for (const end of [0, 1]) {
    const { x, z } = WIRE.getPointAt(end);
    bench.add("paint", put(lathed(0.055, 0.065, 0.05, 26, 0.012), x, 0.025, z), PAINT.red, 0.4);
  }
  bench.add("paint", put(lathed(0.012, 0.012, LOW, 12, 0.002), houseX(THEIRS), LOW / 2, 0.12), PAINT.blue, 0);
  return bench.glue();
}

/** A fat envelope with a name on it. The wire goes through its middle. */
function letterShape(i: number): Promise<THREE.Group> {
  const { width, height, thick } = BEAD;
  const bench = new Workbench(`letter ${i}`).add("paint", board(width, height, thick, 0.02), "#fff4d8", 0.2);
  for (const side of [-1, 1]) bench.add("paint", put(board(width * 0.55, 0.009, 0.006, 0.003), side * width * 0.235, height * 0.33, thick / 2, { lean: side * 0.32 }), PAINT.orange, 0);
  addName(bench, NAMES[THEIRS]!, 0.052, -0.026, thick / 2 - 0.002);
  return bench.glue();
}

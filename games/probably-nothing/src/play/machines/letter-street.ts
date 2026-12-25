import * as THREE from "three";
import { approach, clamp, smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, roundedShape, turned as lathed, Workbench } from "../../world/workshop.ts";
import type { Grip, Socket, Task } from "../hands.ts";
import { Machine, type MachineSounds, turned } from "./machine.ts";

const DOORS = 5;
const HOUSE = { first: -0.6, apart: 0.375, width: 0.355, height: 0.66, front: -0.06, deep: 0.17 };
const DOOR = { width: 0.225, height: 0.45, thick: 0.024 };
/** Wide enough for two eyes. */
const SLOT = { y: 0.265, width: 0.172, height: 0.088 };
const WINDOW_Y = 0.56;
const POSTBOX = { x: -0.955, z: 0, radius: 0.108, slot: 0.375 };
const STRING = { y: 0.462, z: 0.085, from: -0.93, to: 1.09 };
/** Where the letter stops on the string, once everybody has seen it. */
const END = 0.99;
const LETTER = { width: 0.312, height: 0.208 };
/** Below the string, to the middle of the letter: in front of all those eyes. */
const HANGS = 0.186;
/** They lean on a ledge, clear of the edge of the tray. */
const LOOSE = { x: -0.1, apart: 0.355, y: 0.144, z: 0.2, tilt: -0.24, ledge: 0.045 };
const WALLS = ["#e79aa2", "#efc35a", "#8fb6d6", "#9cc08a", "#eaa36c"] as const;
const FRONT_DOORS = [PAINT.navy, PAINT.teal, PAINT.red, PAINT.blue, PAINT.green] as const;
const FACES = ["#d9a873", "#c08552", "#e9c79a", "#a8683f", "#d9a873"] as const;

/** Seconds after a letter has gone into the box. */
const WHEN = { out: 0.4, goes: 0.6, stops: 2.45, refuses: 2.65, next: 0.11, knows: 3.25, back: 3.4, opens: 3.85, in: 4.05, shuts: 4.45, home: 4.65 };
/** Everybody gets better at it. */
const FASTER = [1, 1.3, 1.6];
/** Seconds after the last one is home: everybody looks out, and nobody says anything. */
const ALIKE = { look: 0.45, shut: 1.95, over: 2.35 };

/** Which door each letter is for. Nothing on the outside says so. No two of them go to the same one. */
export function doorsFor(seals: readonly string[]): number[] {
  const doors: number[] = [];
  for (const seal of seals) {
    let door = parseInt(seal.slice(0, 2), 16) % DOORS;
    while (doors.includes(door)) door = (door + 1) % DOORS;
    doors.push(door);
  }
  return doors;
}
const houseX = (door: number) => HOUSE.first + door * HOUSE.apart;

interface Letter {
  object: THREE.Group;
  grip: Grip;
  rest: THREE.Vector3;
  door: number;
  isPosted: boolean;
}
interface House {
  /** Its hinge is on the left. */
  door: THREE.Object3D;
  /** Its hinge is at the top. */
  flap: THREE.Object3D;
  who: THREE.Object3D;
  /** What shines in the window over the door, and behind it. */
  light: THREE.MeshStandardMaterial;
  /** 0 to 1 each: the flap, the door and the light. */
  peeks: number;
  open: number;
  glow: number;
}

/** A postbox, a string and five doors. Everybody sees a letter go by, and only one of them knows that it is theirs. */
export class LetterStreet extends Machine {
  private readonly letters: Letter[];
  private readonly houses: House[];
  private readonly postbox: THREE.Object3D;
  /** The little wheel that a letter hangs from. */
  private readonly runner: THREE.Object3D;
  private readonly labels: Label[];
  /** Those that are in the box, in the order they were posted. */
  private readonly waiting: Letter[] = [];
  private onString: Letter | null = null;
  private sent = 0;
  private since = 0;
  /** Seconds since the last one is home. Null: not yet. */
  private alike: number | null = null;
  private isOpen = false;
  private time = 0;
  private swallowed = 9;
  private swing = { angle: 0, speed: 0, x: 0 };
  private readonly gazed = new THREE.Vector3();

  /** `seals` are what is on the outside of real letters. */
  static async load(sounds: MachineSounds, seals: readonly string[]): Promise<LetterStreet> {
    await document.fonts.load(`400 40px ${FONTS.hand}`);
    const door = (i: number) => {
      const bench = new Workbench(`letter door ${i}`);
      const face = roundedShape(DOOR.width, DOOR.height, 0.012);
      const [w, h, y] = [SLOT.width / 2, SLOT.height / 2, SLOT.y - DOOR.height / 2];
      face.holes.push(new THREE.Path([[-w, y - h], [-w, y + h], [w, y + h], [w, y - h]].map(([x, y]) => new THREE.Vector2(x, y))));
      bench.add("paint", put(cutOut(face, DOOR.thick, 0.004), DOOR.width / 2, DOOR.height / 2, -DOOR.thick), FRONT_DOORS[i], 0.6);
      // A brass edge round the slot, and a knob.
      for (const side of [-1, 1]) {
        bench.add("gold", put(board(SLOT.width + 0.022, 0.012, 0.01, 0.003), DOOR.width / 2, SLOT.y + side * (h + 0.005), 0.003), "#e0ad45");
        bench.add("gold", put(board(0.011, SLOT.height + 0.02, 0.01, 0.003), DOOR.width / 2 + side * (w + 0.005), SLOT.y, 0.003), "#e0ad45");
      }
      bench.add("gold", put(plain(new THREE.SphereGeometry(0.014, 14, 10)), DOOR.width - 0.028, 0.15, 0.012), "#e0ad45");
      return bench.glue();
    };
    const flap = () => new Workbench("flap").add("gold", put(board(SLOT.width - 0.006, SLOT.height - 0.004, 0.009, 0.003), 0, -SLOT.height / 2 + 0.002, 0), "#edc25c").add("gold", put(board(SLOT.width * 0.55, 0.01, 0.008, 0.003), 0, -SLOT.height + 0.018, 0.006), "#b98427").glue();
    const who = (i: number) => {
      const bench = new Workbench(`behind door ${i}`);
      bench.add("paint", plain(new THREE.SphereGeometry(0.074, 26, 18).scale(1.08, 1, 0.95)), FACES[i], 0);
      bench.add("paint", put(lathed(0.045, 0.074, 0.17, 22, 0.012), 0, -0.145, 0), WALLS[(i + 2) % DOORS], 0.2);
      for (const side of [-1, 1]) bench.add("gloss", put(plain(new THREE.SphereGeometry(0.0315, 18, 14).scale(1, 1.08, 0.7)), side * 0.036, 0.008, 0.056), "#fffaf0").add("gloss", put(plain(new THREE.SphereGeometry(0.016, 14, 10).scale(1, 1.15, 0.6)), side * 0.034, 0.006, 0.0725), "#17120f");
      bench.add("matt", put(plain(new THREE.TorusGeometry(0.013, 0.004, 6, 14, Math.PI)), 0, -0.032, 0.066, { lean: Math.PI }), "#5b2c1e");
      return bench.glue();
    };
    const runner = new Workbench("runner").add("paint", put(lathed(0.026, 0.026, 0.02, 20, 0.004), 0, 0.02, 0, { tilt: Math.PI / 2 }), PAINT.red).add("wood", put(board(0.022, 0.085, 0.014, 0.004), 0, -0.035, 0.014)).add("wood", put(board(0.022, 0.085, 0.014, 0.004), 0, -0.035, -0.014));
    const each = Array.from({ length: DOORS }, (_, i) => i);
    const [street, postbox, wheel, doors, flaps, people, envelopes] = await Promise.all([streetShape(), postboxShape(), runner.glue(), Promise.all(each.map(door)), Promise.all(each.map(flap)), Promise.all(each.map(who)), Promise.all(seals.map(envelopeShape))]);
    return new LetterStreet(sounds, seals, { street, postbox, wheel, doors, flaps, people, envelopes });
  }
  private constructor(sounds: MachineSounds, seals: readonly string[], made: Record<"street" | "postbox" | "wheel", THREE.Group> & Record<"doors" | "flaps" | "people" | "envelopes", THREE.Group[]>) {
    super(sounds);
    this.group.add(made.street);
    this.postbox = this.moving(made.postbox, POSTBOX.x, 0, POSTBOX.z);
    this.runner = this.moving(made.wheel, STRING.from, STRING.y, STRING.z);
    this.houses = made.doors.map((door, i) => {
      const light = new THREE.MeshStandardMaterial({ color: "#5a4636", emissive: "#ffa63e", emissiveIntensity: 0, roughness: 0.8 });
      const window = new THREE.Mesh(new THREE.CircleGeometry(0.045, 26), light);
      window.position.set(houseX(i), WINDOW_Y, HOUSE.front + 0.002);
      const room = new THREE.Mesh(new THREE.PlaneGeometry(DOOR.width + 0.03, DOOR.height), light);
      room.position.set(houseX(i), DOOR.height / 2 + 0.012, HOUSE.front - HOUSE.deep + 0.012);
      this.group.add(window, room);
      this.moving(door, houseX(i) - DOOR.width / 2, 0.012, HOUSE.front + 0.006);
      const flap = made.flaps[i]!;
      flap.position.set(DOOR.width / 2, SLOT.y + SLOT.height / 2, 0.004);
      door.add(flap);
      const who = this.moving(made.people[i]!, houseX(i), SLOT.y + 0.008, HOUSE.front - 0.108);
      return { door, flap, who, light, peeks: 0, open: 0, glow: 0 };
    });
    const doors = doorsFor(seals);
    this.sockets.push({ id: "postbox", on: this.group, at: new THREE.Vector3(POSTBOX.x + 0.012, POSTBOX.slot, POSTBOX.z + POSTBOX.radius + 0.075), turn: turned(-0.12), accepts: () => true });
    this.labels = [];
    this.letters = made.envelopes.map((object, i) => {
      const label = new Label([{ text: "TO:", size: 40, font: FONTS.hand, weight: 400 }, { text: seals[i]!, size: 66, font: FONTS.hand, weight: 400 }], 0.212, 0.128, { background: "#e6d6b0", ink: "#160d08", align: "left" }, 0.03);
      label.mesh.position.set(0.034, -0.014, 0.0075);
      object.add(label.mesh);
      this.labels.push(label);
      const rest = new THREE.Vector3(LOOSE.x + i * LOOSE.apart, LOOSE.y, LOOSE.z);
      this.moving(object, ...rest.toArray()).quaternion.copy(turned(LOOSE.tilt, 0, [0.05, -0.04, 0.03][i]));
      const letter: Letter = { object, rest, door: doors[i]!, isPosted: false, grip: { id: `letter-${i}`, on: this.group, object, radius: 0.15, enabled: false, verb: "carry", mass: 0.1, sockets: this.sockets, onDrop: (socket) => void (socket && this.post(letter)) } };
      this.grips.push(letter.grip);
      return letter;
    });
    const sign = new Label([{ text: "LETTERS", size: 58, font: FONTS.hand, weight: 400 }], 0.27, 0.064, { background: "#fff4d8", ink: "#3a2a1c" }, 0.16);
    sign.mesh.position.set(0, 0.615, 0.02);
    this.postbox.add(sign.mesh);
    this.labels.push(sign);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    for (const { grip } of this.letters) grip.enabled = true;
  }
  /** How many have been posted. */
  get posted(): number {
    return this.letters.filter(({ isPosted }) => isPosted).length;
  }
  get next(): Task | null {
    const letter = this.letters.find(({ grip }) => grip.enabled);
    return letter ? { do: "carry", grip: letter.grip, to: this.sockets[0] as Socket } : null;
  }
  /** Which door has its lamp on. Null: none of them. */
  get lit(): number | null {
    const door = this.houses.findIndex(({ glow }) => glow > 0.5);
    return door < 0 ? null : door;
  }
  get peeking(): number {
    return this.houses.filter(({ peeks }) => peeks > 0.5).length;
  }
  /** Everybody has theirs, and the street looks as it did. */
  get isOver(): boolean {
    return this.alike !== null && this.alike >= ALIKE.over;
  }
  /** How brightly the door shines that knows, 0 to 1. */
  get glow(): number {
    return Math.max(...this.houses.map(({ glow }) => glow));
  }
  /** In front of that door, in the group. */
  lightAt(into: THREE.Vector3): THREE.Vector3 {
    return into.set(houseX(this.houses.findIndex(({ glow }) => glow === this.glow)), 0.4, 0.26);
  }

  private post(letter: Letter): void {
    letter.isPosted = true;
    letter.grip.enabled = false;
    this.waiting.push(letter);
    this.swallowed = 0;
    this.sounds.tock(this.posted - 1);
    this.send(letter.object, new THREE.Vector3(POSTBOX.x, POSTBOX.slot, POSTBOX.z), {
      seconds: 0.2, hop: 0, turn: turned(-0.5),
      then: () => {
        letter.object.visible = false;
        this.sounds.impact(0.2, 2, "box");
      },
    });
  }
  finish(): void {
    for (const letter of this.letters) {
      letter.isPosted = true;
      letter.grip.enabled = letter.object.visible = false;
      this.stop(letter.object);
    }
    this.waiting.length = 0;
    this.onString = null;
    this.runner.position.x = STRING.from;
    this.alike = ALIKE.over;
  }

  override update(dt: number): void {
    super.update(dt);
    this.time += dt;
    this.swallowed += dt;
    if (!this.onString && this.waiting.length > 0 && this.swallowed > WHEN.out) this.takeNext();
    const before = this.since;
    this.since += dt * (FASTER[this.sent - 1] ?? 1);
    if (this.onString) this.run(this.onString, (moment) => before < moment && this.since >= moment);
    this.beAlike(dt);
    for (const [i, house] of this.houses.entries()) this.live(house, i, dt);
    this.settle(dt);
  }
  private takeNext(): void {
    this.onString = this.waiting.shift()!;
    this.sent++;
    this.since = WHEN.out;
    const { object } = this.onString;
    this.stop(object);
    this.runner.position.x = STRING.from;
    this.runner.add(object);
    object.visible = true;
    object.position.set(0, -HANGS, 0);
    object.quaternion.identity();
    this.sounds.pop(1.1);
    this.sounds.rattle(5, 0.25, "box");
  }
  private run(letter: Letter, at: (moment: number) => boolean): void {
    const { since, runner } = this;
    const mine = houseX(letter.door);
    const out = clamp((since - WHEN.goes) / (WHEN.stops - WHEN.goes), 0, 1);
    const back = smoothstep(WHEN.back, WHEN.opens, since);
    if (letter.object.parent === runner) runner.position.x = STRING.from + (END - STRING.from) * smoothstep(0, 1, out) + (mine - END) * back;
    for (let i = 0; i < DOORS; i++) {
      // Between the ease in and the ease out it passes each at about this share of the way.
      if (at(WHEN.goes + (0.22 + i * 0.15) * (WHEN.stops - WHEN.goes))) this.sounds.ratchet(i / DOORS);
      if (i !== letter.door && at(this.refuses(i, letter.door))) this.sounds.impact(0.12, 1.8);
    }
    if (at(WHEN.stops)) this.sounds.tock(0);
    if (at(WHEN.knows)) this.sounds.pop(1.5);
    if (at(WHEN.opens)) this.sounds.creak(0.3);
    if (at(WHEN.in)) this.send(letter.object, new THREE.Vector3(mine, 0.2, HOUSE.front - 0.045), { seconds: 0.3, hop: 0.05, then: () => (letter.object.visible = false) });
    if (at(WHEN.shuts)) this.sounds.impact(0.35, 2.2);
    if (!at(WHEN.home)) return;
    this.sounds.bell(0.45);
    this.onString = null;
    if (this.sent === this.letters.length) this.alike = 0;
  }
  /** When a door has seen enough of a letter that isn't theirs: one after the other. */
  private refuses(door: number, own: number): number {
    return WHEN.refuses + (door > own ? door - 1 : door) * WHEN.next;
  }
  private beAlike(dt: number): void {
    if (this.alike === null) return;
    const before = this.alike;
    this.alike += dt;
    if (before < ALIKE.look && this.alike >= ALIKE.look) this.sounds.rattle(5, 0.12, "wood");
    if (before < ALIKE.shut && this.alike >= ALIKE.shut) this.sounds.impact(0.5, 2.2);
  }
  /** What they all look at: the letter in somebody's hand, or the one on the string. */
  private get seen(): THREE.Object3D | null {
    const { onString } = this;
    if (onString) return this.since < WHEN.in ? onString.object : null;
    return this.letters.find(({ object, rest, isPosted }) => !isPosted && this.isOpen && (object.parent !== this.group || object.position.distanceTo(rest) > 0.12))?.object ?? null;
  }
  private live(house: House, i: number, dt: number): void {
    const { onString, since, alike } = this;
    const { door, flap, who, light } = house;
    const isTheirs = onString?.door === i;
    const peeks = alike !== null
      ? alike > ALIKE.look && alike < ALIKE.shut
      : onString
        ? isTheirs ? since < WHEN.shuts : since < this.refuses(i, onString.door)
        // Somebody is always curious.
        : this.seen !== null || (this.isOpen && this.posted < this.letters.length && (Math.floor(this.time / 1.7) * 2) % DOORS === i && this.time % 1.7 < 1.1);
    house.peeks = approach(house.peeks, peeks ? 1 : 0, peeks ? 13 : 20, dt);
    flap.rotation.x = -house.peeks * 1.75;
    const opens = isTheirs && since > WHEN.opens && since < WHEN.shuts;
    house.open = approach(house.open, opens ? 1 : 0, opens ? 11 : 17, dt);
    door.rotation.y = -house.open * 1.75;
    const isLit = isTheirs && since > WHEN.knows;
    house.glow = approach(house.glow, isLit ? 1 : 0, isLit ? 9 : 2.6, dt);
    light.emissiveIntensity = house.glow * 1.25;

    const { seen } = this;
    const to = seen ? this.group.worldToLocal(seen.getWorldPosition(this.gazed)) : this.gazed.set(0, 0.9, 2.8);
    const turn = Math.atan2(to.x - who.position.x, to.z - who.position.z);
    who.rotation.y = approach(who.rotation.y, clamp(turn, -0.8, 0.8), 14, dt);
    // Theirs: it jumps for joy.
    who.position.y = SLOT.y + 0.008 + (isLit && since < WHEN.in ? Math.abs(Math.sin((since - WHEN.knows) * 9)) * 0.02 : 0);
  }
  /** The letter swings from its wheel, and the postbox has a mouthful. */
  private settle(dt: number): void {
    const { swing, runner, postbox } = this;
    const speed = dt > 0 ? (runner.position.x - swing.x) / dt : 0;
    swing.x = runner.position.x;
    if (Math.abs(speed) < 12) swing.speed += (-swing.angle * 90 - swing.speed * 7 - speed * 2.4) * Math.min(dt, 1 / 30);
    swing.angle = clamp(swing.angle + swing.speed * dt, -0.4, 0.4);
    runner.rotation.z = swing.angle;
    if (!this.onString) runner.position.x = approach(runner.position.x, STRING.from, 5, dt);
    const gulp = Math.exp(-this.swallowed * 7) * Math.cos(this.swallowed * 22) * 0.09;
    postbox.scale.set(1 + gulp * 0.6, 1 - gulp, 1 + gulp * 0.6);
  }
  override dispose(): void {
    super.dispose();
    for (const label of this.labels) label.dispose();
    for (const { light } of this.houses) light.dispose();
  }
}

/** Five houses that somebody has cut out of card, a string in front of them, and a post to hold it. */
function streetShape(): Promise<THREE.Group> {
  const bench = new Workbench("letter street");
  const { width, height, front, deep } = HOUSE;
  for (let i = 0; i < DOORS; i++) {
    const x = houseX(i);
    const wall = new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(width / 2, height);
    if (i === 1) wall.lineTo(width / 2 - 0.07, height).lineTo(width / 2 - 0.07, height + 0.06).lineTo(0.05, height + 0.06).lineTo(0.05, height + 0.12).lineTo(-0.05, height + 0.12).lineTo(-0.05, height + 0.06).lineTo(-width / 2 + 0.07, height + 0.06).lineTo(-width / 2 + 0.07, height);
    else if (i === 3) wall.absarc(0, height, width / 2, 0, Math.PI, false);
    else wall.lineTo(0, height + (i === 2 ? 0.2 : 0.15));
    wall.lineTo(-width / 2, height).lineTo(-width / 2, 0);
    const [w, h] = [DOOR.width / 2 + 0.004, DOOR.height + 0.018];
    wall.holes.push(new THREE.Path([[-w, 0.008], [-w, h], [w, h], [w, 0.008]].map(([x, y]) => new THREE.Vector2(x, y))));
    bench.add("paint", put(cutOut(wall, 0.03, 0.004), x, 0, front - 0.034), WALLS[i], 0.4);
    // The room behind the door.
    for (const side of [-1, 1]) bench.add("matt", put(board(0.014, DOOR.height + 0.05, deep - 0.03, 0.002), x + side * (width / 2 - 0.045), DOOR.height / 2 + 0.02, front - deep / 2 - 0.02), "#5a3f2d");
    bench.add("matt", put(board(width - 0.05, 0.014, deep - 0.03, 0.002), x, DOOR.height + 0.05, front - deep / 2 - 0.02), "#3c2a1e").add("matt", put(board(width - 0.05, height, 0.014, 0.002), x, height / 2, front - deep), "#3c2a1e").add("matt", put(board(width - 0.05, 0.01, deep, 0.002), x, 0.006, front - deep / 2), "#6b4a32");
    // A window over the door, with a cross in it.
    bench.add("paint", put(plain(new THREE.TorusGeometry(0.05, 0.0085, 8, 30)), x, WINDOW_Y, front + 0.004), PAINT.cream).add("paint", put(board(0.095, 0.007, 0.007, 0.002), x, WINDOW_Y, front + 0.007), PAINT.cream).add("paint", put(board(0.007, 0.095, 0.007, 0.002), x, WINDOW_Y, front + 0.007), PAINT.cream);
    bench.add("paint", put(board(DOOR.width + 0.05, 0.02, 0.075, 0.006), x, 0.01, front + 0.042), PAINT.cream, 0.6);
    // A roof on those that have a point.
    if (i % 2 === 0) for (const side of [-1, 1]) {
      const rise = i === 2 ? 0.2 : 0.15;
      bench.add("paint", put(board(Math.hypot(width / 2, rise) + 0.04, 0.026, 0.09, 0.006), x + side * (width / 4 + 0.004), height + rise / 2 + 0.012, front - 0.012, { lean: -side * Math.atan2(rise, width / 2) }), FRONT_DOORS[(i + 2) % DOORS], 0.6);
    }
    if (i !== 3) bench.add("paint", put(board(0.045, 0.11, 0.04, 0.006), x + 0.1, height + (i === 1 ? 0.1 : 0.13), front - 0.05), PAINT.red, 0.5);
  }
  bench.add("paint", put(board(LOOSE.apart * 3, LOOSE.ledge, 0.11, 0.008), LOOSE.x + LOOSE.apart, LOOSE.ledge / 2, LOOSE.z + 0.045), PAINT.navy, 0.5);
  const { y, z, from, to } = STRING;
  bench.add("knit", cord([[from - 0.02, y, 0], [from + 0.03, y, z * 0.9], [0, y - 0.006, z], [to, y, z]], 0.006, 60), "#fff1cc");
  bench.add("wood", put(lathed(0.015, 0.018, y + 0.035, 14, 0.004), to, (y + 0.035) / 2, z)).add("paint", put(plain(new THREE.SphereGeometry(0.026, 18, 12)), to, y + 0.05, z), PAINT.yellow);
  bench.add("paint", put(lathed(0.05, 0.056, 0.022, 20), to, 0.011, z), PAINT.navy, 0.5);
  return bench.glue();
}

/** A round red one, with a black foot and a hat. */
function postboxShape(): Promise<THREE.Group> {
  const { radius, slot } = POSTBOX;
  const bench = new Workbench("postbox");
  bench.add("paint", put(lathed(radius + 0.008, radius + 0.012, 0.055, 34, 0.006), 0, 0.028, 0), "#2b2a33", 0.5);
  bench.add("paint", put(lathed(radius - 0.004, radius, 0.43, 34, 0.004), 0, 0.265, 0), PAINT.red, 0.4);
  bench.add("paint", put(lathed(radius + 0.014, radius + 0.018, 0.034, 34, 0.01), 0, 0.492, 0), PAINT.red, 0.5);
  bench.add("paint", put(plain(new THREE.SphereGeometry(radius + 0.006, 34, 14, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.5, 1)), 0, 0.507, 0), PAINT.red, 0.3);
  // The slot, under a lip.
  bench.add("matt", put(board(0.168, 0.034, 0.03, 0.006), 0, slot, radius * 0.8), "#17120f");
  bench.add("paint", put(board(0.19, 0.016, 0.06, 0.006), 0, slot + 0.027, radius * 0.82), PAINT.red, 0.6).add("paint", put(board(0.19, 0.012, 0.045, 0.005), 0, slot - 0.024, radius * 0.82), PAINT.red, 0.6);
  bench.add("paint", put(cutOut(roundedShape(0.1, 0.085, 0.012), 0.008, 0.002), 0, 0.225, radius - 0.003), PAINT.cream, 0.2);
  for (const side of [-1, 1]) bench.add("matt", cord([[side * 0.036, 0.25, radius + 0.008], [0, 0.222, radius + 0.008]], 0.0035, 4), "#8a4a1c");
  bench.add("paint", put(board(0.3, 0.075, 0.018, 0.008), 0, 0.615, 0.008), PAINT.cream, 0.4).add("wood", put(lathed(0.01, 0.01, 0.07, 10, 0.002), 0, 0.565, 0));
  return bench.glue();
}

/** The front of an envelope. Where somebody's name would be there is only a number, and a picture of a lock. */
function envelopeShape(seal: string): Promise<THREE.Group> {
  const { width, height } = LETTER;
  const bench = new Workbench(`letter ${seal}`);
  bench.add("paper", board(width, height, 0.012, 0.004), "#e6d6b0");
  // A striped edge, as on letters that go a long way.
  const stripe = LETTER.width / 10;
  for (let i = 0; i < 10; i++) for (const side of [-1, 1]) bench.add("matt", put(board(stripe * 0.62, 0.013, 0.0135, 0.001), (i - 4.5) * stripe, side * (height / 2 - 0.0075), 0), i % 2 ? PAINT.red : PAINT.blue);
  const [x, y] = [-width / 2 + 0.046, 0.012];
  bench.add("matt", put(plain(new THREE.TorusGeometry(0.0145, 0.0046, 8, 18, Math.PI)), x, y + 0.012, 0.008), "#7d1d16").add("paint", put(board(0.05, 0.04, 0.01, 0.006), x, y - 0.008, 0.009), PAINT.red, 0).add("matt", put(lathed(0.0062, 0.0062, 0.004, 14, 0.001), x, y - 0.004, 0.0145, { tilt: Math.PI / 2 }), "#3a0f0c").add("matt", put(board(0.0052, 0.016, 0.004, 0.001), x, y - 0.013, 0.0145), "#3a0f0c");
  return bench.glue();
}

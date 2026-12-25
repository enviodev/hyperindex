import * as THREE from "three";
import type { ChapterId } from "../../shared/chapters.ts";
import type { RecordedRun } from "../../shared/recording.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { markMoving, movingMaterial } from "../engine/raytrace-surface.ts";
import { FONTS } from "../engine/text.ts";
import { posed, type Troupe } from "../life/bodies.ts";
import { NextBox, type NextBoxParts } from "../play/machines.ts";
import { JOB_LINES } from "../story/job-lines.ts";
import { PAGES } from "../story/pages.ts";
import { MORNING } from "../story/script.ts";
import { place } from "../world/assets.ts";
import { den, type Den } from "../world/den.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { archPath } from "../world/surfaces.ts";
import { placePart } from "../world/toys.ts";
import { board, cutOut, Label, PAINT, put, turned, Workbench } from "../world/workshop.ts";
import { ChildBehindBlanket } from "./child-behind-blanket.ts";
import { drawPages, Quads } from "./den-pages.ts";
import { DenPeople } from "./den-people.ts";
import { drawSigns, signCell, type SignId, SIGNS } from "./den-signs.ts";
import type { Ending } from "./endings.ts";
import { Machine } from "./machine.ts";
import type { Ride } from "./ride.ts";
import { whatTheyBuilt } from "./what-they-built.ts";

const wait = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));
/** How far into the den the line goes. */
const INTO = 27;
/** Seconds until the child goes first. */
const PATIENCE = 25;

/** Where the child is, behind a blanket over half of the window. */
const BLANKET_AT = { x: -0.92, z: -23.6 } as const;
/** Two rows on a string, from the first pole to the wall. */
const CARDS_ON = { from: [-3.35, 3.2, -17.75], to: [-6.3, 3.2, -19.6], perRow: 5, turn: 0.55 } as const;
const cardAt = (i: number): [x: number, y: number, z: number] => {
  const along = ((i % CARDS_ON.perRow) + 0.6) / CARDS_ON.perRow;
  const [x, y, z] = CARDS_ON.from.map((from, axis) => from + (CARDS_ON.to[axis]! - from) * along) as [number, number, number];
  return [x, y - 0.18 - Math.sin(along * Math.PI) * 0.12 - Math.floor(i / CARDS_ON.perRow) * 0.42, z];
};
/** What is pushed out under the blanket, how it goes, and how long that takes. */
const GIFT = { from: new THREE.Vector3(-0.1, 0.21, -24.2), by: new THREE.Vector3(-0.15, 0.21, -21), to: new THREE.Vector3(-0.22, 0.21, -18.5), seconds: 4.5 } as const;
/** The big board, a little to the right, and the plaque to the left of the middle. */
const POSTER = { x: 3.4, y: 1.96, z: -0.3, turn: -0.55 } as const;
/** Too big for anybody, and in front of the window, so that its sign is in the shade. */
const CHAIR = { x: 1.55, z: -2.7, size: 1.2 } as const;
/** How near the eye comes to half of the big board, as metres of it that have to fit in the picture. */
const BOARD_HALF = { width: 1.6, height: 1.62, side: 0.74, up: 0.35 } as const;
const PLAQUE = { x: -3.35, y: 2.16, z: 0, turn: 0.55 } as const;

interface Made {
  room: Den;
  track: THREE.InstancedMesh;
  front: THREE.Group;
  boards: THREE.Group;
  row: NextBoxParts;
  duck: THREE.Group;
  gift: THREE.Group;
  troupe: Troupe;
  /** What was measured when the indexers were recorded. Without it the board says less. */
  runs: Record<string, RecordedRun>;
}

/** The end of the line, some while after sunrise was due. Somebody lives here when they can. */
export class Outside implements Ending {
  readonly stopShort = -(INTO - 13);
  private readonly lamp = new THREE.PointLight("#ffd9a0", 0, 26, 1.35);
  private readonly glow = new THREE.HemisphereLight("#ffdfb8", "#c98a5c", 0);
  private readonly made: Made;
  private readonly machine = new Machine();
  private nextBox: NextBox | null = null;
  private people: DenPeople | null = null;
  private child: ChildBehindBlanket | null = null;
  /** Seconds since the present was pushed out. */
  private given = -1;
  private isHere = false;
  /** What stood where when the lamp last looked. */
  private shadowsOf = -1;
  /** 0 to 1: how far the driver has got up to read the big board, and which half of it. */
  private near = 0;
  private half = 1;
  private home: (() => void) | null = null;

  static async load(kept: readonly ChapterId[]): Promise<Outside> {
    // Any of the player's own will do. A block is what everybody has.
    const ids = [...new Set<ChapterId>([...kept, "genesis"])].slice(0, 3);
    const [room, track, front, boards, row, duck, gift, troupe, runs] = await Promise.all([
      den(), placePart("track"), Outside.front(), Outside.boards(), NextBox.make(ids), place("rubber_duck_toy", { height: 0.62 }), Outside.gift(), DenPeople.load(),
      fetch("./data/indexers.json").then((answer): Promise<Record<string, RecordedRun>> => answer.json()).catch(() => ({})),
    ]);
    return new Outside({ room, track, front, boards, row, duck, gift, troupe, runs });
  }
  /** What the railway comes out of. It says what it is. */
  private static async front(): Promise<THREE.Group> {
    const shape = new THREE.Shape([[-7.5, -0.4], [7.5, -0.4], [7.5, 4.6], [-7.5, 4.6]].map(([x, y]) => new THREE.Vector2(x, y)));
    shape.holes.push(archPath(0, 0.97));
    const group = await new Workbench("front").add("card", cutOut(shape, 0.12, 0.02)).glue();
    const name = new Label([{ text: "MINE", size: 1250, font: FONTS.hand, weight: 400 }], 2.4, 1.06, { background: "#c39a67", ink: "#a8372a" }, 0.05);
    name.mesh.position.set(-5.2, 3.5, 0.14);
    name.mesh.rotation.z = 0.05;
    return group.add(name.mesh);
  }
  private static async boards(): Promise<THREE.Group> {
    const bench = new Workbench("boards");
    const group = new THREE.Group();
    const brass = new Label(
      [
        { text: "IT IS THE YEAR 2140.", size: 122 },
        { text: "The last bitcoin has been mined. It was a Tuesday. We checked.", size: 72, weight: 500 },
        { text: "What people chose to share is in here:", size: 72, weight: 500 },
        { text: "deeds, weddings, weather, the recipe for bread.", size: 72, weight: 500 },
        { text: "Nobody owns it. You don't have to ask.", size: 72, weight: 500 },
        { text: "Anybody can read it.", size: 122 },
      ],
      2, 0.977, { background: "#e3bd68", ink: "#241806", border: "#3b290c", wear: 0.1 }, 0.16,
    );
    const frame = (width: number, height: number, x: number, y: number, z: number, turn: number, color: string) => {
      bench.add("paint", put(board(width, height, 0.09, 0.03), x, y, z, { turn }), color, 0.9);
      for (const side of [-1, 1]) bench.add("paint", put(turned(0.06, 0.07, y + 0.2, 20, 0.01), x + Math.cos(turn) * side * width * 0.4 - Math.sin(turn) * 0.09, (y + 0.2) / 2, z - Math.sin(turn) * side * width * 0.4 - Math.cos(turn) * 0.09), PAINT.cream, 0.8);
    };
    // Over the top of the blocks of the next hall, which stand in front of it.
    frame(2.2, 1.18, PLAQUE.x, PLAQUE.y, PLAQUE.z, PLAQUE.turn, PAINT.navy);
    brass.mesh.position.set(PLAQUE.x + Math.sin(PLAQUE.turn) * 0.05, PLAQUE.y, PLAQUE.z + Math.cos(PLAQUE.turn) * 0.05);
    brass.mesh.rotation.y = PLAQUE.turn;
    group.add(brass.mesh);
    frame(3.16, 2.36, POSTER.x, POSTER.y, POSTER.z, POSTER.turn, PAINT.green);
    // The boss's chair.
    const { size } = CHAIR;
    const onChair = (x: number, y: number, z: number) => [CHAIR.x + x * size, y * size, CHAIR.z + z * size] as const;
    const seat = (width: number, height: number, depth: number, x: number, y: number, z: number, color: string) => bench.add("paint", put(board(width * size, height * size, depth * size, 0.03), ...onChair(x, y, z)), color, 0.8);
    seat(0.9, 0.12, 0.74, 0, 0.6, 0, PAINT.red);
    seat(0.9, 0.95, 0.1, 0, 1.07, -0.34, PAINT.yellow);
    for (const x of [-0.42, 0.42]) {
      seat(0.1, 0.56, 0.7, x, 0.28, 0, PAINT.yellow);
      seat(0.12, 0.1, 0.6, x, 0.86, 0, PAINT.red);
      bench.add("paint", put(turned(0.001, 0.12 * size, 0.2 * size, 20, 0), ...onChair(x, 1.64, -0.34)), PAINT.yellow, 0.5);
    }
    bench.add("paint", put(turned(0.001, 0.14 * size, 0.26 * size, 20, 0), ...onChair(0, 1.67, -0.34)), PAINT.yellow, 0.5);
    // Whoever sleeps on it wears a mask against the sun.
    bench.add("felt", put(turned(0.175, 0.175, 0.12, 32, 0.02), CHAIR.x, 0.66 * size + 0.54, CHAIR.z + 0.05), PAINT.navy);
    return group.add(await bench.glue());
  }
  /** A small wagon with a letter standing on it. */
  private static gift(): Promise<THREE.Group> {
    const bench = new Workbench("gift");
    bench.add("paint", put(board(0.95, 0.09, 0.46, 0.02), 0, 0.17, 0), PAINT.red, 0.8).add("paint", put(board(0.9, 0.07, 0.1, 0.015), 0, 0.24, 0.02), PAINT.cream, 0.6);
    for (const x of [-0.36, 0.36]) for (const z of [-0.25, 0.25]) bench.add("paint", put(turned(0.13, 0.13, 0.07, 24, 0.02), x, 0.13, z, { tilt: Math.PI / 2 }), PAINT.yellow, 0.7);
    return bench.glue();
  }

  private constructor(made: Made) {
    this.made = made;
  }

  start(ride: Ride): void {
    const { scene, tunnel } = ride;
    const { room, track, front, boards, row, duck, gift, troupe, runs } = this.made;
    const mouth = tunnel.endZ;
    const stop = mouth - INTO;
    room.group.position.z = mouth;
    front.position.z = mouth - 0.16;
    front.rotation.y = Math.PI;
    ride.daylight.setOpenings([...tunnel.openings, ...room.gaps(mouth, Math.round(-mouth / HALL_LENGTH) + 1)], [room.inside(mouth)]);
    // It was a lampshade all along, so that is what it does.
    this.machine.awake = 0.35;
    this.machine.group.scale.setScalar(0.42);
    this.machine.group.position.copy(room.hook);
    // It hangs beside the lamp, where its shadow would only be a dark roof.
    this.machine.group.traverse((part) => (part.castShadow = false));
    room.group.add(this.machine.group);
    this.lamp.position.copy(room.hook).add(new THREE.Vector3(0, -1.6, 1.5));
    this.lamp.castShadow = true;
    this.lamp.shadow.mapSize.setScalar(1024);
    this.lamp.shadow.radius = 2;
    this.lamp.shadow.autoUpdate = false;
    room.group.add(this.lamp);
    scene.add(room.group, front, this.glow);

    const rails = new THREE.InstancedMesh(track.geometry, track.material, Math.ceil(INTO / 3.25));
    for (let i = 0; i < rails.count; i++) {
      rails.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, mouth - i * 3.25));
      rails.setColorAt(i, new THREE.Color("#fff"));
    }
    rails.castShadow = rails.receiveShadow = true;
    rails.frustumCulled = false;
    scene.add(rails);
    boards.position.set(0, 0, stop + 7.2);
    duck.position.set(CHAIR.x, 0.66 * CHAIR.size, stop + 7.2 + CHAIR.z);
    this.nextBox = new NextBox(ride.services.audio, row, tunnel.halls.at(-1)!.data.number + 1);
    // To the left of whoever is behind the blanket.
    this.nextBox.group.position.set(-0.22, 0, stop + 9.4);
    scene.add(boards, duck, this.nextBox.group);
    for (const grip of this.nextBox.grips) ride.hands.add(grip);
    this.furnish(ride, { mouth, stop, gift, troupe, runs });
  }
  /** Whoever lives here, and what there is to read. */
  private furnish(ride: Ride, { mouth, stop, gift, troupe, runs }: Pick<Made, "gift" | "troupe" | "runs"> & { mouth: number; stop: number }): void {
    const { scene } = ride;
    const { save, audio, gfx } = ride.services;
    const { material, drawings, backs, cards } = drawPages(save.data.cards);
    this.people = new DenPeople(troupe, { drawings, backs, paper: movingMaterial(material), mouth, isPlain: gfx.quality === "low", isStill: gfx.reducedMotion });
    scene.add(this.people.group);
    const at = (x: number, y: number, z: number, width: number, height: number, look: Parameters<typeof posed>[4]) => posed(new THREE.Matrix4(), x, y, mouth + z, look).scale(new THREE.Vector3(width, height, 1));
    // Drawings on the wall and on the floor, and a string with the player's own cards.
    const pinned = [[-6.2, 2.1, -15.4, 1.45], [-6.2, 1.7, -17, 1.6], [6.2, 2.2, -15.9, -1.5], [6.2, 1.6, -17.1, -1.62], [6.2, 2.4, -18.4, -1.55]] as const;
    const dropped = [[-1.5, -17.9, 0.5], [2.9, -17.6, -0.4], [-3.2, -19.6, 0.9]] as const;
    const quads = [
      ...pinned.map(([x, y, z, turn], i) => ({ cell: drawings[(i * 5 + 1) % drawings.length]!, matrix: at(x, y, z, 0.92, 0.69, { turn, lean: Math.sin(i * 3) * 0.07 }) })),
      ...dropped.map(([x, z, turn], i) => ({ cell: drawings[(i * 5 + 3) % drawings.length]!, matrix: at(x, 0.075, z, 0.6, 0.45, { tilt: -Math.PI / 2, turn }) })),
      ...cards.map((cell, i) => ({ cell, matrix: at(...cardAt(i), 0.62, 0.33, { turn: CARDS_ON.turn, lean: Math.sin(i * 5) * 0.05 }) })),
    ];
    scene.add(Quads.of(quads, material).mesh);

    const signs = drawSigns(whatTheyBuilt(save.data, runs));
    const sign = (id: SignId, x: number, y: number, z: number, turn: number, up = 0, out = 0) => ({ cell: signCell(id), matrix: posed(new THREE.Matrix4(), x + Math.sin(turn) * out, y + up, stop + 7.2 + z + Math.cos(turn) * out, { turn }).scale(new THREE.Vector3(SIGNS[id].width, SIGNS[id].height, 1)) });
    scene.add(Quads.of([
      sign("poster", POSTER.x, POSTER.y, POSTER.z, POSTER.turn, 0.35, 0.05),
      sign("notices", POSTER.x, POSTER.y, POSTER.z, POSTER.turn, -0.79, 0.05),
      sign("chair", CHAIR.x, 1.4 * CHAIR.size, CHAIR.z - 0.28 * CHAIR.size, 0),
      sign("duck", CHAIR.x, 0.36 * CHAIR.size, CHAIR.z + 0.37 * CHAIR.size, 0),
      sign("asleep", CHAIR.x + 0.36, 1.18 * CHAIR.size, CHAIR.z + 0.1, -0.15),
    ], signs).mesh);
    const card = Quads.of([{ cell: signCell("letter"), matrix: posed(new THREE.Matrix4(), 0, 0.57, 0.02, { tilt: -0.08 }).scale(new THREE.Vector3(0.96, 0.656, 1)) }], movingMaterial(signs));
    // The sun and the torch are both on it, and it has to be read.
    card.mesh.material.color.set("#cfc4b2");
    card.mesh.material.emissiveIntensity = 0;
    markMoving(gift);
    gift.add(card.mesh);
    gift.position.copy(GIFT.from).setZ(mouth + GIFT.from.z);
    scene.add(gift);
    this.child = new ChildBehindBlanket(audio.elsewhere, gfx.reducedMotion);
    this.child.mesh.position.set(BLANKET_AT.x, 0, mouth + BLANKET_AT.z);
    scene.add(this.child.mesh);

    // They can be leant in to, like the notes on the way.
    const { readables } = ride.hands;
    const boards = [...[-1, 1].map((half) => ({ at: this.onBoard(POSTER, half * BOARD_HALF.side, BOARD_HALF.up, stop), radius: 0.7 })), { at: this.onBoard(POSTER, -1, -0.79, stop), radius: 0.42 }, { at: this.onBoard(POSTER, 0, -0.79, stop), radius: 0.42 }, { at: this.onBoard(POSTER, 1, -0.79, stop), radius: 0.42 }, { at: this.onBoard(PLAQUE, 0, 0, stop), radius: 0.7 }];
    ride.hands.readables = () => (this.isHere ? boards : readables());
  }
  private onBoard({ x, y, z, turn }: { x: number; y: number; z: number; turn: number }, along: number, up: number, stop: number): THREE.Vector3 {
    return new THREE.Vector3(x + Math.cos(turn) * along, y + up, stop + 7.2 + z - Math.sin(turn) * along);
  }

  update(ride: Ride, dt: number): void {
    const { audio, input, talk } = ride.services;
    const { room } = this.made;
    const after = ride.tunnel.endZ - ride.z;
    const inside = smoothstep(-26, 3, after);
    for (const object of [room.group, this.made.front]) object.visible = after > -60;
    this.lamp.intensity = 3 * inside;
    // The lamp looks six ways, so its shadows are half of all there is to draw. Once the wagon stands, they wait until something has come to rest somewhere else.
    const { full, frontIsEmpty } = this.nextBox!.row;
    const standing = full * 4 + (frontIsEmpty ? 2 : 0) + (this.given >= GIFT.seconds ? 1 : 0);
    this.lamp.shadow.needsUpdate = ride.speed > 0.1 || standing !== this.shadowsOf;
    this.shadowsOf = standing;
    this.glow.intensity = 0.03 * inside;
    audio.setSpace(1 - inside * 0.8);
    ride.cart.power = approach(ride.cart.power, 1 - smoothstep(-4, 6, after), 8, dt);
    ride.headroom = clamp(after / 8, 0, 1);
    this.machine.update(dt);
    this.nextBox!.update(dt);
    this.people!.update(ride, dt, after, this.isHere);
    const { child, given } = this;
    const { mesh } = child!;
    child!.update(dt, { isSeen: this.isHere && ride.cart.lights(new THREE.Vector3(mesh.position.x + 0.3, 1.9, mesh.position.z)) > 0.35, isSpeaking: talk.speaker === "child", isListening: talk.busy, isNear: after > 0 });
    if (given >= 0 && given < GIFT.seconds) {
      this.given = Math.min(GIFT.seconds, given + dt);
      const part = 1 - (1 - this.given / GIFT.seconds) ** 2;
      const { position } = this.made.gift;
      position.copy(GIFT.from).lerp(GIFT.by, part).lerp(new THREE.Vector3().copy(GIFT.by).lerp(GIFT.to, part), part);
      position.z += ride.tunnel.endZ;
    }
    if (this.home && input.justPressed("fast")) this.home();
    this.goUpToBoard(ride, dt);
  }
  /** A small picture has to come closer than leaning in does, or nobody can read a line of code. */
  private goUpToBoard({ hands, camera, tunnel }: Ride, dt: number): void {
    const { leaningTo } = hands;
    const at = (half: number) => this.onBoard(POSTER, half * BOARD_HALF.side, BOARD_HALF.up, tunnel.endZ - INTO);
    const half = leaningTo && this.isHere ? [-1, 1].find((side) => at(side).distanceTo(leaningTo) < 0.1) : undefined;
    if (half) this.half = half;
    this.near = approach(this.near, half ? 1 : 0, 4, dt);
    if (this.near < 0.002) return;
    const away = Math.max(BOARD_HALF.height, BOARD_HALF.width / camera.aspect) / 2 / Math.tan(THREE.MathUtils.degToRad(17));
    const before = at(this.half).add(new THREE.Vector3(Math.sin(POSTER.turn), 0, Math.cos(POSTER.turn)).multiplyScalar(away));
    // Never further off than the seat.
    if (before.distanceTo(at(this.half)) < camera.position.distanceTo(at(this.half))) camera.position.lerp(before, this.near);
    camera.updateMatrixWorld();
  }

  async arrive(ride: Ride): Promise<void> {
    const { talk, audio, save } = ride.services;
    const { room } = this.made;
    const at = (x: number, y: number, z: number) => room.group.localToWorld(new THREE.Vector3(x, y, z));
    const lines = MORNING.outside;
    this.isHere = true;
    while (talk.busy) await wait(0.2);
    // Whoever holds a phone upright sees two of them at a time, and all of them are waving.
    if (ride.services.gfx.camera.aspect < 1) {
      for (const side of [-4, 4]) {
        ride.glanceAt = at(side, 0.9, -16.5);
        await wait(1.7);
      }
    } else await wait(2.2);
    ride.glanceAt = at(0.6, 6.4, -20);
    await wait(2);
    await talk.say(lines.slice(0, 3));
    await talk.say(lines.slice(3, 8));
    ride.glanceAt = at(room.hook.x, room.hook.y - 0.5, room.hook.z);
    await talk.say(lines.slice(8, 11));
    ride.glanceAt = at(0.65, 2.6, -25);
    await talk.say(lines.slice(11, 13));
    ride.glanceAt = this.nextBox!.group.localToWorld(new THREE.Vector3(-0.3, 1.2, 0));
    await talk.say(lines.slice(13));
    await this.goFirst(ride);
    const stop = ride.tunnel.endZ - INTO;
    ride.glanceAt = this.made.duck.position.clone();
    await wait(1);
    await talk.say(MORNING.chair);
    ride.glanceAt = this.onBoard(POSTER, 0, 0, stop);
    await wait(1);
    await talk.say(MORNING.board);
    // Time to read it.
    await wait(4);
    ride.glanceAt = this.onBoard(PLAQUE, 0, 0, stop);
    await wait(1);
    await talk.say(MORNING.plaque);
    ride.glanceAt = null;
    await wait(2.6);
    await talk.say(MORNING.last);
    await wait(1.6);
    await talk.say(MORNING.reply);
    audio.confirm();
    await wait(2);
    ride.glanceAt = at(GIFT.by.x, 1.2, GIFT.by.z);
    this.child!.push();
    await wait(0.9);
    this.given = 0;
    audio.creak(1.4);
    await wait(GIFT.seconds - 1);
    ride.glanceAt = at(GIFT.to.x, 0.7, GIFT.to.z);
    await talk.say(MORNING.gift);
    await wait(1);
    ride.glanceAt = null;
    const lever = ride.hands.find("lever");
    if (lever) ride.hands.breathing = [lever];
    save.data.finished = true;
    save.write();
    await new Promise<void>((done) => {
      this.home = done;
      ride.onLever = done;
    });
  }
  /** Something of the player's goes into the box that is still empty. If they would rather not, the child does. */
  private async goFirst(ride: Ride): Promise<void> {
    const { nextBox } = this;
    const { slip: words } = JOB_LINES["morning-box"];
    const { talk } = ride.services;
    const { hands, slip } = ride;
    nextBox!.open();
    hands.breathing = nextBox!.grips;
    ride.glanceAt = null;
    slip.print(words, ["1"], false);
    void talk.say([["gm9", words.what]]);
    for (let waited = 0; !nextBox!.isFilled; waited += 0.1) {
      await wait(0.1);
      if (waited < PATIENCE || hands.held) continue;
      waited = 0;
      await talk.say(MORNING.first);
      if (!nextBox!.isFilled && !hands.held) hands.help({ do: "carry", grip: nextBox!.grips[0]!, to: nextBox!.sockets[0]! });
    }
    hands.breathing = [];
    slip.tick(0);
    while (!nextBox!.hasNext) await wait(0.1);
    slip.takeOff(true);
    await talk.say([["gm9", PAGES.morning!.so]]);
    await wait(1.2);
  }
  dispose(): void {
    this.lamp.dispose();
    this.nextBox?.dispose();
    this.people?.dispose();
    this.child?.dispose();
  }
}

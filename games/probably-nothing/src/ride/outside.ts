import * as THREE from "three";
import { CHAPTERS } from "../../shared/chapters.ts";
import type { CardId } from "../collapse/cards.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { movingMaterial } from "../engine/raytrace-surface.ts";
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
import { AskedAndAnswered } from "./good-ending/asked-and-answered.ts";
import { KnockItDown } from "./good-ending/knock-it-down.ts";
import { TorchGoesOver } from "./good-ending/torch-goes-over.ts";
import { Machine } from "./machine.ts";
import type { Ride } from "./ride.ts";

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
/** How bright it is before anybody has answered, in the light of everybody's lamps, and with the light on that somebody tall has brought. */
const BRIGHT = { lamp: [0.5, 3.8, 7], glow: [0, 0.12, 0.6] } as const;
/** The big board, a little to the right, and the plaque to the left of the middle. */
const POSTER = { x: 3.4, y: 1.96, z: -0.3, turn: -0.55 } as const;
/** Too big for anybody, and in front of the window, so that its sign is in the shade. */
const CHAIR = { x: 1.55, z: -2.7, size: 1.2 } as const;
/** How near the eye comes to the big board, as metres that have to fit in the picture. */
const BOARD_VIEW = { width: 3.2, height: 2.4 } as const;
const PLAQUE = { x: -3.35, y: 2.16, z: 0, turn: 0.55 } as const;

interface Made {
  room: Den;
  track: THREE.InstancedMesh;
  front: THREE.Group;
  boards: THREE.Group;
  row: NextBoxParts;
  duck: THREE.Group;
  asked: AskedAndAnswered;
  smash: KnockItDown;
  torch: TorchGoesOver;
  troupe: Troupe;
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
  /** 0 to 2, and what it is on its way to: which of `BRIGHT` it is as bright as. */
  private bright = 0;
  private brightGoal = 0;
  private isHere = false;
  /** Somebody has heard it before, and has pulled the lever. */
  private isToldEnough = false;
  /** It glows in the driver's lap again, and then in somebody else's hand. */
  private isTorchWanted = false;
  /** What stood where when the lamp last looked. */
  private shadowsOf = -1;
  /** 0 to 1: how far the driver has got up to read the big board. */
  private near = 0;

  static async load(found: readonly CardId[], isStill: boolean): Promise<Outside> {
    const [room, track, front, boards, row, duck, asked, smash, torch, troupe] = await Promise.all([
      den(), placePart("track"), Outside.front(), Outside.boards(), NextBox.make(), place("rubber_duck_toy", { height: 0.62 }), AskedAndAnswered.load(), KnockItDown.load(found), TorchGoesOver.load(isStill), DenPeople.load(),
    ]);
    return new Outside({ room, track, front, boards, row, duck, asked, smash, torch, troupe });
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
        { text: "IT IS THE YEAR 2140.", size: 190 },
        { text: "Nobody owns it.", size: 190, weight: 500 },
        { text: "Anybody can read it.", size: 190 },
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
  private constructor(made: Made) {
    this.made = made;
  }

  start(ride: Ride): void {
    const { scene, tunnel } = ride;
    const { room, track, front, boards, row, duck, asked, smash, torch, troupe } = this.made;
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
    this.furnish(ride, { mouth, stop, troupe });
    scene.add(asked.group);
    smash.addTo(ride, mouth, { row: this.nextBox.group, aside: (share) => this.nextBox!.pushStoolAside(share), duck, leaves: () => this.child!.leave() });
    torch.addTo(ride, mouth);
  }
  /** Whoever lives here, and what there is to read. */
  private furnish(ride: Ride, { mouth, stop, troupe }: Pick<Made, "troupe"> & { mouth: number; stop: number }): void {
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
      ...cards.map((cell, i) => ({ cell, matrix: at(...cardAt(i), 0.31, 0.39, { turn: CARDS_ON.turn, lean: Math.sin(i * 5) * 0.05 }) })),
    ];
    scene.add(Quads.of(quads, material).mesh);

    const signs = drawSigns(CHAPTERS.filter(({ id, question }) => question && save.data.answered.includes(id)).length);
    const sign = (id: SignId, x: number, y: number, z: number, turn: number, up = 0, out = 0) => ({ cell: signCell(id), matrix: posed(new THREE.Matrix4(), x + Math.sin(turn) * out, y + up, stop + 7.2 + z + Math.cos(turn) * out, { turn }).scale(new THREE.Vector3(SIGNS[id].width, SIGNS[id].height, 1)) });
    scene.add(Quads.of([
      sign("poster", POSTER.x, POSTER.y, POSTER.z, POSTER.turn, 0, 0.05),
      sign("chair", CHAIR.x, 1.4 * CHAIR.size, CHAIR.z - 0.28 * CHAIR.size, 0),
      sign("duck", CHAIR.x, 0.36 * CHAIR.size, CHAIR.z + 0.37 * CHAIR.size, 0),
      sign("asleep", CHAIR.x + 0.36, 1.18 * CHAIR.size, CHAIR.z + 0.1, -0.15),
    ], signs).mesh);
    this.child = new ChildBehindBlanket(audio.elsewhere, gfx.reducedMotion);
    this.child.mesh.position.set(BLANKET_AT.x, 0, mouth + BLANKET_AT.z);
    scene.add(this.child.mesh);

    // They can be leant in to, like the notes on the way.
    const { readables } = ride.hands;
    const boards = [{ id: "poster", at: this.onBoard(POSTER, 0, 0, stop), radius: 1.3 }, { id: "plaque", at: this.onBoard(PLAQUE, 0, 0, stop), radius: 0.7 }];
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
    this.bright = approach(this.bright, this.brightGoal, 0.9, dt);
    const asBrightAs = ([before, lit, day]: readonly [number, number, number]) => (this.bright < 1 ? before + (lit - before) * this.bright : lit + (day - lit) * (this.bright - 1));
    this.lamp.intensity = asBrightAs(BRIGHT.lamp) * inside;
    // The lamp looks six ways, so its shadows are half of all there is to draw. Once the wagon stands, they wait until something has come to rest somewhere else.
    const { full, frontIsEmpty } = this.nextBox!.row;
    const standing = full * 4 + (frontIsEmpty ? 2 : 0);
    this.lamp.shadow.needsUpdate = ride.speed > 0.1 || this.made.smash.isPlaying || standing !== this.shadowsOf;
    this.shadowsOf = standing;
    this.glow.intensity = asBrightAs(BRIGHT.glow) * inside;
    audio.setSpace(1 - inside * 0.8);
    ride.cart.power = approach(ride.cart.power, this.isTorchWanted ? 1 : 1 - smoothstep(-4, 6, after), 8, dt);
    ride.headroom = clamp(after / 8, 0, 1);
    this.machine.update(dt);
    this.nextBox!.update(dt);
    this.people!.update(ride, dt, this.isHere);
    this.made.asked.update(ride, dt);
    this.made.smash.update(ride, dt);
    this.made.torch.update(ride, dt);
    const { child } = this;
    const { mesh } = child!;
    child!.update(dt, { isSeen: this.isHere && ride.cart.lights(new THREE.Vector3(mesh.position.x + 0.3, 1.9, mesh.position.z)) > 0.35, isSpeaking: talk.speaker === "child", isListening: talk.busy, isNear: after > 0 });
    if (input.justPressed("fast")) ride.onLever?.();
    this.goUpToBoard(ride, dt);
  }
  /** Closer than leaning in does, until the board fills the picture. */
  private goUpToBoard({ hands, camera, tunnel }: Ride, dt: number): void {
    const { leaningTo } = hands;
    const at = this.onBoard(POSTER, 0, 0, tunnel.endZ - INTO);
    this.near = approach(this.near, leaningTo && this.isHere && at.distanceTo(leaningTo.at) < 0.1 ? 1 : 0, 4, dt);
    if (this.near < 0.002) return;
    const half = Math.max(BOARD_VIEW.height, BOARD_VIEW.width / camera.aspect) / 2;
    const away = half / Math.tan(THREE.MathUtils.degToRad(17));
    const before = at.clone().add(new THREE.Vector3(Math.sin(POSTER.turn), 0, Math.cos(POSTER.turn)).multiplyScalar(away));
    // Never further off than the seat.
    if (before.distanceTo(at) < camera.position.distanceTo(at)) camera.position.lerp(before, this.near);
    // From the seat a phone held upright would zoom in on the middle of it.
    camera.fov = Math.max(camera.fov, THREE.MathUtils.radToDeg(Math.atan(half / camera.position.distanceTo(at))) * 2);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  async arrive(ride: Ride): Promise<void> {
    const { smash, torch } = this.made;
    while (ride.services.talk.busy) await wait(0.2);
    this.isHere = true;
    if (ride.hasBeenOutside) {
      ride.slip.takeOff(false);
      this.people!.lightAll();
      this.brightGoal = 1;
      await wait(0.8);
    } else {
      // Whoever has seen it can go straight on to what there is to play with.
      const { save, talk } = ride.services;
      const enough = new Promise<void>((done) => {
        if (save.data.finished) ride.onLever = () => {
          this.isToldEnough = true;
          talk.hush();
          // Whatever was still waiting for the whistle has heard it now.
          ride.onWhistle?.();
          done();
        };
      });
      await Promise.race([this.tell(ride), enough]);
      ride.hands.breathing = [];
      ride.slip.takeOff(false);
      this.brightGoal = 1;
      this.people!.lightAll();
      // Whoever closes the page now has seen how it ends.
      save.data.finished = true;
      save.write();
    }
    const { child } = this;
    await smash.play(ride, true);
    child!.leave();
    this.isTorchWanted = true;
    this.brightGoal = 2;
    await torch.play(ride);
  }
  /** What was asked, who answers, and what all of it is for. */
  private async tell(ride: Ride): Promise<void> {
    const { talk, audio } = ride.services;
    const { room, asked } = this.made;
    const at = (x: number, y: number, z: number) => room.group.localToWorld(new THREE.Vector3(x, y, z));
    const lines = MORNING.outside;
    await wait(1.2);
    await asked.play(ride, () => {
      this.people!.greet();
      this.brightGoal = 1;
    });
    if (this.isToldEnough) return;
    ride.glanceAt = at(0.6, 6.4, -20);
    await wait(1.2);
    await talk.say(lines.built);
    if (this.isToldEnough) return;
    ride.glanceAt = at(BLANKET_AT.x + 0.3, 2.1, BLANKET_AT.z);
    await talk.say([...lines.why, ...MORNING.plaque]);
    if (this.isToldEnough) return;
    ride.glanceAt = at(room.hook.x, room.hook.y - 0.5, room.hook.z);
    await talk.say(lines.lampshade);
    if (this.isToldEnough) return;
    await this.goFirst(ride);
    if (this.isToldEnough) return;
    await talk.say(MORNING.last);
    await wait(0.8);
    if (this.isToldEnough) return;
    await talk.say(MORNING.reply);
    audio.confirm();
    await wait(1);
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
      if (this.isToldEnough) return;
      if (waited < PATIENCE || hands.held) continue;
      waited = 0;
      await talk.say(MORNING.first);
      if (this.isToldEnough) return;
      if (!nextBox!.isFilled && !hands.held) hands.help({ do: "carry", grip: nextBox!.grips[0]!, to: nextBox!.sockets[0]! });
    }
    hands.breathing = [];
    slip.tick(0);
    while (!nextBox!.hasNext) await wait(0.1);
    if (this.isToldEnough) return;
    slip.takeOff(true);
    // The next in the queue has seen how it is done.
    while (!nextBox!.isHoleBigger) await wait(0.1);
    await wait(0.6);
    if (this.isToldEnough) return;
    await talk.say(MORNING.bigger);
    if (this.isToldEnough) return;
    await talk.say([["gm9", PAGES.morning!.so]]);
    await wait(1.2);
  }
  dispose(): void {
    this.lamp.dispose();
    this.nextBox?.dispose();
    this.people?.dispose();
    this.child?.dispose();
    const { asked, smash, torch } = this.made;
    for (const part of [asked, smash, torch]) part.dispose();
  }
}

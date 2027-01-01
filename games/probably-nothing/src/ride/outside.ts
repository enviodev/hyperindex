import * as THREE from "three";
import { CHAPTERS } from "../../shared/chapters.ts";
import type { CardId } from "../collapse/cards.ts";
import { approach, clamp, lerp, smoothstep } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import { FONTS } from "../engine/text.ts";
import { posed, type Troupe } from "../life/bodies.ts";
import { boxAt, BOXES, NextBox, type NextBoxParts } from "../play/machines.ts";
import { JOB_LINES } from "../story/job-lines.ts";
import { PAGES } from "../story/pages.ts";
import { type Line, MORNING, VERDICT } from "../story/script.ts";
import { den, type Den } from "../world/den.ts";
import type { ForestAllRound } from "../world/forest-all-round.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { archPath } from "../world/surfaces.ts";
import { placePart } from "../world/toys.ts";
import { board, cord, cutOut, Label, PAINT, put, turned, Workbench } from "../world/workshop.ts";
import { type Cell, drawCards, Quads } from "./den-pages.ts";
import { DenPeople } from "./den-people.ts";
import { drawPoster, POSTER } from "./den-signs.ts";
import type { Ending } from "./endings.ts";
import { AskedAndAnswered } from "./good-ending/asked-and-answered.ts";
import { type BeatId, type Beginning, DEN_BEATS, type OwnedBy, secondsBetweenCards, secondsForCards, type Subject, VERDICT_WAITS } from "./good-ending/den-beats.ts";
import { GiantVisit } from "./good-ending/giant-visit.ts";
import { TurningView } from "./good-ending/turning-view.ts";
import { ASKS_AT, lastStep } from "./good-ending/visit-film.ts";
import { Machine } from "./machine.ts";
import type { Ride } from "./ride.ts";
import { Waits } from "./waits.ts";

/** Seconds that somebody is left alone with what there is to do before they are told how. */
const LEAVES_ALONE = 3.5;
/** Seconds of quiet from what somebody was told before they had put something in to what came of it. */
const THINKS = 1.5;
/** How far into the den the line goes. */
const INTO = 27;
/** Seconds until what can go in stirs by itself, from one time to the next, and until GM-9 puts something in. */
const PATIENCE = { stirs: 5, again: 2.5, helps: 15 };

// Metres of the den, from the middle of the line where it comes in. The driver's eyes are at (0, 1.72, -13.45).
/** The box that is still empty, near the end of a long row across the hall. */
export const ROW = { x: 1.9, z: -20 } as const;
/** From the floor of a box to the middle of its front. */
const BOX_FRONT = new THREE.Vector3(ROW.x, 0.3, 0.25);
/** Where the wagon stops, from the mouth of the den. */
export const STOPS_AT = -(INTO - 13);
/** From how far its things can be lifted: the wagon stops too far from the row for an ordinary arm. */
export const ARM = 7;
/** Metres before the den from which on the wagon is in the light of its lamp. */
const SHADOWS_MOVE_WITHIN = 4;
/** Where the one light of the den is that belongs to nobody. */
const LAMP = new THREE.Vector3(0.3, 4, -16.6);
/** It was a lampshade all along, so that is what it does, on a stand of its own. */
const LAMPSHADE = { x: 3.3, y: 2.35, z: -13.7, scale: 0.42 } as const;
/** Two rows on a string along the left wall. */
const CARDS_ON = { from: [-6.25, 3.9, -17.6], to: [-6.25, 3.9, -21.8], perRow: 5, apart: 0.86, turn: 1.15 } as const;
const cardAt = (i: number): [x: number, y: number, z: number] => {
  // The far end first: the view comes from there.
  const along = (CARDS_ON.perRow - (i % CARDS_ON.perRow) - 0.5) / CARDS_ON.perRow;
  const [x, y, z] = CARDS_ON.from.map((from, axis) => from + (CARDS_ON.to[axis]! - from) * along) as [number, number, number];
  return [x, y - 0.4 - Math.sin(along * Math.PI) * 0.12 - Math.floor(i / CARDS_ON.perRow) * CARDS_ON.apart, z];
};
/** The big board lies on its face until two friends turn it up. It turns about its foot. */
const BOARD = { x: 3.75, z: -17.9, y: 1.7, turn: -0.75, friends: [1, 5] } as const;
const PLAQUE = { x: -6.1, y: 2.1, z: -15.9, turn: 1.2 } as const;
/** How near the eye comes to the big board, as metres that have to fit in the picture. */
const BOARD_VIEW = { width: 3.2, height: 2.4 } as const;
/** How bright the lamp is before anybody has answered, and in the light of everybody's lamps. */
const BRIGHT = { lamp: [0.5, 4.4], glow: [0, 0.12] } as const;
/** How far up the lid is when what is in the den is heard outside. */
const LETS_SOUND_OUT = 0.05;
/** What the sun adds once nobody stands before it. */
const SUN = 1.7;
/** How far the lid opens, and where the sun stands then, in degrees to the right of straight ahead: behind whoever looks over the wall. */
const OPEN = { lid: THREE.MathUtils.degToRad(105), sunSide: 4 } as const;
/** Seconds: how long the board turns up, how long somebody who comes back has, and how much of that they lean in to their own box for. */
const QUIET = { turns: 1.4, visit: 14, ownBox: 5 } as const;
/** Where the driver looks for each, in metres of the den. Where nothing is given the view stays as it is, or the film leads it. A wide picture has what stands at the sides in it long before that is in its middle. */
const LOOKS_AT: Partial<Record<Subject, (isUpright: boolean) => readonly [x: number, y: number, z: number] | null>> = {
  // They sit on both sides of an upright picture, and none of them is in it. Those on the right are on the way to the stool.
  friends: (isUpright) => (isUpright ? [2.4, 0.9, -19.8] : null),
  stool: () => [1.17, 0.85, -19.2],
  sky: () => [0.3, 2.2, -21],
  "brings a card": (isUpright) => [isUpright ? 3.6 : 2.6, 1.7, -21.2],
  row: () => [ROW.x - 1.2, 1.4, ROW.z],
  board: (isUpright) => [isUpright ? 3 : 1.8, BOARD.y, BOARD.z],
  cards: (isUpright) => [isUpright ? -3.7 : -2.2, 2.3, -18.8],
  box: () => [ROW.x, 0.98, ROW.z + 0.35],
};
/** What has small writing on it, or is small to take hold of, by how many degrees to each side of its middle the driver leans in to see. No less than `least` from top to bottom: at the stool, or the paper with what to do is gone, and before the box, or the labels are. */
export const LEANS_IN = { stool: { aside: 10.2, least: 34 }, box: { aside: 7.5, least: 27 } } as const;
/** How much of the lamp has to be on a box. */
const ON_BOX = 0.12;
/** Seconds that the giant's film goes on in one go at most. More was skipped. */
const SKIPPED = 1;

interface Made {
  room: Den;
  track: THREE.InstancedMesh;
  front: THREE.Group;
  stands: THREE.Group;
  board: THREE.Group;
  row: NextBoxParts;
  giant: GiantVisit;
  troupe: Troupe;
}
/** The end of the line. Somebody very large comes to see whether it stands. */
export class Outside implements Ending {
  readonly stopShort = STOPS_AT;
  private readonly lamp = new THREE.PointLight("#ffd9a0", 0, 26, 1.35);
  private readonly waits = new Waits();
  private isShadowDue = false;
  private hasShadows = false;
  private readonly glow = new THREE.HemisphereLight("#ffdfb8", "#c98a5c", 0);
  private readonly made: Made;
  private readonly asked = new AskedAndAnswered(this.waits);
  private readonly machine = new Machine();
  private nextBox: NextBox | null = null;
  private people: DenPeople | null = null;
  private forest: ForestAllRound | null = null;
  private cards: { quads: Quads; count: number; shown: number; since: number } | null = null;
  /** 0 to 1: how many of the lamps in the room are lit, and what it is on its way to. */
  private bright = 0;
  private brightGoal = 0;
  /** 0 to 1: how far the board has been turned up, and whether it is to be. */
  private boardUp = 0;
  private isBoardWanted = false;
  private areCardsWanted = false;
  /** Which part of the end of the game this is. */
  beat: BeatId = "arrives";
  private isHere = false;
  /** Somebody has seen it before, and has said GO. */
  private isToldEnough = false;
  /** Whether the roof is off, and how it was before that. */
  private isOpen = false;
  private before: { fog: THREE.Color; light: number } | null = null;
  /** 0 to 1: how far the driver has got up to read the big board. */
  private near = 0;
  private readonly lookedAt = new THREE.Vector3();
  private readonly view = new TurningView();
  /** The second of the visit and the seconds since the last step, in the picture before. */
  private was = { now: 0, step: 0 };
  /** Whoever has let GM-9 put something in has put in nothing, and keeps what they had put in before. */
  private hasGm9Done = false;
  private readonly askedAt = new THREE.Vector3();

  static async load(found: readonly CardId[]): Promise<Outside> {
    const { cells, material } = drawCards(found);
    const [room, track, front, stands, face, row, giant, troupe] = await Promise.all([
      den(), placePart("track"), Outside.front(), Outside.stands(), Outside.board(), NextBox.make(), GiantVisit.load(), DenPeople.load(),
    ]);
    return new Outside({ room, track, front, stands, board: face, row, giant, troupe }, cells, material);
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
  /** What the lampshade hangs from, the string for the cards, and the plaque on the wall. */
  private static async stands(): Promise<THREE.Group> {
    const bench = new Workbench("stands of the den");
    const { x, y, z } = LAMPSHADE;
    const [pole, top] = [x + 0.75, y + 0.95];
    bench.add("wood", put(turned(0.045, 0.055, top, 18, 0.01), pole, top / 2, z)).add("paint", put(turned(0.34, 0.38, 0.1, 32, 0.02), pole, 0.05, z), PAINT.blue, 0.6);
    bench.add("wood", cord([[pole, top - 0.05, z], [pole - 0.35, top + 0.12, z], [x, top - 0.08, z]], 0.03, 24)).add("knit", cord([[x, top - 0.08, z], [x, y + 0.2, z]], 0.012, 6), PAINT.navy);
    const [from, to] = [CARDS_ON.from, CARDS_ON.to];
    for (const row of [0, 1]) bench.add("knit", cord(Array.from({ length: 9 }, (_, i) => [from[0], from[1] - row * CARDS_ON.apart - 0.02 - Math.sin((i / 8) * Math.PI) * 0.12, from[2] + ((to[2] - from[2]) * i) / 8] as const), 0.012, 32), "#f3e2bf");
    bench.add("paint", put(board(2.56, 1.37, 0.09, 0.03), PLAQUE.x, PLAQUE.y, PLAQUE.z, { turn: PLAQUE.turn }), PAINT.navy, 0.9);
    const brass = new Label(
      [
        { text: "Nobody owns it.", size: 320 },
        { text: "Anybody", size: 320 },
        { text: "can read it.", size: 320 },
      ],
      2.35, 1.148, { background: "#e3bd68", ink: "#241806", border: "#3b290c", wear: 0.1 }, 0.16,
    );
    brass.mesh.position.set(PLAQUE.x + Math.sin(PLAQUE.turn) * 0.05, PLAQUE.y, PLAQUE.z + Math.cos(PLAQUE.turn) * 0.05);
    brass.mesh.rotation.y = PLAQUE.turn;
    return (await bench.glue()).add(brass.mesh);
  }
  /** Its origin is on the floor, between its feet. */
  private static board(): Promise<THREE.Group> {
    const bench = new Workbench("the big board").add("paint", put(board(POSTER.width + 0.16, POSTER.height + 0.16, 0.09, 0.03), 0, BOARD.y, 0), PAINT.green, 0.9)
      // Until it is turned up only its back can be seen, and nobody should wonder what that is.
      .add("wood", put(board(POSTER.width + 0.17, POSTER.height + 0.17, 0.03, 0.01), 0, BOARD.y, -0.05));
    for (const side of [-1, 1]) bench.add("paint", put(turned(0.06, 0.07, BOARD.y + 0.2, 20, 0.01), side * 1.2, (BOARD.y + 0.2) / 2, -0.09), PAINT.cream, 0.8);
    return bench.glue();
  }
  private readonly cardCells: readonly Cell[];
  private readonly cardPaper: THREE.MeshStandardMaterial;
  private constructor(made: Made, cardCells: readonly Cell[], cardPaper: THREE.MeshStandardMaterial) {
    [this.made, this.cardCells, this.cardPaper] = [made, cardCells, cardPaper];
  }

  /** All there is to see before the finger comes stands against the light, and a spot on the wall would be one thing too many. */
  get torch(): number {
    const { giant } = this.made;
    return giant.isPlaying && giant.now < ASKS_AT - 1 ? 0 : 1;
  }
  start(ride: Ride): void {
    const { scene, tunnel, daylight, services: { audio, gfx, save } } = ride;
    const { room, track, front, stands, board: face, row, giant, troupe } = this.made;
    const mouth = tunnel.endZ;
    audio.prepareRooms("den", "denWithoutRoof");
    room.group.position.z = mouth;
    front.position.z = mouth - 0.16;
    front.rotation.y = Math.PI;
    daylight.setOpenings([...tunnel.openings, ...room.gaps(mouth, Math.round(-mouth / HALL_LENGTH) + 1)], [room.inside(mouth)]);
    this.machine.awake = 0.35;
    this.machine.group.scale.setScalar(LAMPSHADE.scale);
    this.machine.group.position.set(LAMPSHADE.x, LAMPSHADE.y, LAMPSHADE.z);
    this.lamp.position.copy(LAMP);
    this.lamp.castShadow = true;
    this.lamp.shadow.mapSize.setScalar(1024);
    this.lamp.shadow.radius = 2;
    this.lamp.shadow.autoUpdate = false;
    markMoving(room.lid);
    markMoving(face);
    room.group.add(this.machine.group, this.lamp, stands, face);
    scene.add(room.group, front, this.glow);

    const rails = new THREE.InstancedMesh(track.geometry, track.material, Math.ceil(INTO / 3.25));
    for (let i = 0; i < rails.count; i++) {
      rails.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, mouth - i * 3.25));
      rails.setColorAt(i, new THREE.Color("#fff"));
    }
    rails.castShadow = rails.receiveShadow = true;
    rails.frustumCulled = false;
    scene.add(rails);

    this.nextBox = new NextBox(audio, row, save.data);
    this.nextBox.isStill = gfx.reducedMotion;
    this.nextBox.onPut = (thing) => {
      if (this.hasGm9Done) return;
      save.data.put = thing;
      save.write();
    };
    this.nextBox.onVerdict = (verdict) => {
      save.data.verdict = verdict;
      save.write();
      this.people!.cheer(0, 1, 2, 3, 4, 5);
    };
    this.nextBox.group.position.set(ROW.x, 0, mouth + ROW.z);
    scene.add(this.nextBox.group);
    for (const grip of this.nextBox.grips) ride.hands.add(grip);
    this.people = new DenPeople(troupe, { mouth, isPlain: gfx.quality === "low", isStill: () => gfx.reducedMotion, helped: save.data.helps });
    scene.add(this.people.group);
    this.asked.onAnswer = () => {
      this.people!.greet();
      this.brightGoal = 1;
    };
    giant.addTo(ride, mouth, this.nextBox);
    giant.onStands = () => {
      // Whoever closes the page now has seen how it ends.
      save.data.finished = true;
      save.write();
    };
    this.forest = daylight.forestAllRound();
    scene.add(this.forest.object);

    const quads = new Quads(this.cardCells.map((cell, i) => ({ cell, matrix: posed(new THREE.Matrix4(), ...cardAt(i), { turn: CARDS_ON.turn, lean: Math.sin(i * 5) * 0.05 }).scale(new THREE.Vector3(0.62, 0.775, 1)) })), this.cardPaper);
    quads.show(0);
    room.group.add(quads.mesh);
    this.cards = { quads, count: this.cardCells.length, shown: 0, since: 0 };
    const built = CHAPTERS.filter(({ id, question }) => question && save.data.answered.includes(id)).length;
    face.add(new Quads([{ cell: [0, 0, 1, 1], matrix: new THREE.Matrix4().makeTranslation(0, BOARD.y, 0.05).scale(new THREE.Vector3(POSTER.width, POSTER.height, 1)) }], drawPoster(built)).mesh);
    face.position.set(BOARD.x, 0, BOARD.z);
    face.rotation.order = "YXZ";
    this.turnBoard();

    const inDen = (x: number, y: number, z: number) => new THREE.Vector3(x, y, mouth + z);
    // They can be leant in to, like the notes on the way.
    const { readables } = ride.hands;
    const poster = { id: "poster", at: inDen(BOARD.x, BOARD.y, BOARD.z), radius: 1.3 };
    const plaque = { id: "plaque", at: inDen(PLAQUE.x, PLAQUE.y, PLAQUE.z), radius: 0.7 };
    ride.hands.readables = () => (!this.isHere ? readables() : this.boardUp === 1 ? [poster, plaque] : [plaque]);
  }
  private turnBoard(): void {
    const { board: face } = this.made;
    face.rotation.set(lerp(Math.PI / 2 - 0.03, 0, smoothstep(0, 1, this.boardUp)), BOARD.turn, 0);
  }

  update(ride: Ride, dt: number): void {
    const { audio } = ride.services;
    const { made: { room, front, giant }, asked } = this;
    const after = ride.tunnel.endZ - ride.z;
    const inside = smoothstep(-26, 3, after);
    for (const object of [room.group, front]) object.visible = after > -60;
    giant.update(ride, dt);
    this.light(ride, inside, dt);
    // From the mouth of the tunnel on it is a room, and once the lid is up there is only the wood to answer.
    if (after > 0) audio.setRoom(this.isOpen && (!giant.isPlaying || giant.moment.lid > LETS_SOUND_OUT) ? "denWithoutRoof" : "den");
    ride.headroom = clamp(after / 8, 0, 1);
    this.machine.update(dt);
    this.nextBox!.update(dt);
    this.nextBox!.seenFrom(ride.camera.position.distanceTo(this.nextBox!.group.position));
    this.lookAt(ride);
    ride.view.leansTo = this.seesUpClose(ride);
    this.view.update(ride, dt);
    this.lightBoxes(ride);
    this.people!.update(ride, dt, this.isHere);
    asked.update(ride, dt);
    this.boardUp = ride.services.gfx.reducedMotion && this.isBoardWanted ? 1 : clamp(this.boardUp + (this.isBoardWanted ? dt / QUIET.turns : 0), 0, 1);
    this.turnBoard();
    this.hangCards(ride, dt);
    this.goUpToBoard(ride, dt);
    giant.lookInto(ride);
  }
  /** The box that the lamp is on gets brighter, and a step that shakes the cup shakes what stands in all of them. */
  private lightBoxes({ cart, speed, tunnel }: Ride): void {
    const { giant } = this.made;
    const at = new THREE.Vector3();
    const lights = Array.from({ length: this.isHere && speed === 0 ? BOXES : 0 }, (_, i) => cart.lights(at.copy(boxAt(i)).add(BOX_FRONT).setZ(tunnel.endZ + ROW.z + BOX_FRONT.z)));
    const most = Math.max(0, ...lights);
    this.nextBox!.litBox = most > ON_BOX ? lights.indexOf(most) : null;
    const { since, near } = lastStep(giant.now);
    if (giant.isPlaying && since < this.was.step) this.nextBox!.shake(near);
    this.was = { now: giant.now, step: giant.isPlaying ? since : Infinity };
  }
  /** What is written on the stool and on the labels is small from the wagon. */
  private seesUpClose({ camera }: Ride): number | null {
    const { looksAt } = DEN_BEATS[this.beat];
    if (looksAt !== "stool" && looksAt !== "box") return null;
    const { aside, least } = LEANS_IN[looksAt];
    return Math.max(least, THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(aside)) / camera.aspect)) * 2);
  }
  /** The lamp of the den, until the roof opens. From then on it is day. */
  private light(ride: Ride, inside: number, dt: number): void {
    const { made: { room, giant }, forest, lamp } = this;
    const { scene, daylight } = ride;
    const { lid, shade } = giant.moment;
    const isOpen = this.isOpen || (giant.isPlaying && lid > 0);
    if (isOpen && !this.isOpen) this.open(ride);
    this.isOpen = isOpen;
    this.bright = approach(this.bright, this.brightGoal, 0.9, dt);
    // The lid lets go of the light long before it is out of the picture.
    const day = isOpen ? smoothstep(0.02, 0.6, lid) : 0;
    const asBrightAs = ([dark, lit]: readonly [number, number]) => (dark + (lit - dark) * this.bright) * inside * (1 - day);
    lamp.intensity = asBrightAs(BRIGHT.lamp);
    this.glow.intensity = asBrightAs(BRIGHT.glow);
    // It looks six ways, so its shadows are two thirds of all there is to draw. From up the line nobody sees one move, and every second picture is enough.
    const moves = (ride.speed > 0.1 && ride.z < this.made.room.group.position.z + SHADOWS_MOVE_WITHIN) || (day < 1 && (giant.isPlaying || ride.hands.held !== null));
    this.isShadowDue = moves && !this.isShadowDue;
    lamp.shadow.needsUpdate ||= this.isShadowDue || (lamp.intensity > 0 && !this.hasShadows);
    this.hasShadows ||= lamp.intensity > 0;
    room.lid.rotation.x = isOpen ? lid * OPEN.lid : 0;
    room.lid.visible = !isOpen || lid < 1;
    if (!isOpen) return;
    daylight.shade = giant.isPlaying ? shade : 0;
    this.glow.intensity += SUN * day * (1 - daylight.shade);
    (scene.fog as THREE.FogExp2).color.lerpColors(this.before!.fog, forest!.air, day);
    scene.environmentIntensity = lerp(this.before!.light, forest!.lightOnThings(daylight.shade), day);
  }
  private open({ scene, daylight, z }: Ride): void {
    this.before = { fog: (scene.fog as THREE.FogExp2).color.clone(), light: scene.environmentIntensity };
    this.forest!.placeAt(z, 0);
    this.forest!.object.visible = true;
    daylight.setOpenings([]);
    daylight.sunSide = OPEN.sunSide;
  }
  /** Where everybody's eyes are while the giant is there, and the light that shows where a lamp is wanted. */
  private lookAt(ride: Ride): void {
    const { made: { giant }, people } = this;
    const { gfx } = ride.services;
    const [light] = ride.borrowedLights;
    people!.visitAt = giant.isPlaying ? giant.now : 0;
    people!.watch = null;
    people!.lampsUp = 0;
    if (!giant.isPlaying) return;
    const { look, lampsUp } = giant.moment;
    giant.lookAt(ride, this.lookedAt);
    this.view.follow(this.lookedAt);
    if (gfx.reducedMotion || Math.abs(giant.now - this.was.now) > SKIPPED) this.view.cut(ride);
    people!.lampsUp = lampsUp;
    people!.watch = look === "cup" || look === "gm9" ? null : this.lookedAt;
    const asks = giant.asksAt(this.askedAt, gfx.reducedMotion);
    light.intensity = asks ? 9 : 0;
    if (asks) light.position.copy(asks);
    light.color.set("#ffd58a");
  }
  /** One after the other, so that there is never more than one to look at. */
  private hangCards({ services: { audio } }: Ride, dt: number): void {
    const cards = this.cards!;
    if (!this.areCardsWanted || cards.shown === cards.count) return;
    cards.since += dt;
    if (cards.since < secondsBetweenCards(cards.count)) return;
    cards.since = 0;
    cards.quads.show(++cards.shown);
    audio.tock(cards.shown, 0.5);
  }
  /** Closer than leaning in does, until the board fills the picture. */
  private goUpToBoard({ hands, camera, tunnel }: Ride, dt: number): void {
    const { leaningTo } = hands;
    const at = new THREE.Vector3(BOARD.x, BOARD.y, tunnel.endZ + BOARD.z);
    this.near = approach(this.near, leaningTo && this.isHere && at.distanceTo(leaningTo.at) < 0.1 ? 1 : 0, 4, dt);
    if (this.near < 0.002) return;
    const half = Math.max(BOARD_VIEW.height, BOARD_VIEW.width / camera.aspect) / 2;
    const away = half / Math.tan(THREE.MathUtils.degToRad(17));
    const before = at.clone().add(new THREE.Vector3(Math.sin(BOARD.turn), 0, Math.cos(BOARD.turn)).multiplyScalar(away));
    // Never further off than the seat.
    if (before.distanceTo(at) < camera.position.distanceTo(at)) camera.position.lerp(before, this.near);
    // From the seat a phone held upright would zoom in on the middle of it.
    camera.fov = Math.max(camera.fov, THREE.MathUtils.radToDeg(Math.atan(half / camera.position.distanceTo(at))) * 2);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  async arrive(ride: Ride): Promise<void> {
    const { talk, save } = ride.services;
    const { giant } = this.made;
    while (talk.busy) await this.waits.wait(0.2);
    this.isHere = true;
    ride.hands.reach = ARM;
    if (ride.hasBeenOutside) return this.comeBack(ride);
    // Whoever has seen it can go straight on to the finger, and from there to the morning.
    let pull = () => {};
    const enough = new Promise<void>((done) => (pull = done));
    if (save.data.finished) ride.onLever = () => {
      talk.hush();
      if (this.isToldEnough || giant.isPlaying) return void giant.skip(ride);
      this.isToldEnough = true;
      // Whatever was still waiting for the whistle has heard it now.
      ride.onWhistle?.();
      pull();
    };
    await Promise.race([this.tell(ride), enough]);
    ride.hands.breathing = [];
    ride.slip.takeOff(false);
    this.brightGoal = 1;
    this.people!.lightAll();
    this.fillBox(ride);
    await this.play(ride, "giant", ["film"]);
    await this.goodMorning(ride);
  }
  /** Whatever they have in the hand or have just let go of stays out of it, or there would be two in the box. */
  private fillBox({ hands }: Ride): void {
    for (const offer of this.nextBox!.offers) hands.remove(offer);
    this.nextBox!.fill();
  }
  /** What begins by itself, and nothing else in the den does: each is done when it is over. */
  private readonly begins: Record<Beginning, (ride: Ride) => Promise<void> | void> = {
    whistle: (ride) => this.asked.ask(ride),
    lamps: (ride) => this.asked.answer(ride),
    offer: (ride) => this.offer(ride),
    so: ({ services: { talk } }) => talk.say([["gm9", PAGES.morning!.so]], { after: THINKS }),
    film: (ride) => this.visit(ride),
    cheer: () => this.people!.cheer(0, 1, 2, 3, 4, 5),
    // They talk to each other, so it is one piece.
    "good morning": (ride) => this.sayUntil(ride, [...MORNING.last, ...MORNING.reply], MORNING.reply[0]!),
    "card of the helped": () => void (this.people!.isCardWanted = true),
    reply: () => this.saying,
    real: (ride) => this.sayUntil(ride, [...MORNING.real, ...MORNING.goodbye], MORNING.goodbye[0]!),
    board: () => {
      this.people!.cheer(...BOARD.friends);
      this.isBoardWanted = true;
    },
    cards: () => void (this.areCardsWanted = true),
    question: (ride) => this.untilSaid(ride, MORNING.goodbye.at(-1)!),
    labels: () => {
      this.nextBox!.showLabels();
      return this.saying;
    },
    waiting: (ride) => this.waitForVerdict(ride, VERDICT_WAITS.quiet),
    "you needn't say": async (ride) => {
      await ride.services.talk.say([VERDICT.unsaid]);
      await this.waitForVerdict(ride, VERDICT_WAITS.after);
    },
    said: ({ services: { talk } }) => {
      this.people!.cheer(0, 1, 2, 3, 4, 5);
      this.people!.raiseLamps();
      return talk.say([VERDICT[this.nextBox!.said!]]);
    },
  };
  /** Resolves when all of it has been said that is being said now. */
  private saying: Promise<void> = Promise.resolve();
  /** Says all of it, and resolves when it comes to that line. */
  private sayUntil(ride: Ride, lines: Line[], line: Line): Promise<void> {
    this.saying = ride.services.talk.say(lines);
    return this.untilSaid(ride, line);
  }
  private async untilSaid({ services: { talk } }: Ride, line: Line): Promise<void> {
    while (talk.busy && talk.line !== line) await this.waits.wait(0.05);
  }
  /** Until they have hung one of the two labels on their box, or have left everything alone for so long. */
  private async waitForVerdict({ hands, services: { input } }: Ride, seconds: number): Promise<void> {
    const { nextBox } = this;
    nextBox!.ask();
    hands.breathing = nextBox!.labels;
    let was = { touches: hands.touches, x: input.finger.x, y: input.finger.y };
    for (let [quiet, all] = [0, 0]; nextBox!.said === null && quiet < seconds && all < VERDICT_WAITS.most; quiet += 0.1, all += 0.1) {
      await this.waits.wait(0.1);
      const now = { touches: hands.touches, x: input.finger.x, y: input.finger.y };
      if (hands.held || now.touches !== was.touches || Math.hypot(now.x - was.x, now.y - was.y) > 0.02) quiet = 0;
      was = now;
    }
    hands.breathing = [];
  }
  private turnTo(ride: Ride, subject: Subject): void {
    const at = LOOKS_AT[subject]?.(ride.camera.aspect < 1);
    if (at) this.view.lookAt(ride, new THREE.Vector3(at[0], at[1], ride.tunnel.endZ + at[2]));
  }
  /** One beat from its first moment to its last. Only what ./good-ending/den-beats.ts gives it can begin in it, one after the other. */
  private async play<Id extends BeatId>(ride: Ride, id: Id, things: readonly OwnedBy<Id>[], seconds?: number): Promise<void> {
    const { looksAt, waits, holds, rests } = DEN_BEATS[id];
    if (looksAt !== DEN_BEATS[this.beat].looksAt) this.turnTo(ride, looksAt);
    this.beat = id;
    if (waits) await this.waits.wait(waits);
    for (const thing of things) {
      if (id !== "giant" && this.isToldEnough) return;
      await this.begins[thing](ride);
    }
    // Where nothing begins there is nothing to read, and nobody to wait for.
    if (typeof holds === "number") await (things.length > 0 ? this.quiet(ride, seconds ?? holds) : this.waits.wait(holds));
    if (rests && !this.isToldEnough) await this.waits.wait(rests);
  }
  /** What was asked, who answers, and a box that is still empty. */
  private async tell(ride: Ride): Promise<void> {
    await this.play(ride, "arrives", []);
    await this.play(ride, "asked", ["whistle"]);
    await this.play(ride, "answered", ["lamps"]);
    await this.play(ride, "friend", []);
    if (this.isToldEnough) return;
    await this.play(ride, "ownBox", ["offer"]);
    if (this.isToldEnough) return;
    ride.slip.takeOff(true);
    await this.play(ride, "so", ["so"]);
  }
  /** Something of the player's goes into the box that is still empty. If they would rather not, GM-9 does it. */
  private async offer(ride: Ride): Promise<void> {
    const { nextBox } = this;
    const { why, slip: words } = JOB_LINES["morning-box"];
    const { talk } = ride.services;
    const { hands, slip } = ride;
    nextBox!.open();
    hands.breathing = nextBox!.offers;
    slip.print(words, ["1"], false);
    void talk.say([["gm9", why]]);
    void talk.say([["gm9", words.what]], { givesWay: true, after: LEAVES_ALONE });
    let stirsAt: number = PATIENCE.stirs;
    for (let waited = 0; !nextBox!.isFilled; waited += 0.1) {
      await this.waits.wait(0.1);
      if (this.isToldEnough) return;
      if (waited >= stirsAt && !hands.held) {
        stirsAt += PATIENCE.again;
        for (const offer of nextBox!.offers) hands.stir(offer);
      }
      if (waited < PATIENCE.helps || hands.held) continue;
      waited = 0;
      stirsAt = PATIENCE.stirs;
      await talk.say(MORNING.shallI);
      if (this.isToldEnough) return;
      if (nextBox!.isFilled || hands.held) continue;
      this.hasGm9Done = true;
      hands.help({ do: "carry", grip: nextBox!.unlessTheyChoose, to: nextBox!.sockets[0]! });
    }
    // Whoever has done it already doesn't need to be told how.
    talk.forgetWhatGivesWay();
    hands.breathing = [];
    slip.tick(0);
  }
  /** It comes, and goes again. */
  private async visit(ride: Ride): Promise<void> {
    const { giant } = this.made;
    ride.services.audio.gateMusic(0, 1.5);
    this.view.lookAt(ride, giant.lookAt(ride, this.lookedAt));
    const visit = giant.play(ride);
    if (this.isToldEnough) void giant.skip(ride);
    await visit;
    ride.onLever = null;
    ride.borrowedLights[0].intensity = 0;
  }
  /** It has gone, and the sun is there. */
  private async goodMorning(ride: Ride): Promise<void> {
    ride.services.audio.gateMusic(1, 4);
    this.isToldEnough = false;
    await this.play(ride, "sun", ["cheer", "good morning"]);
    await this.play(ride, "helped", ride.services.save.data.helps ? ["card of the helped", "reply"] : ["reply"]);
    this.people!.isCardWanted = false;
    await this.play(ride, "board", ["board"]);
    const { count } = this.cards!;
    if (count > 0) await this.play(ride, "cards", ["cards"], secondsForCards(count, ride.camera.aspect < 1));
    await this.play(ride, "row", ["real"]);
    await this.play(ride, "question", ["question", "labels"]);
    await this.play(ride, "verdict", ["waiting"]);
    if (this.nextBox!.said === null) await this.play(ride, "verdict", ["you needn't say"]);
    this.nextBox!.stopAsking();
    if (this.nextBox!.said !== null) await this.play(ride, "said", ["said"]);
    this.view.lookAt(ride, null);
  }
  /** For so long, and for as long as somebody reads. */
  private async quiet({ hands, services: { talk } }: Ride, seconds: number): Promise<void> {
    for (let waited = 0; waited < seconds; waited += 0.1) {
      await this.waits.wait(0.1);
      if (hands.leaningTo || talk.busy) waited = Math.min(waited, seconds - 2);
    }
  }
  /** After the card everything is as it was left, and nobody large is there. The whistle is answered by one step, far away. */
  private async comeBack(ride: Ride): Promise<void> {
    const { audio } = ride.services;
    ride.slip.takeOff(false);
    this.brightGoal = 1;
    this.people!.lightAll();
    this.fillBox(ride);
    this.nextBox!.hangAsBefore();
    this.made.giant.hasBeen();
    this.isOpen = true;
    this.open(ride);
    this.isBoardWanted = this.areCardsWanted = true;
    ride.onWhistle = () => void this.waits.wait(1.6).then(() => audio.giantStep(0.15));
    const gone = new Promise<void>((done) => (ride.onLever = done));
    this.beat = "verdict";
    this.turnTo(ride, "box");
    void this.waits.wait(QUIET.ownBox).then(() => {
      this.beat = "arrives";
      this.view.lookAt(ride, null);
    });
    await Promise.race([this.quiet(ride, QUIET.visit), gone]);
    ride.onLever = ride.onWhistle = null;
  }
  dispose(): void {
    this.waits.leave();
    this.lamp.dispose();
    this.nextBox?.dispose();
    this.people?.dispose();
    this.forest?.dispose();
    this.made.giant.dispose();
  }
}

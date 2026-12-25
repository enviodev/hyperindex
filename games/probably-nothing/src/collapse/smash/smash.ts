import * as THREE from "three";
import type { GameAudio } from "../../engine/audio.ts";
import type { Gfx, Quality } from "../../engine/gfx.ts";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import type { Daylight, Gap } from "../../world/daylight.ts";
import type { ForestAllRound } from "../../world/forest-all-round.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Piece, Tunnel } from "../../world/tunnel.ts";
import { type Blow, type Flight, FLOOR, flightOf, leavesAt } from "./burst.ts";
import { GIANT, type PosedModel } from "./giant.ts";
import { movedBy, paced } from "./pace.ts";
import { Puffs } from "./puffs.ts";
import type { GiantPart, Hit, Move, Poses, SmashEntry, SoundId } from "./smashes.ts";
import { shadeAt, THE_GIANT } from "./the-giant.ts";
import { TOYS } from "./toys.ts";
import { type Going, isSwitchedOn, mostPieces, Tumble, type Tumbled } from "./tumble.ts";

const MAKES: { readonly [Part in GiantPart]: () => Promise<PosedModel<Poses[Part]>> } = { ...GIANT, ...THE_GIANT, ...TOYS };

export interface Stage {
  scene: THREE.Scene;
  audio: GameAudio;
  gfx: Pick<Gfx, "dip" | "fadeTo" | "reducedMotion">;
  /** Null in the room, where there are no halls to break. */
  railway: { tunnel: Pick<Tunnel, "falls" | "openings">; daylight: Pick<Daylight, "setOpenings" | "forestAllRound" | "shade" | "sunSide"> } | null;
}

/** Of the driver, from the middle of the line at the wagon. See `Cart.eye`. */
export const EYE = new THREE.Vector3(0, 1.72, 0.55);
/** Whoever has the card already sees the first half this many times as fast. */
export const HURRIES = 3;
/** Pieces whose way is worked out in one frame, as long as nothing has hit them yet. */
const PLANNED_AT_ONCE = 30;
/** More than this in one step is somebody moving the time about, and not to be heard. */
const LONGEST_STEP = 0.5;
/** Once the halls have gone the wood is there, and light from all of it instead of what came through a hole. */
const OPEN_AIR = { seconds: 0.7, light: 0.42 };
/** Seconds after the wall round it has gone that a hole goes too. */
const HOLE_GOES = 0.12;
/** For whoever wants no motion: how long each picture stands, and how long the view takes to go dark, and to come back. */
const STILL = { stands: 1.8, fade: 0.5, period: 2.8 };

/** What a volume and a pitch mean to each. */
const PLAYS: Record<SoundId, (audio: GameAudio, volume: number, pitch: number) => void> = {
  giantStep: (audio, volume) => audio.giantStep(volume),
  giantBreath: (audio, volume) => audio.giantBreath(volume),
  giantCreak: (audio, volume, pitch) => audio.giantCreak(1.6 / pitch, volume),
  stomp: (audio, volume, pitch) => audio.stomp(volume, pitch),
  roll: (audio, volume, pitch) => audio.roll(volume, pitch),
  tear: (audio, volume, pitch) => audio.tear(volume, pitch),
  tape: (audio, volume, pitch) => audio.tape(volume, pitch),
  humThroughWall: (audio, volume, pitch) => audio.humThroughWall(volume, pitch),
  beep: (audio, volume, pitch) => audio.beep(volume, pitch),
  bell: (audio, volume) => audio.bell(volume),
  boing: (audio, volume, pitch) => audio.boing(volume, pitch),
  clunk: (audio, volume) => audio.clunk(volume),
  creak: (audio, volume, pitch) => audio.creak(1 / pitch, volume),
  meow: (audio, volume, pitch) => audio.meow(volume, pitch),
  pop: (audio, volume, pitch) => audio.pop(pitch, volume),
  ratchet: (audio, volume) => audio.ratchet(volume),
  rattle: (audio, volume, pitch) => audio.rattle(Math.round(40 * volume), 1.6 / pitch, "wood"),
  ring: (audio) => audio.ring(),
  scrape: (audio, volume) => audio.scrape(volume),
  squeak: (audio, volume, pitch) => audio.squeak(pitch, volume),
  thump: (audio, volume) => audio.thump(volume),
  tock: (audio, volume, pitch) => audio.tock(Math.round(Math.log2(pitch) * 5), volume),
  toot: (audio, volume) => audio.toot(volume),
};

/** After some hits the halls still stand. */
const LEAVES_WALLS: ReadonlySet<Hit["how"]> = new Set<Hit["how"]>(["up", "bulge", "whipped"]);
const bringsAllDown = ({ blow, pieces }: { blow: Blow; pieces: ReadonlySet<Piece> | undefined }): boolean => !pieces && !LEAVES_WALLS.has(blow.how);

interface Part {
  id: GiantPart;
  model: PosedModel<string>;
  moves: readonly Move<GiantPart>[];
}

/** Plays an entry. All that it shows depends on the time and on nothing before it, so a page with a slider can show any of it. */
export class Smash {
  private readonly entry: SmashEntry;
  private readonly stage: Stage;
  private readonly parts: readonly Part[];
  private readonly puffs: Puffs;
  /** Where the wagon stood when it began. It doesn't move any more. */
  private middle: number | null = null;
  private since = 0;
  private readonly hook = new THREE.Vector3();
  private blows: readonly { blow: Blow; pieces: ReadonlySet<Piece> | undefined }[] = [];
  private readonly planned = new Map<number, { piece: Piece; matrix: THREE.Matrix4; flights: readonly Flight[] }>();
  private tumble: Tumble | null = null;
  /** How the thrown pieces go: into each other, or as `burst.ts` says. Settled when the halls burst, once and for all. */
  private tumbled: Tumbled | "notYet" | "never" = "notYet";
  /** The one that brings all down. */
  private bursts: Blow | null = null;
  private plansLeft = 0;
  private readonly moved = new THREE.Matrix4();
  private openings: readonly { gap: Gap; goes: number }[] = [];
  private isOpened = false;
  /** What the air was like before. */
  private before: { fog: THREE.Color; light: number } | null = null;
  private readonly forest: ForestAllRound | null;
  /** Where the sun was before. */
  private sunSide: number | null = null;

  /** Before the ride starts: everything is in the scene from then on, out of sight, so that nothing has to be made when it goes. */
  static async load(entry: SmashEntry, stage: Stage): Promise<Smash> {
    const make = async (id: GiantPart): Promise<Part> => ({ id, model: (await MAKES[id]()) as PosedModel<string>, moves: (entry.moves[id] ?? []) as readonly Move<GiantPart>[] });
    const [puffs, ...parts] = await Promise.all([Puffs.load(), ...entry.brings.map(make)]);
    return new Smash(entry, stage, parts, puffs);
  }
  private constructor(entry: SmashEntry, stage: Stage, parts: readonly Part[], puffs: Puffs) {
    [this.entry, this.stage, this.parts, this.puffs] = [entry, stage, parts, puffs];
    const { scene, railway } = stage;
    this.forest = railway && railway.daylight.forestAllRound();
    if (this.forest) scene.add(this.forest.object);
    for (const { model } of parts) {
      model.object.visible = false;
      scene.add(model.object);
    }
    scene.add(puffs.group);
  }

  /** All that it brings, whether or not that can be seen yet. */
  get objects(): readonly THREE.Object3D[] {
    return [...this.parts.map(({ model }) => model.object), this.puffs.group];
  }
  /** Somebody has had the first go: there may be a second. Whatever takes long to fetch is fetched now. */
  getReady(quality: Quality): void {
    if (this.tumble || !this.entry.tumbles || !this.stage.railway || !isSwitchedOn()) return;
    this.tumble = Tumble.start(mostPieces(quality, matchMedia("(pointer: coarse)").matches));
  }
  /** Whether thrown pieces knock into each other, or will. */
  get collides(): boolean {
    return this.tumbled === "notYet" ? !!this.tumble?.by(this.middle ?? NaN) : this.tumbled !== "never";
  }
  /** Every frame from the second wrong go on, before the tunnel's own. `since` is the machine's seconds, `wagonZ` where the wagon is in line space. */
  update(since: number, wagonZ: number): void {
    const before = this.since;
    this.since = since;
    if (since < this.entry.begins) return;
    if (this.middle === null) this.begin(wagonZ);
    const moment = this.momentAt(since);
    for (const part of this.parts) this.hold(part, moment);
    this.breakHalls(moment, wagonZ);
    this.puffs.show(this.entry.hits.flatMap(({ at, from, puffs = 0 }) => (puffs > 0 ? [{ at, from: this.onLine(from), puffs }] : [])), moment);
    if (since > before && since - before < LONGEST_STEP) this.happen(before, since);
  }
  private begin(wagonZ: number): void {
    this.middle = wagonZ;
    const { hits } = this.entry;
    this.blows = hits.flatMap(({ at, from, how, spreads = Infinity, within = Infinity, pieces }) => (pieces?.size === 0 ? [] : [{ blow: { at: paced(at, hits), from: this.onLine(from), how, spreads, within }, pieces }]));
    this.bursts = this.blows.find(bringsAllDown)?.blow ?? null;
    const { railway, scene } = this.stage;
    if (!railway) return;
    if (scene.fog) this.before = { fog: scene.fog.color.clone(), light: scene.environmentIntensity };
    this.sunSide = railway.daylight.sunSide;
    // From the first crack on, whatever can be seen past a wall is the wood.
    this.forest!.object.visible = true;
    this.forest!.placeAt(wagonZ, this.entry.above ?? 0);
    railway.tunnel.falls = this.whereItIs;
    // A hole is nothing without its wall.
    const all = this.blows.filter(bringsAllDown);
    this.openings = railway.tunnel.openings.map((gap) => ({ gap, goes: HOLE_GOES + Math.min(...all.map(({ blow }) => blow.at + Math.abs(gap.z - blow.from.z) / blow.spreads)) }));
  }
  private onLine([x, y, z]: readonly [number, number, number]): THREE.Vector3 {
    return new THREE.Vector3(x, y, this.middle! - z);
  }

  // ---- For whoever wants no motion ----

  private get isStill(): boolean {
    return this.stage.gfx.reducedMotion;
  }
  /** Which of the four pictures. The next one takes over in the dark. */
  private pictureAt(since: number): number {
    return clamp(Math.floor((since - this.entry.begins + STILL.fade) / STILL.period), 0, 3);
  }
  /** The second of the smash that is to be seen now. */
  momentAt(since: number): number {
    return this.isStill && since >= this.entry.begins ? this.entry.pictures[this.pictureAt(since)]! : since;
  }
  /** The second of the smash that is to be heard now: during a picture, everything from there up to the next one. */
  private heard(since: number): number {
    if (!this.isStill) return since;
    const { begins, pictures, over } = this.entry;
    const picture = this.pictureAt(since);
    const starts = begins + (picture === 0 ? 0 : picture * STILL.period - STILL.fade);
    const ends = picture === 3 ? this.ends : begins + (picture + 1) * STILL.period - STILL.fade;
    return lerp(picture === 0 ? begins : pictures[picture]!, pictures[picture + 1] ?? over, clamp((since - starts) / (ends - starts), 0, 1));
  }
  private get ends(): number {
    return this.isStill ? this.entry.begins + 3 * STILL.period + STILL.stands : this.entry.over;
  }

  // ---- What there is to see ----

  private hold({ id, model, moves }: Part, moment: number): void {
    const moved = movedBy(moves, moment, FIRST_POSE[id]);
    model.object.visible = moved !== null;
    if (!moved) return;
    const { place: { x, y, z, tilt, turn, lean }, from, to, share } = moved;
    model.object.position.set(x, y, this.middle! - z);
    model.object.rotation.set(tilt, turn, lean, "YZX");
    model.blend(from, to, share);
  }

  private breakHalls(moment: number, wagonZ: number): void {
    const { stage: { scene, railway }, entry: { hits, shade, sunSide }, before, forest, bursts } = this;
    if (!railway) return;
    const [first] = this.parts;
    if (first) first.model.carries.getWorldPosition(this.hook);
    const hasPlanned = this.plansLeft === Infinity;
    this.plansLeft = this.blows.length > 0 && paced(moment, hits) < this.blows[0]!.blow.at ? PLANNED_AT_ONCE : Infinity;
    const pieceSeconds = paced(moment, hits);
    if (bursts) this.letTumble(pieceSeconds, bursts.at, wagonZ, hasPlanned);
    const sinceBurst = bursts ? pieceSeconds - bursts.at : 0;
    railway.daylight.shade = shade ? shadeAt(moment, shade.from, shade.until) : 0;
    railway.daylight.sunSide = sinceBurst > 0 ? (sunSide ?? this.sunSide) : this.sunSide;
    const isOut = bursts ? smoothstep(HOLE_GOES, OPEN_AIR.seconds, sinceBurst) : 0;
    const holes = isOut === 1 ? [] : hits.flatMap(({ at, hole }) => (hole && moment > at ? [this.opened(hole, moment - at, sinceBurst > HOLE_GOES, 1 - isOut)] : []));
    const isOpened = holes.length > 0 || this.openings.some(({ goes }) => goes <= pieceSeconds);
    if (isOpened || this.isOpened) railway.daylight.setOpenings([...this.openings.filter(({ goes }) => goes > pieceSeconds).map(({ gap }) => gap), ...holes]);
    this.isOpened = isOpened;
    if (!before || !forest) return;
    scene.fog!.color.lerpColors(before.fog, forest.air, isOut);
    scene.environmentIntensity = lerp(before.light, OPEN_AIR.light * forest.brightness, isOut);
  }
  /** As soon as every piece has its way, the worker is asked for a better one. If it has none by the time that the halls burst, that was that. */
  private letTumble(now: number, bursts: number, wagonZ: number, hasPlanned: boolean): void {
    if (this.tumbled !== "notYet") return;
    if (now >= bursts) this.tumbled = this.tumble?.by(wagonZ) ?? "never";
    if (now >= bursts || !hasPlanned) return;
    const going = () => [...this.planned].map(([key, { piece, matrix, flights }]): Going => ({ key, piece, matrix, flight: flights.findLast(({ leaves }) => leaves >= bursts) ?? null }));
    this.tumble?.ask(going, bursts, this.middle!, this.eye, FLOOR);
  }
  /** It opens in its own time, from its middle, so that no light comes on at once. Without a wall round it, it goes the same way. */
  private opened({ gap, seconds }: NonNullable<Hit["hole"]>, since: number, hasNoWall: boolean, left: number): Gap {
    const share = smoothstep(0, seconds, since) * left;
    const z = this.middle! - gap.z;
    return { ...gap, hall: Math.floor(-z / HALL_LENGTH), z, width: gap.width * share, height: gap.height * share, ...(hasNoWall ? { hasNoWall } : {}) };
  }
  private readonly whereItIs = (matrix: THREE.Matrix4, piece: Piece, key: number): THREE.Matrix4 => {
    let planned = this.planned.get(key);
    if (!planned) {
      if (this.plansLeft <= 0) return matrix;
      this.plansLeft--;
      this.planned.set(key, (planned = { piece, matrix: matrix.clone(), flights: this.plan(matrix, piece, key) }));
    }
    const { flights } = planned;
    const now = paced(this.momentAt(this.since), this.entry.hits);
    if (typeof this.tumbled === "object" && this.tumbled.place(key, now - this.bursts!.at, this.moved)) return this.moved;
    for (let i = flights.length - 1; i >= 0; i--) {
      const flight = flights[i]!;
      if (now < flight.leaves) continue;
      flight.place(now - flight.leaves, this.moved);
      return this.moved;
    }
    return matrix;
  };
  /** Of the driver, in line space. */
  private get eye(): THREE.Vector3 {
    return EYE.clone().setZ(this.middle! + EYE.z);
  }
  /** One way for every hit that sends it off. Each starts from wherever the last one had taken it by then. */
  private plan(matrix: THREE.Matrix4, piece: Piece, key: number): readonly Flight[] {
    const flights: Flight[] = [];
    const { eye } = this;
    for (const { blow, pieces } of this.blows) {
      if (pieces && !pieces.has(piece)) continue;
      const last = flights.at(-1);
      // What has been taken along isn't there any more.
      if (last?.isTaken) break;
      const from = matrix.clone();
      last?.place(Math.max(0, blow.at - last.leaves), from);
      const leaves = leavesAt(from, blow);
      last?.place(Math.max(0, leaves - last.leaves), from);
      const flight = flightOf(from, piece, key, { ...blow, at: leaves, spreads: Infinity }, eye, this.hook);
      if (flight) flights.push(flight);
    }
    return flights;
  }

  /** What came, where it is by now. */
  partOf(id: GiantPart): PosedModel<string> {
    return this.parts.find((part) => part.id === id)!.model;
  }

  // ---- What happens once ----

  private happen(before: number, since: number): void {
    const { entry: { hits, sounds, begins }, stage: { audio, gfx } } = this;
    const [from, to] = [this.heard(Math.max(before, begins)), this.heard(since)];
    for (const { at, plays, volume = 1, pitch = 1 } of sounds) if (from < at && to >= at) PLAYS[plays](audio, volume, pitch);
    if (!this.isStill) {
      for (const { at, dip } of hits) if (dip && from < at && to >= at) gfx.dip(dip);
      return;
    }
    for (let picture = 1; picture <= 3; picture++) {
      const back = begins + picture * STILL.period - STILL.fade;
      if (before < back - STILL.fade && since >= back - STILL.fade) void gfx.fadeTo(0, STILL.fade);
      if (before < back && since >= back) void gfx.fadeTo(1, STILL.fade);
    }
  }

  /** What the driver turns to, in line space. Null: whatever the ending itself says. */
  get lookAt(): THREE.Vector3 | null {
    if (this.middle === null) return null;
    const moment = this.momentAt(this.since);
    const look = this.entry.looks.findLast(({ at }) => at <= moment);
    return look ? this.onLine(look.to) : null;
  }
  /** There is nothing left to see but the cloth. */
  get isOver(): boolean {
    return this.since >= this.ends;
  }
  dispose(): void {
    this.tumble?.dispose();
    for (const { model } of this.parts) model.dispose();
    this.puffs.dispose();
    this.forest?.dispose();
  }
}

const FIRST_POSE: { readonly [Part in GiantPart]: Poses[Part] } = {
  foot: "stands", rightHand: "flat", leftHand: "flat", rightHandInRoom: "flat", leftHandInRoom: "flat", head: "over",
  leg: "stands", hand: "flat", otherHand: "flat", roomHand: "flat", mendedHand: "whole", pigeon: "stands", ball: "round", magnet: "hangs", scoop: "level", eraser: "whole", crayon: "whole", removalBox: "open", pins: "stand",
};

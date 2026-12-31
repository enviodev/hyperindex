import * as THREE from "three";
import { loadTexture } from "./load-texture.ts";
import type { Gfx, Quality } from "../engine/gfx.ts";
import { drawnUniforms } from "../engine/raytrace-shaders.ts";
import { belongsOutside } from "../engine/raytrace-surface.ts";
import { approach, clamp, lerp, Random, smoothstep } from "../engine/math.ts";
import { type Beat, beatIn, BEATS, between, copied, type DaylightChapter, frozen, type Hour, type HourId, HOURS, lampLevel, lightWay, type Moment, momentAt, VIEWS } from "./daylight-hours.ts";
import { NEAR_HOLES, OUTSIDE_FRAGMENT, OUTSIDE_VERTEX, SHAFT_FRAGMENT, SHAFT_VERTEX, SUNLIGHT_FRAGMENT, SUNLIGHT_VERTEX } from "./daylight-shaders.ts";
import type { Cone } from "./chosen-pieces.ts";
import { ForestAllRound } from "./forest-all-round.ts";
import { ForestForeground } from "./forest-models.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import type { Opening } from "./hall-plan.ts";
import { line, lineUniforms } from "./line.ts";
import { HALF_HALL, landingOf } from "./sunbeams.ts";

export type { DaylightChapter, HourId } from "./daylight-hours.ts";

/** A hole that somebody can look out of: in a wall, in the roof, or in the wall the line ends at. That one faces them, at `z`. */
export type Gap = Omit<Opening, "side"> & {
  side: Opening["side"] | "ahead";
  /** Bars in it that throw a shadow: how many stand and how many lie. A big hole has one of each if this isn't said. */
  bars?: readonly [standing: number, lying: number];
  /** The roof round it is not flat, so what is behind the hole has to stay close to it, or it hangs out from under the roof. */
  isInTent?: true;
  /** There is no wall round it any more: it is only where light comes from. */
  hasNoWall?: true;
};
/** Where light lands. It is thrown back from there, in the colour of whatever is there. */
export interface Splash {
  /** Whether it is the floor. Otherwise it is a wall, and in both cases what comes back from there has its colour. */
  isFloor: boolean;
  /** Both in the world. */
  position: THREE.Vector3;
  normal: THREE.Vector3;
  /** Of the light. */
  color: THREE.Color;
  /** What arrives there, in lumens as three counts them: how bright the sun is, times the square metres that it lights. */
  power: number;
  /** In metres. */
  width: number;
  length: number;
}
const barsOf = ({ bars, width, height }: Gap) => bars ?? (width * height > 2 ? [1, 1] : [0, 0]);
type Seen = Pick<Gfx, "quality" | "reducedMotion" | "outside">;
/** Metres that the light of the wood gets into a hole which the sun misses. */
const AT_THE_EDGE = 0.3;
/** How sharp the wood is once somebody has begun to look at it. */
const LOOKS_OUT = 0.4;
/** What the shaders call them. */
const sideInShader = (side: Gap["side"]) => (side === "ahead" ? 2 : side);

interface Tier {
  /** Texels of the sun's shadow, along the line and across it. Null has light that lands without one. */
  shadow: readonly [number, number] | null;
  /** Places looked at along the way through a shaft. */
  steps: number;
}
const TIERS: Record<Quality, Tier> = {
  low: { shadow: null, steps: 8 },
  medium: { shadow: [2048, 512], steps: 9 },
  high: { shadow: [4096, 1024], steps: 16 },
};

const MOST_SHAFTS = 96;
const MOST_PANELS = 96;
/** How much of the usual room there is round a hole in a tent. */
const IN_TENT = 0.28;
/** Metres of line that can be seen, behind the cart and ahead of it. */
const BEHIND = 2 * HALL_LENGTH;
const AHEAD = 7.5 * HALL_LENGTH;
/** The sun may lag behind the line this much in a bend, in radians, before it is taken along. */
const SLACK = 0.26;
/** And how much of that has shadows in its light. Further off nobody can tell, and the nearer ones are twice as sharp for it. */
const SHADED_BEHIND = HALL_LENGTH;
const SHADED_AHEAD = 3.5 * HALL_LENGTH;
/** Metres from a hole that still count as in it. */
const NEAR_WALL = 0.8;
/** Metres between the places where the line is measured for the shadow. */
const SHADOW_STEP = 6;
/** The air between the walls of a hall, and a little more: how far to each side, from where, and up to where. */
const HALL_AIR = { half: 4.6, low: -0.4, high: 5.2 };
/** While the wagon goes no further than so many metres, and the sun turns no further than this, the same things stand between the two. */
const SUN_KEEPS = { moved: HALL_LENGTH / 4, turned: THREE.MathUtils.degToRad(2) };
/** What the holes let in, for whatever wants to be lit by it. The dust does. */
export const daylightUniforms = {
  ...lineUniforms,
  /** What the leaves outside leave of the sun, and how long they have been moving. */
  uLeafShadow: picture(),
  uLeafTime: { value: 0 },
  /** The way to the sun in the world, for whatever stands before it, and what is far off in the wood fades into. */
  uSunFrom: { value: new THREE.Vector3(0, 1, 0) },
  uForestAir: { value: new THREE.Color() },
  uSunShadow: picture(),
  uSunMatrix: { value: new THREE.Matrix4() },
  uHasSunShadow: { value: 0 },
  uHoleCount: { value: 0 },
  /** The middle of each hole, and how far its light goes: 0 where there is none. */
  uHoles: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector4()) },
  /** Half its width, half its height, its side, and 0 where only the sky shines in. For the sun it is 1, and one more for each bar that stands in the hole and eight for each that lies. */
  uHoleSizes: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector4()) },
  uHoleWays: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
  uHoleLights: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
};

/** The layers of the wood from the back to the front: small and soft for whoever passes, and in all their detail for whoever looks out. */
const LAYERS = ["far", "trunks", "under"] as const;
type Layer = (typeof LAYERS)[number];
type PictureId = Layer | `${Layer}-sharp` | "leaf-shadow";
const pictures = new Map<PictureId, Promise<THREE.Texture>>();
function loadPicture(id: PictureId): Promise<THREE.Texture> {
  let picture = pictures.get(id);
  if (!picture) {
    picture = loadTexture(`./assets/daylight/${id}.webp`).then((texture) => {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = id === "leaf-shadow" ? THREE.RepeatWrapping : id.startsWith("under") ? THREE.ClampToEdgeWrapping : THREE.MirroredRepeatWrapping;
      texture.anisotropy = 4;
      return texture;
    });
    pictures.set(id, picture);
    // The line may be back the next time that somebody asks.
    picture.catch(() => pictures.delete(id));
  }
  return picture;
}

/** Billows that repeat, for dust that hangs in the air. */
function noiseTexture(): THREE.Data3DTexture {
  const side = 32;
  const random = new Random("dust in the air");
  const texture = new THREE.Data3DTexture(Uint8Array.from({ length: side ** 3 }, () => random.next() * 255), side, side, side);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

interface Shaft {
  hole: THREE.Vector4;
  size: THREE.Vector4;
  way: THREE.Vector3;
  light: THREE.Vector3;
}
/** One shape for every hole that light comes in through. */
class Shafts {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly holes = perInstance(4);
  private readonly sizes = perInstance(4);
  private readonly ways = perInstance(3);
  private readonly lights = perInstance(3);
  private count = 0;
  constructor(shape: THREE.BufferGeometry, material: THREE.ShaderMaterialParameters, renderOrder: number) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = shape.index;
    geometry.setAttribute("position", shape.getAttribute("position"));
    geometry.setAttribute("aHole", this.holes).setAttribute("aSize", this.sizes).setAttribute("aWay", this.ways).setAttribute("aLight", this.lights);
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending, ...material }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.userData["unbent"] = true;
  }
  begin(): void {
    this.count = 0;
  }
  add({ hole, size, way, light }: Shaft): void {
    if (this.count === MOST_SHAFTS) return;
    this.holes.setXYZW(this.count, hole.x, hole.y, hole.z, hole.w);
    this.sizes.setXYZW(this.count, size.x, size.y, size.z, size.w);
    this.ways.setXYZ(this.count, way.x, way.y, way.z);
    this.lights.setXYZ(this.count, light.x, light.y, light.z);
    this.count++;
  }
  end(): void {
    this.mesh.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    for (const attribute of [this.holes, this.sizes, this.ways, this.lights]) attribute.needsUpdate = true;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
const perInstance = (size: number, count = MOST_SHAFTS) => new THREE.InstancedBufferAttribute(new Float32Array(count * size), size).setUsage(THREE.DynamicDrawUsage);

const MOST_SPLASHES = 8;
/** The sun on a thing, for each of it in the air. A shaft that is as bright as what it lands on is fog. */
const SUN_ON_THINGS = 0.95;
/** In square metres. A hole that is larger than this counts as one of this size for what the light in it does to the air and the room. */
const ROOMY = 5;
/** Green gold, which creeps round the edges of a hole and into the halls that the sun doesn't find. */
const FROM_THE_WOOD = { color: new THREE.Color("#dbe58c"), spill: 0.55, thrown: 9 };
/** What the clouds of an hour take of the sun at most as they drift by, and what one takes that stands before it for a beat. The larger of the two counts. */
const TAKES = { drift: 0.4, cover: 0.75 };
/** How far that shows in what is outside. */
const DIMMED = 0.45;
/** Seconds that the sun takes to get to its next beat. A cloud is felt before it is noticed. */
const TURNS = { usual: 6, still: 10 };
/** Metres that the wagon goes before anybody asks again which holes are near. */
const HOLES_CHANGE = 0.25;
/** What a giant takes of it that stands before the sun. The sky is still there on all sides of it. */
const SHADED = { sun: 0.88, sky: 0.45 };
/**
 * The light of the world outside: a wood that stands close behind every hole in the
 * walls, and the sun or the moon that shines in through them, onto the floor, the shelves and the dust.
 */
export class Daylight {
  /** 0 at the start of the ride and 1 at its end, for the lamp far off that goes dim on the way. */
  along = 0;
  /** Lights nothing by itself: a patch has the shape of its hole, and this only knows what stands in the way. */
  readonly sun = new THREE.DirectionalLight("#fff", 0);
  /** Where the sun stands, in degrees to the right of straight ahead, for a window that its hour has it miss. */
  sunSide: number | null = null;
  /** 0 to 1: how much of the light something enormous stands in. */
  shade = 0;
  /** Whatever isn't in here throws no shadow in the sun that anybody sees. Null where nobody has said yet, or the sun has no shadows. It moves by steps, so whoever chooses by it seldom has to choose again. */
  shadedBy: Cone | null = null;
  private readonly reaches: Cone = { from: new THREE.Vector3(), way: new THREE.Vector3(0, -1, 0), half: Math.PI, reach: 0 };
  /** Where the wagon was when that was said. */
  private reachedFrom = NaN;
  private readonly fill = new THREE.HemisphereLight("#fff", "#fff", 0);
  private readonly noise = noiseTexture();
  private readonly shaftUniforms = { ...daylightUniforms, ...drawnUniforms, uNoise: { value: this.noise }, uTime: { value: 0 }, uHaze: { value: 1 }, uNear: { value: 1 }, uEye: { value: new THREE.Vector3() } };
  private readonly sunlightUniforms = { ...daylightUniforms, ...drawnUniforms, uSunlight: { value: new THREE.Color() }, uSpill: { value: new THREE.Color() }, uOffSurface: { value: 0.05 } };
  private readonly viewUniforms = {
    ...lineUniforms,
    ...{ uFar: picture(), uTrunks: picture(), uUnder: picture(), uFarSharp: picture(), uTrunksSharp: picture(), uUnderSharp: picture(), uSharpness: { value: 0 }, uHouseLamp: { value: 0 }, uTint: { value: new THREE.Color() } },
    ...{ uContrast: { value: 1 }, uColor: { value: 1 }, uGlow: { value: 0 }, uGain: { value: new THREE.Color() }, uGlowColor: { value: new THREE.Color() } },
    ...{ uSunWay: { value: sunWay }, uTime: daylightUniforms.uLeafTime, uSunFrom: daylightUniforms.uSunFrom, uForestAir: daylightUniforms.uForestAir, uLeafShadow: daylightUniforms.uLeafShadow },
  };
  private readonly outside = panels(this.viewUniforms);
  private readonly shafts: Shafts;
  private readonly shaftsAroundEye: Shafts;
  private readonly sunlight: Shafts;
  /** Where the light lands near the cart, the strongest first. New each frame, and the objects in it are used again. */
  readonly splashes: Splash[] = [];
  private readonly spareSplashes: Splash[] = Array.from({ length: MOST_SPLASHES * 2 }, () => ({ isFloor: false, position: new THREE.Vector3(), normal: new THREE.Vector3(), color: new THREE.Color(), power: 0, width: 0, length: 0 }));
  private readonly sunny: Gap[] = [];
  /** Each hole near the cart keeps its place for as long as it is near, or the motes in its beam would jump into another. */
  private readonly lit: (Gap | null)[] = Array.from({ length: NEAR_HOLES }, () => null);
  private rooms: readonly THREE.Box3[] = [];
  /** There is no line, only `rooms`. */
  private staysInside = false;
  private readonly gfx: Seen;
  private readonly showsWood: boolean;
  /** What stands right behind the holes, once it is there. */
  private forest: ForestForeground | null = null;
  private scene: THREE.Scene | null = null;
  private isDisposed = false;
  private asksForDetail = false;
  private openings: readonly Gap[] = [];
  private time: DaylightChapter | HourId = "genesis";
  /** The hour as it is told, and as it is once clouds and giants have taken what they take. That is never told on, or it would be taken twice. */
  private readonly clear: Moment = momentAt(HOURS.afternoon);
  private readonly now: Moment = momentAt(HOURS.afternoon);
  /** Where the light is going, what it was like when it set out, how far it has got, and how much of the way it does in a second. */
  private beat: Beat = { hall: 0, hour: "afternoon", cover: 0 };
  private before: Pick<Beat, "cover"> & { hour: Hour } = { hour: HOURS.afternoon, cover: 0 };
  private arrived = 1;
  private arriving = 0;
  /** Of the cloud that stands before the sun. */
  private cover = 0;
  /** Nobody has seen the light of this time yet, so it needn't get there from anywhere. */
  private isFresh = true;
  /** The holes that are near enough to matter, the nearest to the cart first, and where the cart was when that was asked. */
  private visible: Gap[] = [];
  private soughtAt = NaN;
  private tier: Tier | null = null;
  private lag = 0;
  private lastHeading: number | null = null;

  static async load(gfx: Seen, time: DaylightChapter | HourId, showsWood = true): Promise<Daylight> {
    const daylight = new Daylight(gfx, showsWood);
    await Promise.all([daylight.loadPictures(), showsWood && daylight.plantForest()]);
    daylight.setTime(time);
    return daylight;
  }
  /**
   * For a room by itself, with no line through it and nothing bent: the same wood, sun, shafts and splashes
   * through its holes. `room` is the inside of its walls, from the height that the light lands at. It is in the scene once this is done. Each frame wants
   * `update(dt, 0, camera)`, and a `Dust` with its `room` set shows what floats in the light. Where nobody can look out
   * of a hole, `showsWood` saves the pictures of what is behind it. What stands close outside comes a little later.
   */
  static async forWindow(gfx: Seen, scene: THREE.Scene, holes: readonly Omit<Gap, "hall">[], time: DaylightChapter | HourId, room: THREE.Box3, { showsWood = true } = {}): Promise<Daylight> {
    const daylight = new Daylight(gfx, showsWood);
    await daylight.loadPictures();
    daylight.setTime(time);
    daylight.staysInside = true;
    daylight.shaftUniforms.uNear.value = 0.08;
    // Things in a room are smaller than on the line.
    daylight.sunlightUniforms.uOffSurface.value = 0.015;
    daylight.setOpenings(holes.map((hole) => ({ hall: 0, ...hole })), [room]);
    daylight.addTo(scene);
    daylight.update(0, 0, new THREE.Object3D());
    // Without it the pictures are still there.
    if (showsWood) void daylight.plantForest().catch(() => undefined);
    return daylight;
  }
  private constructor(gfx: Seen, showsWood: boolean) {
    this.gfx = gfx;
    this.showsWood = showsWood;
    const shape = new THREE.BoxGeometry(1, 1, 1, 1, 1, 4);
    const shaft = { vertexShader: SHAFT_VERTEX, fragmentShader: SHAFT_FRAGMENT, uniforms: this.shaftUniforms };
    this.shafts = new Shafts(shape, { ...shaft, defines: {} }, 20);
    this.shaftsAroundEye = new Shafts(shape, { ...shaft, defines: { EYE_INSIDE: "" }, depthTest: false }, 21);
    // From behind, so that it is there when the eye is in it, and only where something stands before its far side.
    this.sunlight = new Shafts(shape, { vertexShader: SUNLIGHT_VERTEX, fragmentShader: SUNLIGHT_FRAGMENT, uniforms: this.sunlightUniforms, side: THREE.BackSide, depthFunc: THREE.GreaterDepth, defines: {}, blending: THREE.CustomBlending, blendSrc: THREE.DstAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor }, -1);
    this.sun.userData["unbent"] = true;
    // Before anything is compiled: the shafts can't be without it.
    this.useTier(TIERS[gfx.quality]);
  }

  private async loadPictures(): Promise<void> {
    const { viewUniforms: uniforms } = this;
    const [shadow, far, trunks, under] = await Promise.all([loadPicture("leaf-shadow"), ...(this.showsWood ? LAYERS.map(loadPicture) : [])]);
    daylightUniforms.uLeafShadow.value = shadow!;
    if (!far || !trunks || !under) return;
    // The soft ones stand in for the others until somebody has looked out.
    uniforms.uFar.value = uniforms.uFarSharp.value = far;
    uniforms.uTrunks.value = uniforms.uTrunksSharp.value = trunks;
    uniforms.uUnder.value = uniforms.uUnderSharp.value = under;
  }
  private async loadDetail(): Promise<void> {
    this.asksForDetail = true;
    const { uFarSharp, uTrunksSharp, uUnderSharp } = this.viewUniforms;
    try {
      const [far, trunks, under] = await Promise.all(LAYERS.map((layer) => loadPicture(`${layer}-sharp`)));
      uFarSharp.value = far!;
      uTrunksSharp.value = trunks!;
      uUnderSharp.value = under!;
    } catch {
      this.asksForDetail = false;
    }
  }
  private async plantForest(): Promise<void> {
    const forest = await ForestForeground.load(this.gfx);
    if (this.isDisposed) return forest.dispose();
    this.forest = forest;
    forest.setHoles(plantable(this.openings));
    this.scene?.add(forest.group);
  }

  /** What time it is: a chapter's own, which goes on from hall to hall with its story, or one that stays. It takes `seconds` to get there. */
  setTime(time: DaylightChapter | HourId, seconds = 0): void {
    this.time = time;
    this.isFresh = seconds === 0;
    if (seconds > 0) this.setOut(this.beatAt(0), seconds);
  }
  private beatAt(z: number): Beat {
    return isChapter(this.time) ? beatIn(this.time, Math.floor(-z / HALL_LENGTH)) : { hall: 0, hour: this.time, cover: 0 };
  }
  private setOut(beat: Beat, seconds: number): void {
    this.before = { hour: frozen(this.clear), cover: this.cover };
    this.beat = beat;
    [this.arrived, this.arriving] = [0, 1 / seconds];
  }
  /**
   * Every hole in the walls. Cheap to call again whenever some of them change. `rooms` are where the line runs through
   * something wider or higher than a hall: the insides of their walls, in line space.
   */
  setOpenings(openings: readonly Gap[], rooms: readonly THREE.Box3[] = []): void {
    this.openings = openings;
    this.soughtAt = this.reachedFrom = NaN;
    this.rooms = rooms;
    this.forest?.setHoles(plantable(openings));
  }

  /** For halls that were built again, with their holes elsewhere. Whatever else has been cut stays. */
  moveOpenings(from: readonly Gap[], to: readonly Gap[]): void {
    const gone = new Set(from);
    this.setOpenings([...to, ...this.openings.filter((gap) => !gone.has(gap))], this.rooms);
  }

  /** The hole that a place on a wall is in, if there is one: both in line space. */
  gapAt({ x, y, z }: THREE.Vector3): Gap | null {
    const isIn = ({ side, x: across, y: up, z: at, width, height }: Gap) =>
      side === "ahead" ? Math.abs(z - at) < NEAR_WALL && Math.abs(x - across) < width / 2 && Math.abs(y - up) < height / 2
      : side === 0 ? Math.abs(y - up) < NEAR_WALL && Math.abs(z - at) < width / 2 && Math.abs(x - across) < height / 2
      : Math.abs(x - across) < NEAR_WALL && Math.abs(z - at) < width / 2 && Math.abs(y - up) < height / 2;
    return this.openings.find(isIn) ?? null;
  }

  addTo(scene: THREE.Scene): void {
    scene.add(this.sun, this.sun.target, this.fill, this.outside, this.shafts.mesh, this.shaftsAroundEye.mesh, this.sunlight.mesh);
    if (this.forest) scene.add(this.forest.group);
    this.scene = scene;
  }

  /** `camera` is where the driver's eyes are in line space. Before anything is drawn, and after the cart has moved. */
  update(dt: number, z: number, camera: THREE.Object3D): void {
    this.useTier(TIERS[this.gfx.quality]);
    const { shaftUniforms, fill } = this;
    shaftUniforms.uEye.value.copy(camera.position);
    if (!this.gfx.reducedMotion) {
      shaftUniforms.uTime.value += dt;
      daylightUniforms.uLeafTime.value += dt;
    }
    this.tellTime(dt, z);
    const { now } = this;
    // The clouds take their time, and the sun is out for most of it.
    const time = shaftUniforms.uTime.value;
    const drift = this.gfx.reducedMotion ? 0 : now.clouds * smoothstep(0.1, 0.9, Math.sin(time * 0.23) * 0.7 + Math.sin(time * 0.141 + 2) * 0.5);
    const taken = Math.max(TAKES.drift * drift, TAKES.cover * this.cover);
    now.power *= (1 - taken) * (1 - SHADED.sun * this.shade);
    now.skyPower *= 1 - SHADED.sky * this.shade;
    now.fill *= 1 - SHADED.sky * this.shade;
    // What is outside gets darker with it.
    now.tint.multiplyScalar(1 - DIMMED * taken);
    // Whoever looks out looks past the dust.
    const { outside } = this.gfx;
    shaftUniforms.uHaze.value = now.haze * (1 - 0.5 * outside);
    this.viewUniforms.uSharpness.value = outside;
    if (this.showsWood && outside > LOOKS_OUT && !this.asksForDetail) void this.loadDetail();
    // A room by itself is small, and its window is all of its light already.
    this.sunlightUniforms.uSunlight.value.copy(now.sun).multiplyScalar((now.power * (this.staysInside ? 1 : SUN_ON_THINGS)) / Math.PI);
    this.sunlightUniforms.uSpill.value.copy(now.tint).multiply(this.viewUniforms.uGain.value).multiply(FROM_THE_WOOD.color).multiplyScalar(FROM_THE_WOOD.spill);
    fill.color.copy(now.sky);
    fill.groundColor.copy(now.sun).lerp(WARM, 0.5);
    // A room by itself is lit by what lands in it, or it looks flat.
    fill.intensity = this.staysInside ? now.fill * 0.15 : now.fill;

    this.turnSun(dt, z);
    this.showOutside(z);
    this.shine(z, camera.position);
    if (this.tier!.shadow) {
      this.fitShadow(z);
      this.seekShade(z);
    } else this.shadedBy = null;
    const { map, matrix } = this.sun.shadow;
    this.forest?.update(dt, z, { moment: now, sunWay, ...(this.tier!.shadow && map ? { shadow: { map: map.depthTexture ?? null, matrix } } : {}) });
  }

  private tellTime(dt: number, z: number): void {
    const { now, viewUniforms: uniforms } = this;
    this.arrived = Math.min(1, this.arrived + this.arriving * dt);
    const next = this.beatAt(z);
    if (this.isFresh) [this.beat, this.arrived, this.isFresh] = [next, 1, false];
    // One that comes too soon waits until the light has got where it was going, however many halls go by.
    else if (this.arrived === 1 && (next.hour !== this.beat.hour || next.cover !== this.beat.cover)) this.setOut(next, this.gfx.reducedMotion ? TURNS.still : TURNS.usual);
    const { before, beat } = this, isThere = this.arrived === 1, goal = HOURS[beat.hour], way = smoothstep(0, 1, this.arrived);
    this.cover = isThere ? beat.cover : lerp(before.cover, beat.cover, way);
    copied(between(isThere ? goal : before.hour, goal, way, this.clear), now);

    const [from, to] = [VIEWS[now.views[0]], VIEWS[now.views[1]]];
    uniforms.uGain.value.lerpColors(from.gain, to.gain, now.mix);
    uniforms.uGlowColor.value.lerpColors(from.glowColor, to.glowColor, now.mix);
    uniforms.uGlow.value = lerp(from.glow, to.glow, now.mix);
    uniforms.uContrast.value = lerp(from.contrast, to.contrast, now.mix);
    uniforms.uColor.value = lerp(from.color, to.color, now.mix);
    uniforms.uHouseLamp.value = now.houseLamp * (isChapter(this.time) ? lampLevel(this.time, clamp(this.along, 0, 1)) : 1);
    airOf(daylightUniforms.uForestAir.value, uniforms.uGain.value, now.tint, uniforms.uContrast.value);
  }

  /**
   * Under a bed the line turns further than any sun does. So the sun goes along with it, and lags a
   * little in the bends: the light on the floor swings, and still comes in from the same side.
   */
  private turnSun(dt: number, z: number): void {
    const { turn } = line.at(z - 6, spot);
    const ahead = scratch.set(0, 0, -1).applyQuaternion(turn);
    const heading = Math.atan2(ahead.x, -ahead.z);
    const turned = this.lastHeading === null ? 0 : Math.atan2(Math.sin(heading - this.lastHeading), Math.cos(heading - this.lastHeading));
    this.lastHeading = heading;
    this.lag = approach(SLACK * Math.tanh((this.lag - turned) / SLACK), 0, 0.12, dt);
    lightWay({ side: (this.sunSide ?? this.now.side) + THREE.MathUtils.radToDeg(this.lag), height: this.now.height }, sunWay).applyQuaternion(turn);
    daylightUniforms.uSunFrom.value.copy(sunWay).negate();
  }

  /** The wood stands behind every hole. */
  private showOutside(z: number): void {
    this.viewUniforms.uTint.value.copy(this.now.tint);
    const { geometry } = this.outside;
    const [holes, sizes] = [geometry.getAttribute("aHole"), geometry.getAttribute("aSize")];
    let count = 0;
    for (const { side, x, y, z: at, width, height, isInTent, hasNoWall } of this.openings) {
      if (hasNoWall || at > z + BEHIND || at < z - AHEAD || count === MOST_PANELS) continue;
      holes.setXYZW(count, x, y, at, sideInShader(side));
      sizes.setXYZ(count++, width / 2, height / 2, isInTent ? IN_TENT : 1);
    }
    holes.needsUpdate = sizes.needsUpdate = true;
    geometry.instanceCount = count;
    this.outside.visible = this.showsWood && count > 0;
  }

  private seekHoles(z: number): void {
    this.soughtAt = z;
    this.visible = this.openings.filter((hole) => hole.z < z + 9 && hole.z > z - AHEAD).sort((a, b) => Math.abs(a.z - z + 5) - Math.abs(b.z - z + 5));
    // The dust gets the first few: those around the cart, and rather ahead of it than behind.
    const near = this.visible.filter((gap) => gap.z <= z + 5 && gap.z >= z - 24).slice(0, NEAR_HOLES);
    for (const [i, gap] of this.lit.entries()) if (gap && !near.includes(gap)) this.lit[i] = null;
    for (const gap of near) if (!this.lit.includes(gap)) this.lit[this.lit.indexOf(null)] = gap;
  }
  /** Works out where the light of every hole goes. */
  private shine(z: number, eye: THREE.Vector3): void {
    const { now, shafts, shaftsAroundEye, sunlight } = this;
    const all = [shafts, shaftsAroundEye, sunlight];
    this.sunny.length = this.splashes.length = 0;
    for (const each of all) each.begin();
    if (!(Math.abs(z - this.soughtAt) < HOLES_CHANGE)) this.seekHoles(z);
    for (const gap of this.visible) {
      const { side, x, y, z: at, width, height } = gap;
      const { hole, size, way, light } = shaft;
      way.copy(sunWay).applyQuaternion(line.at(at, spot).turn.invert());
      const isSun = (side === "ahead" ? way.z : side === 0 ? -way.y : -side * way.x) > 0.12;
      if (!isSun) way.fromArray(SKY_WAYS[side]).normalize();
      const room = this.rooms.find((box) => at <= box.max.z + 1 && at >= box.min.z - 1);
      const down = (y + (side === 0 ? 0 : height / 2)) / -way.y;
      const reach = side === 0 || side === "ahead" ? down : Math.min(down, (2 * Math.abs(x) - 0.15) / Math.abs(way.x));
      if (isSun) {
        this.sunny.push(gap);
        this.splash(gap, way, room);
      } else this.glimmer(gap);
      hole.set(x, y, at, isSun ? reach : reach * 0.8);
      const [standing, lying] = barsOf(gap);
      size.set(width / 2, height / 2, sideInShader(side), isSun ? 1 + standing + 8 * lying : 0);
      if (isSun) light.set(now.sun.r, now.sun.g, now.sun.b).multiplyScalar(now.power * 0.38);
      else light.set(now.sky.r, now.sky.g, now.sky.b).multiplyScalar(now.skyPower * 0.6);
      // Where a whole roof is missing there would be light in all of the air, and nothing else to see.
      light.multiplyScalar(Math.min(1, ROOMY / (width * height)));
      if (isInside(shaft, eye)) shaftsAroundEye.add(shaft);
      else shafts.add(shaft);
      // Where the sun doesn't come in there is still the light of the wood, on the edges of the hole.
      if (!isSun) hole.w = AT_THE_EDGE;
      sunlight.add(shaft);
      if (!isSun) hole.w = reach * 0.8;
      const place = this.lit.indexOf(gap);
      if (place < 0) continue;
      daylightUniforms.uHoles.value[place]!.copy(hole);
      daylightUniforms.uHoleSizes.value[place]!.copy(size);
      daylightUniforms.uHoleWays.value[place]!.copy(way);
      daylightUniforms.uHoleLights.value[place]!.copy(light);
    }
    // One without a hole has no way for the light to go.
    for (const [i, gap] of this.lit.entries()) if (!gap) daylightUniforms.uHoles.value[i]!.w = 0;
    daylightUniforms.uHoleCount.value = this.lit.findLastIndex((gap) => gap !== null) + 1;
    for (const each of all) each.end();
    this.splashes.sort((a, b) => b.power - a.power);
  }
  /** What is hit first by the light from the middle of a hole: the floor, or a wall. */
  private splash({ side, x, y, z, width, height }: Gap, way: THREE.Vector3, room: THREE.Box3 | undefined): void {
    const splash = this.spareSplashes[this.splashes.length];
    if (!splash) return;
    const wall = room ? (way.x > 0 ? room.max.x : -room.min.x) : HALF_HALL;
    const { at, isFloor } = landingOf({ x, y, z }, way, { low: room?.min.y ?? 0, wall });
    const { position, normal, color } = splash;
    position.copy(at);
    splash.isFloor = isFloor;
    normal.set(isFloor ? 0 : -Math.sign(way.x), isFloor ? 1 : 0, 0).applyQuaternion(line.at(position.z, spot).turn);
    line.toWorld(position, position);
    color.copy(this.now.sun);
    const through = Math.abs(side === "ahead" ? way.z : side === 0 ? way.y : way.x);
    splash.power = this.now.power * Math.min(ROOMY, width * height) * through;
    splash.width = width;
    splash.length = (height * through) / Math.abs(isFloor ? way.y : way.x);
    this.splashes.push(splash);
  }

  /** A hole that the sun doesn't find lights the hall next to it, too, with what comes through the leaves. */
  private glimmer({ side, x, y, z, width, height }: Gap): void {
    const splash = this.spareSplashes[this.splashes.length];
    if (!splash || side === 0) return;
    const { position, normal, color } = splash;
    position.set(x, y, z);
    normal.set(side === "ahead" ? 0 : -side, 0, side === "ahead" ? 1 : 0).applyQuaternion(line.at(z, spot).turn);
    line.toWorld(position, position);
    color.copy(this.now.sky).multiply(FROM_THE_WOOD.color);
    Object.assign(splash, { isFloor: false, power: FROM_THE_WOOD.thrown * this.now.skyPower * Math.min(ROOMY, width * height), width, length: height });
    this.splashes.push(splash);
  }

  /** Tells the corners of the air between two places on the line, in the world, and how many metres of it are above each. */
  private eachCorner(start: number, end: number, tell: (corner: THREE.Vector3, above: number) => void): void {
    for (let at = start; ; at = Math.max(end, at - SHADOW_STEP)) {
      const room = this.rooms.find((box) => at <= box.max.z + SHADOW_STEP && at >= box.min.z - SHADOW_STEP);
      const [left, right, high] = room ? [room.min.x - 0.9, room.max.x + 0.9, room.max.y + 0.4] : [-HALL_AIR.half, HALL_AIR.half, HALL_AIR.high];
      for (const x of [left, right]) for (const y of [HALL_AIR.low, high]) tell(line.toWorld(scratch.set(x, y, at), corner), high - y);
      if (at === end) break;
    }
  }
  /** Finds the ball round everything that can stand between the sun and the part of the line where its shadows are seen. */
  private seekShade(z: number): void {
    const { reaches } = this;
    this.shadedBy = this.staysInside ? null : reaches;
    if (Math.abs(z - this.reachedFrom) < SUN_KEEPS.moved && reaches.way.angleTo(sunWay) < SUN_KEEPS.turned) return;
    this.reachedFrom = z;
    reaches.way.copy(sunWay);
    const start = z + SHADED_BEHIND + SUN_KEEPS.moved, end = z - SHADED_AHEAD - SUN_KEEPS.moved;
    bounds.makeEmpty();
    // From the floor back to the sun, up to where there is no hall any more.
    const eachPlace = (tell: (at: THREE.Vector3) => void) => this.eachCorner(start, end, (at, above) => {
      tell(at);
      if (above > 0) tell(at.addScaledVector(sunWay, above / Math.min(-0.2, sunWay.y)));
    });
    eachPlace((at) => bounds.expandByPoint(at));
    const middle = bounds.getCenter(reaches.from);
    let most = 0;
    eachPlace((at) => void (most = Math.max(most, at.distanceTo(middle))));
    reaches.reach = most;
  }

  private isShadowDue = false;
  /** One shadow map, long and narrow, over the line around the cart. */
  private fitShadow(z: number): void {
    const { shadow, target } = this.sun;
    const [first] = this.rooms;
    const [start, end] = this.staysInside && first ? [first.max.z, first.min.z] : [z + SHADED_BEHIND, z - SHADED_AHEAD];
    const from = line.toWorld(scratch.set(0, 2, start), new THREE.Vector3());
    const chord = line.toWorld(scratch.set(0, 2, end), new THREE.Vector3()).sub(from);
    toLight.lookAt(ORIGIN, sunWay, chord.cross(sunWay).normalize());
    fromLight.copy(toLight).transpose();
    bounds.makeEmpty();
    this.eachCorner(start, end, (at) => bounds.expandByPoint(at.applyMatrix4(fromLight)));
    // It only grows and moves by whole steps, or its edges would crawl.
    const { camera, mapSize } = shadow;
    // Half as often as pictures are drawn, for nothing in the sun moves fast. A picture that isn't drawn leaves it to the next.
    shadow.autoUpdate = false;
    this.isShadowDue = !this.isShadowDue;
    shadow.needsUpdate ||= this.isShadowDue;
    bounds.getSize(corner);
    const [wide, high, deep] = [Math.ceil(corner.x / 8) * 8, Math.ceil(corner.y / 4) * 4, corner.z / 2 + 8];
    bounds.getCenter(corner);
    corner.x = Math.round((corner.x * mapSize.x) / wide) * (wide / mapSize.x);
    corner.y = Math.round((corner.y * mapSize.y) / high) * (high / mapSize.y);
    corner.applyMatrix4(toLight);
    Object.assign(camera, { left: -wide / 2, right: wide / 2, bottom: -high / 2, top: high / 2, near: 1, far: deep * 2 });
    camera.up.setFromMatrixColumn(toLight, 1);
    camera.updateProjectionMatrix();
    target.position.copy(corner);
    this.sun.position.copy(corner).addScaledVector(sunWay, -deep);
    daylightUniforms.uSunShadow.value = shadow.map?.depthTexture ?? null;
    daylightUniforms.uHasSunShadow.value = shadow.map ? 1 : 0;
    daylightUniforms.uSunMatrix.value = shadow.matrix;
  }

  private useTier(tier: Tier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    const { shadow } = this.sun;
    this.sun.visible = this.sun.castShadow = tier.shadow !== null;
    if (tier.shadow) shadow.mapSize.set(...tier.shadow);
    daylightUniforms.uHasSunShadow.value = 0;
    for (const { mesh } of [this.shafts, this.shaftsAroundEye, this.sunlight]) {
      const { defines } = mesh.material;
      defines["STEPS"] = tier.steps;
      if (tier.shadow) defines["SEES_SHADOWS"] = "";
      else delete defines["SEES_SHADOWS"];
      mesh.material.needsUpdate = true;
    }
  }

  /** The same wood with no wall before it, for when there are no halls any more. It is out of sight until somebody shows it. */
  forestAllRound(): ForestAllRound {
    const isDetailed = this.gfx.quality !== "low" && this.showsWood;
    if (isDetailed && !this.asksForDetail) void this.loadDetail();
    return new ForestAllRound(this.viewUniforms, isDetailed);
  }

  dispose(): void {
    for (const shafts of [this.shafts, this.shaftsAroundEye, this.sunlight]) shafts.dispose();
    this.isDisposed = true;
    this.forest?.dispose();
    this.outside.geometry.dispose();
    this.outside.material.dispose();
    this.noise.dispose();
    this.sun.dispose();
    daylightUniforms.uSunShadow.value = null;
    daylightUniforms.uHasSunShadow.value = daylightUniforms.uHoleCount.value = 0;
  }
}

/** Nothing grows where it would hang out from under the roof of a tent. */
const plantable = (openings: readonly Gap[]) => openings.filter(({ isInTent, hasNoWall }) => !isInTent && !hasNoWall);
/** Haze of a sunny afternoon, in whatever hour it is. */
const HAZE = new THREE.Color("#cbd4b2");
function airOf(into: THREE.Color, gain: THREE.Color, tint: THREE.Color, contrast: number): void {
  for (const part of ["r", "g", "b"] as const) into[part] = (HAZE[part] / 0.18) ** contrast * 0.18 * gain[part] * tint[part];
}
const isChapter = (time: DaylightChapter | HourId): time is DaylightChapter => time in BEATS;
function picture(): { value: THREE.Texture | null } {
  return { value: null };
}
/** One piece of the outside for each hole. */
function panels(uniforms: Record<string, THREE.IUniform>): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const shape = new THREE.PlaneGeometry(1, 1, 16, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = shape.index;
  geometry.setAttribute("position", shape.getAttribute("position")).setAttribute("aHole", perInstance(4, MOST_PANELS)).setAttribute("aSize", perInstance(3, MOST_PANELS));
  const mesh = new THREE.Mesh(geometry, belongsOutside(new THREE.ShaderMaterial({ vertexShader: OUTSIDE_VERTEX, fragmentShader: OUTSIDE_FRAGMENT, uniforms, side: THREE.DoubleSide })));
  mesh.frustumCulled = false;
  // After the walls, which hide nearly all of it, and before what stands in front of it.
  mesh.renderOrder = 7;
  mesh.userData["unbent"] = true;
  return mesh;
}

/** Whether the eye is in a shaft, or so close that its near side is behind the eye. */
function isInside({ hole, size, way }: Shaft, eye: THREE.Vector3): boolean {
  from.copy(eye).sub(hole);
  const isAhead = size.z === 2;
  const along = size.z === 0 ? from.y / way.y : isAhead ? from.z / way.z : from.x / way.x;
  from.addScaledVector(way, -along);
  const aside = Math.abs(isAhead ? from.x : from.z);
  const across = Math.abs(size.z === 0 ? from.x : from.y);
  const margin = 0.2 + hole.w * 0.05;
  return along > -0.2 && along < hole.w + 0.2 && aside < size.x + margin && across < size.y + margin;
}

/** Where the light of the sky goes, through a hole that the sun doesn't find. */
const SKY_WAYS = { [-1]: [0.8, -0.42, 0.3], 0: [0, -1, 0.3], 1: [-0.8, -0.42, 0.3], ahead: [0, -0.42, 0.9] } as const;
const WARM = new THREE.Color("#7a4a2a");
const ORIGIN = new THREE.Vector3();
const [sunWay, scratch, corner, from] = [new THREE.Vector3(0, -1, 0), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const spot = { position: new THREE.Vector3(), turn: new THREE.Quaternion() };
const shaft: Shaft = { hole: new THREE.Vector4(), size: new THREE.Vector4(), way: new THREE.Vector3(), light: new THREE.Vector3() };
const [toLight, fromLight] = [new THREE.Matrix4(), new THREE.Matrix4()];
const bounds = new THREE.Box3();

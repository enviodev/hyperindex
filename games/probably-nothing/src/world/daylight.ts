import * as THREE from "three";
import type { Gfx, Quality } from "../engine/gfx.ts";
import { drawnUniforms } from "../engine/raytrace-shaders.ts";
import { approach, clamp, lerp, Random, smoothstep } from "../engine/math.ts";
import { between, type DaylightChapter, frozen, type Hour, type HourId, HOURS, type Moment, momentAt, momentOf, PASSAGES, VIEWS, type ViewId } from "./daylight-hours.ts";
import { NEAR_HOLES, OUTSIDE_FRAGMENT, OUTSIDE_VERTEX, SHAFT_FRAGMENT, SHAFT_VERTEX, SUNLIGHT_FRAGMENT, SUNLIGHT_VERTEX, WINDOWS } from "./daylight-shaders.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import type { Opening } from "./hall-plan.ts";
import { line, lineUniforms } from "./line.ts";

export type { DaylightChapter, HourId } from "./daylight-hours.ts";

/** A hole that somebody can look out of: in a wall, in the roof, or in the wall the line ends at. That one faces them, at `z`. */
export type Gap = Omit<Opening, "side"> & {
  side: Opening["side"] | "ahead";
  /** Bars in it that throw a shadow: how many stand and how many lie. A big hole has one of each if this isn't said. */
  bars?: readonly [standing: number, lying: number];
};
/** Where light lands. It is thrown back from there, in the colour of whatever is there. */
export interface Splash {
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
/** What the shaders call them. */
const sideInShader = (side: Gap["side"]) => (side === "ahead" ? 2 : side);

interface Tier {
  /** Texels of the sun's shadow, along the line and across it. Null has light that lands without one. */
  shadow: readonly [number, number] | null;
  /** Places looked at along the way through a shaft. */
  steps: number;
}
const TIERS: Record<Quality, Tier> = {
  low: { shadow: null, steps: 9 },
  medium: { shadow: [2048, 512], steps: 10 },
  high: { shadow: [4096, 1024], steps: 16 },
};

const MOST_SHAFTS = 96;
const MOST_PANELS = 96;
/** Metres of line that can be seen, behind the cart and ahead of it. */
const BEHIND = 2 * HALL_LENGTH;
const AHEAD = 7.5 * HALL_LENGTH;
/** The sun may lag behind the line this much in a bend, in radians, before it is taken along. */
const SLACK = 0.26;
/** Metres between the places where the line is measured for the shadow. */
const SHADOW_STEP = 6;
/** Where the house is in the pictures, in degrees. */
const [HOUSE_AT, HOUSE_UP] = [-34, 13];
/** The windows of the house in its picture, in degrees, in the order they are lit in. The first is upstairs. */
const WINDOWS_AT = [[-35.4, 18.5], [-42.3, 5.5], [-30, 5.6], [-38.4, 12.2], [-27.2, 5.6], [-22.5, 5.5], [-41, 17.5], [-24.1, 12.7]] as const satisfies { length: typeof WINDOWS };

/** What the holes let in, for whatever wants to be lit by it. The dust does. */
export const daylightUniforms = {
  ...lineUniforms,
  uSunShadow: { value: null as THREE.Texture | null },
  uSunMatrix: { value: new THREE.Matrix4() },
  uHasSunShadow: { value: 0 },
  uHoleCount: { value: 0 },
  /** The middle of each hole, and how far its light goes. */
  uHoles: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector4()) },
  /** Half its width, half its height, its side, and 0 where only the sky shines in. For the sun it is 1, and one more for each bar that stands in the hole and eight for each that lies. */
  uHoleSizes: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector4()) },
  uHoleWays: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
  uHoleLights: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
};

/** The layers of the garden from the back to the front, and what is lit in it. The sky changes with the hour. */
const GARDEN = ["far", "house", "shrubs", "near", "windows", "lamps"] as const;
type PictureId = `sky-${ViewId}` | (typeof GARDEN)[number];
const pictures = new Map<PictureId, Promise<THREE.Texture>>();
function loadPicture(id: PictureId): Promise<THREE.Texture> {
  let picture = pictures.get(id);
  if (!picture) {
    picture = new THREE.TextureLoader().loadAsync(`./assets/daylight/${id}.webp`).then((texture) => {
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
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

/** Holes with something in the way of the sun, and leaves for each. */
const TWIGS = 10;
const LEAVES_PER_TWIG = 34;
const BARS = 84;
/** Where the walls of a hall meet the floor and the roof, they are too thin to keep the sun out. Boards stand outside, each this long, and only their shadow is there. */
const BOARD = 2.6;
const MOST_SPLASHES = 8;
/** The sun on a thing, for each of it in the air. A shaft that is as bright as what it lands on is fog. */
const SUN_ON_THINGS = 1.8;
/** In square metres. A hole that is larger than this counts as one of this size for what the light in it does to the air and the room. */
const ROOMY = 5;
/** Half the width between the walls of a hall, about. */
const HALF_HALL = 2.9;
/** What nobody sees and the sun does: leaves and window bars, for the light on the floor to have a shape. */
function shadowsOf(shape: THREE.BufferGeometry, count: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(shape, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }), count);
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The light of the world outside: a garden and a house that can be seen through every hole in the
 * walls, and the sun or the moon that shines in through them, onto the floor, the shelves and the dust.
 */
export class Daylight {
  /** 0 at the start of the ride and 1 at its end: how far the hour has got. */
  along = 0;
  readonly sun = new THREE.DirectionalLight("#fff", 0);
  /** Where the sun stands, in degrees to the right of straight ahead, for a window that its hour has it miss. */
  sunSide: number | null = null;
  private readonly fill = new THREE.HemisphereLight("#fff", "#fff", 0);
  private readonly noise = noiseTexture();
  private readonly shaftUniforms = { ...daylightUniforms, uNoise: { value: this.noise }, uTime: { value: 0 }, uHaze: { value: 1 }, uNear: { value: 1 }, uEye: { value: new THREE.Vector3() } };
  private readonly sunlightUniforms = { ...daylightUniforms, ...drawnUniforms, uNoise: { value: this.noise }, uSunlight: { value: new THREE.Color() } };
  private readonly viewUniforms = {
    ...lineUniforms,
    ...{ uSky: picture(), uNextSky: picture(), uFar: picture(), uHouse: picture(), uShrubs: picture(), uNear: picture(), uWindowView: picture(), uLampView: picture(), uMix: { value: 0 }, uTint: { value: new THREE.Color() }, uBright: { value: 1 } },
    ...{ uWindows: { value: WINDOWS_AT.map(([side, up]) => new THREE.Vector2(side, up)) }, uLamps: { value: new Float32Array(WINDOWS) }, uGardenLamps: { value: 0 }, uGateLamp: { value: 0 }, uSmoke: { value: 0 } },
    ...{ uContrast: { value: 1 }, uColor: { value: 1 }, uGlow: { value: 0 }, uGain: { value: new THREE.Color() }, uGlowColor: { value: new THREE.Color() }, uSunAt: { value: new THREE.Vector2() } },
    ...{ uEye: this.shaftUniforms.uEye, uSunWay: { value: sunWay }, uIsWindow: { value: 0 }, uMiddle: { value: -24 }, uLevel: { value: 9 }, uTime: this.shaftUniforms.uTime, uSunSide: { value: 60 }, uCurtain: { value: new THREE.Color() }, uRoom: { value: new THREE.Color() }, uSkyColor: { value: new THREE.Color() } },
  };
  private readonly outside = panels(this.viewUniforms);
  private readonly shafts: Shafts;
  private readonly shaftsAroundEye: Shafts;
  private readonly sunlight: Shafts;
  private readonly leaves = shadowsOf(new THREE.CircleGeometry(0.085, 6).scale(1, 0.55, 1), TWIGS * LEAVES_PER_TWIG);
  private readonly bars = shadowsOf(new THREE.BoxGeometry(1, 1, 1), BARS);
  /** Where the light lands near the cart, the strongest first. New each frame, and the objects in it are used again. */
  readonly splashes: Splash[] = [];
  private readonly spareSplashes: Splash[] = Array.from({ length: MOST_SPLASHES * 2 }, () => ({ position: new THREE.Vector3(), normal: new THREE.Vector3(), color: new THREE.Color(), power: 0, width: 0, length: 0 }));
  private readonly sunny: Gap[] = [];
  private rooms: readonly THREE.Box3[] = [];
  /** There is no line, only `rooms`. */
  private staysInside = false;
  private isAimed = false;
  private readonly gfx: Pick<Gfx, "quality" | "reducedMotion">;
  private readonly loaded = new Map<PictureId, THREE.Texture>();
  private openings: readonly Gap[] = [];
  private time: DaylightChapter | HourId = "genesis";
  private readonly now: Moment = momentAt(HOURS.afternoon);
  /** What it was like when the time was last set, how far it is from there to now, and how fast it goes. */
  private before: Hour = HOURS.afternoon;
  private arrived = 1;
  private arriving = 0;
  private windowsSet: number | null = null;
  private windowsShown: number | null = null;
  private tier: Tier | null = null;
  private lag = 0;
  private lastHeading: number | null = null;
  private twigsHungFor = "";

  static async load(gfx: Pick<Gfx, "quality" | "reducedMotion">, time: DaylightChapter | HourId): Promise<Daylight> {
    const daylight = new Daylight(gfx);
    await daylight.loadPictures(time);
    daylight.setTime(time);
    return daylight;
  }
  /**
   * For a room by itself, with no line through it and nothing bent: the same garden, sun, shafts and splashes
   * through its holes. `room` is the inside of its walls, from the height that the light lands at. It is in the scene once this is done. Each frame wants
   * `update(dt, 0, camera)`, and a `Dust` with its `room` set shows what floats in the light.
   */
  static async forWindow(gfx: Pick<Gfx, "quality" | "reducedMotion">, scene: THREE.Scene, holes: readonly Omit<Gap, "hall">[], time: DaylightChapter | HourId, room: THREE.Box3): Promise<Daylight> {
    const daylight = await Daylight.load(gfx, time);
    daylight.staysInside = true;
    // It is a window already.
    daylight.viewUniforms.uIsWindow.value = 1;
    daylight.shaftUniforms.uNear.value = 0.08;
    // Things in a room are smaller than on the line.
    daylight.sun.shadow.normalBias = 0.015;
    daylight.setOpenings(holes.map((hole) => ({ hall: 0, ...hole })), [room]);
    daylight.addTo(scene);
    daylight.update(0, 0, new THREE.Object3D());
    return daylight;
  }
  private constructor(gfx: Pick<Gfx, "quality" | "reducedMotion">) {
    this.gfx = gfx;
    const shape = new THREE.BoxGeometry(1, 1, 1, 1, 1, 4);
    const shaft = { vertexShader: SHAFT_VERTEX, fragmentShader: SHAFT_FRAGMENT, uniforms: this.shaftUniforms };
    this.shafts = new Shafts(shape, { ...shaft, defines: {} }, 20);
    this.shaftsAroundEye = new Shafts(shape, { ...shaft, defines: { EYE_INSIDE: "" }, depthTest: false }, 21);
    // From behind, so that it is there when the eye is in it, and only where something stands before its far side.
    this.sunlight = new Shafts(shape, { vertexShader: SUNLIGHT_VERTEX, fragmentShader: SUNLIGHT_FRAGMENT, uniforms: this.sunlightUniforms, side: THREE.BackSide, depthFunc: THREE.GreaterDepth, defines: {}, blending: THREE.CustomBlending, blendSrc: THREE.DstAlphaFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor }, -1);
    this.sun.userData["unbent"] = true;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.radius = 1.2;
    // Before anything is compiled: the shafts can't be without it.
    this.useTier(TIERS[gfx.quality]);
  }

  private async loadPictures(time: DaylightChapter | HourId): Promise<void> {
    const hours = isChapter(time) ? [HOURS[PASSAGES[time].from], HOURS[PASSAGES[time].to]] : [HOURS[time]];
    const ids = new Set<PictureId>([...hours.map(({ view }) => `sky-${view}` as const), ...GARDEN]);
    await Promise.all([...ids].map(async (id) => this.loaded.set(id, await loadPicture(id))));
  }

  /** What time it is: a chapter's own, which moves on with `along`, or one that stays. It takes `seconds` to get there. */
  setTime(time: DaylightChapter | HourId, seconds = 0): void {
    this.before = frozen(this.now);
    this.time = time;
    this.windowsSet = null;
    void this.loadPictures(time);
    this.arrived = seconds > 0 ? 0 : 1;
    this.arriving = seconds > 0 ? 1 / seconds : 0;
    if (seconds === 0) this.windowsShown = null;
  }
  /** How many windows of the house are lit, 0 to 1. An eighth is one of them. The hour has its own until this is set. */
  get windows(): number {
    return this.windowsSet ?? this.now.windows;
  }
  set windows(share: number) {
    this.windowsSet = share;
  }
  /**
   * Every hole in the walls. Cheap to call again whenever some of them change. `rooms` are where the line runs through
   * something wider or higher than a hall: the insides of their walls, in line space.
   */
  setOpenings(openings: readonly Gap[], rooms: readonly THREE.Box3[] = []): void {
    this.openings = openings;
    this.rooms = rooms;
  }

  addTo(scene: THREE.Scene): void {
    scene.add(this.sun, this.sun.target, this.fill, this.outside, this.shafts.mesh, this.shaftsAroundEye.mesh, this.sunlight.mesh, this.leaves, this.bars);
  }

  /** `camera` is where the driver's eyes are in line space. Before anything is drawn, and after the cart has moved. */
  update(dt: number, z: number, camera: THREE.Object3D): void {
    this.useTier(TIERS[this.gfx.quality]);
    const { shaftUniforms, fill, sun } = this;
    shaftUniforms.uTime.value += this.gfx.reducedMotion ? dt * 0.4 : dt;
    shaftUniforms.uEye.value.copy(camera.position);
    this.tellTime(dt);
    const { now } = this;
    // The clouds take their time, and the sun is out for most of it.
    const time = shaftUniforms.uTime.value;
    now.power *= 1 - now.clouds * smoothstep(0.1, 0.9, Math.sin(time * 0.23) * 0.7 + Math.sin(time * 0.141 + 2) * 0.5);
    shaftUniforms.uHaze.value = now.haze;
    sun.color.copy(now.sun);
    // A room by itself is small, and its window is all of its light already.
    sun.intensity = now.power * (this.staysInside ? 1 : SUN_ON_THINGS);
    this.sunlightUniforms.uSunlight.value.copy(now.sun).multiplyScalar(sun.intensity / Math.PI);
    fill.color.copy(now.sky);
    fill.groundColor.copy(now.sun).lerp(WARM, 0.5);
    // A room by itself is lit by what lands in it, or it looks flat.
    fill.intensity = this.staysInside ? now.fill * 0.15 : now.fill;

    this.turnSun(dt, z);
    const window = this.openings.find(({ side }) => side === "ahead");
    if (this.staysInside && window && !this.isAimed && dt > 0) {
      // Whoever comes into a room sees the house in its window. After that it stays where it is.
      const { x, y, z: far } = camera.position;
      this.viewUniforms.uMiddle.value = HOUSE_AT - 2.2 * THREE.MathUtils.radToDeg(Math.atan2(window.x - x, far - window.z));
      this.viewUniforms.uLevel.value = HOUSE_UP - 2.1 * THREE.MathUtils.radToDeg(Math.atan2(window.y - y, Math.hypot(window.x - x, far - window.z)));
      this.isAimed = true;
    }
    this.showOutside(z);
    this.shine(z, camera.position);
    if (this.tier!.shadow) {
      this.fitShadow(z);
      this.hangTwigs(z);
    }
  }

  private tellTime(dt: number): void {
    const { now, viewUniforms: uniforms, loaded } = this;
    if (isChapter(this.time)) momentOf(this.time, clamp(this.along, 0, 1), now);
    else between(HOURS[this.time], HOURS[this.time], 0, now);
    this.arrived = Math.min(1, this.arrived + this.arriving * dt);
    if (this.arrived < 1) between(this.before, frozen(now), smoothstep(0, 1, this.arrived), now);

    const share = this.windows * now.lampLevel;
    this.windowsShown = this.windowsShown === null ? share : approach(this.windowsShown, share, 2.5, dt);
    for (let i = 0; i < WINDOWS; i++) uniforms.uLamps.value[i] = smoothstep(i + 0.05, i + 0.95, this.windowsShown * WINDOWS);
    uniforms.uGardenLamps.value = now.gardenLamps * now.lampLevel;
    uniforms.uGateLamp.value = now.gateLamp;
    uniforms.uSmoke.value = now.smoke;
    const [first, second] = [loaded.get(`sky-${now.views[0]}`), loaded.get(`sky-${now.views[1]}`)];
    // One that is still on its way leaves the picture as it was.
    uniforms.uSky.value = first ?? second ?? uniforms.uSky.value;
    uniforms.uNextSky.value = second ?? first ?? uniforms.uNextSky.value;
    for (const [uniform, id] of [["uFar", "far"], ["uHouse", "house"], ["uShrubs", "shrubs"], ["uNear", "near"], ["uWindowView", "windows"], ["uLampView", "lamps"]] as const) uniforms[uniform].value = loaded.get(id) ?? null;
    const [from, to] = [VIEWS[now.views[0]], VIEWS[now.views[1]]];
    uniforms.uGain.value.lerpColors(from.gain, to.gain, now.mix);
    uniforms.uGlowColor.value.lerpColors(from.glowColor, to.glowColor, now.mix);
    uniforms.uGlow.value = lerp(from.glow, to.glow, now.mix);
    uniforms.uContrast.value = lerp(from.contrast, to.contrast, now.mix);
    uniforms.uColor.value = lerp(from.color, to.color, now.mix);
    uniforms.uSunAt.value.lerpVectors(from.sunAt, to.sunAt, now.mix);
    uniforms.uMix.value = now.mix;
    uniforms.uBright.value = now.bright;
    uniforms.uTint.value.copy(now.tint);
    uniforms.uCurtain.value.copy(now.curtain);
    uniforms.uRoom.value.copy(now.room);
    uniforms.uSkyColor.value.copy(now.sky);
    uniforms.uSunSide.value = now.side;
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
    const side = THREE.MathUtils.degToRad(this.sunSide ?? this.now.side) + this.lag;
    const height = THREE.MathUtils.degToRad(this.now.height);
    sunWay.set(-Math.sin(side) * Math.cos(height), -Math.sin(height), Math.cos(side) * Math.cos(height)).applyQuaternion(turn);
  }

  /** The garden stands behind every hole. */
  private showOutside(z: number): void {
    const { geometry } = this.outside;
    const [holes, sizes] = [geometry.getAttribute("aHole"), geometry.getAttribute("aSize")];
    let count = 0;
    for (const { side, x, y, z: at, width, height } of this.openings) {
      if (at > z + BEHIND || at < z - AHEAD || count === MOST_PANELS) continue;
      holes.setXYZW(count, x, y, at, sideInShader(side));
      sizes.setXY(count++, width / 2, height / 2);
    }
    holes.needsUpdate = sizes.needsUpdate = true;
    geometry.instanceCount = count;
    this.outside.visible = count > 0;
  }

  /** Works out where the light of every hole goes. */
  private shine(z: number, eye: THREE.Vector3): void {
    const { now, shafts, shaftsAroundEye, sunlight } = this;
    const all = [shafts, shaftsAroundEye, sunlight];
    this.sunny.length = this.splashes.length = 0;
    for (const each of all) each.begin();
    let count = 0;
    // The dust gets the first few: those around the cart, and rather ahead of it than behind.
    const visible = this.openings.filter((hole) => hole.z < z + 9 && hole.z > z - AHEAD).sort((a, b) => Math.abs(a.z - z + 5) - Math.abs(b.z - z + 5));
    for (const gap of visible) {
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
      }
      hole.set(x, y, at, isSun ? reach : reach * 0.8);
      const [standing, lying] = barsOf(gap);
      size.set(width / 2, height / 2, sideInShader(side), isSun ? 1 + standing + 8 * lying : 0);
      if (isSun) light.set(now.sun.r, now.sun.g, now.sun.b).multiplyScalar(now.power * 0.38);
      else light.set(now.sky.r, now.sky.g, now.sky.b).multiplyScalar(now.skyPower * 0.6);
      // Where a whole roof is missing there would be light in all of the air, and nothing else to see.
      light.multiplyScalar(Math.min(1, ROOMY / (width * height)));
      if (isInside(shaft, eye)) shaftsAroundEye.add(shaft);
      else shafts.add(shaft);
      if (isSun) sunlight.add(shaft);
      if (count === NEAR_HOLES || at > z + 5 || at < z - 24) continue;
      daylightUniforms.uHoles.value[count]!.copy(hole);
      daylightUniforms.uHoleSizes.value[count]!.copy(size);
      daylightUniforms.uHoleWays.value[count]!.copy(way);
      daylightUniforms.uHoleLights.value[count++]!.copy(light);
    }
    daylightUniforms.uHoleCount.value = count;
    for (const each of all) each.end();
    this.splashes.sort((a, b) => b.power - a.power);
  }
  /** What is hit first by the light from the middle of a hole: the floor, or a wall. */
  private splash({ side, x, y, z, width, height }: Gap, way: THREE.Vector3, room: THREE.Box3 | undefined): void {
    const splash = this.spareSplashes[this.splashes.length];
    if (!splash) return;
    const wall = room ? (way.x > 0 ? room.max.x : -room.min.x) : HALF_HALL;
    const [toFloor, toWall] = [(y - (room?.min.y ?? 0)) / -way.y, (wall - Math.sign(way.x) * x) / Math.abs(way.x)];
    const isFloor = toFloor < toWall;
    const { position, normal, color } = splash;
    position.set(x, y, z).addScaledVector(way, Math.min(toFloor, toWall));
    normal.set(isFloor ? 0 : -Math.sign(way.x), isFloor ? 1 : 0, 0).applyQuaternion(line.at(position.z, spot).turn);
    line.toWorld(position, position);
    color.copy(this.now.sun);
    const through = Math.abs(side === "ahead" ? way.z : side === 0 ? way.y : way.x);
    splash.power = this.now.power * Math.min(ROOMY, width * height) * through;
    splash.width = width;
    splash.length = (height * through) / Math.abs(isFloor ? way.y : way.x);
    this.splashes.push(splash);
  }

  /** One shadow map, long and narrow, over as much of the line as can be seen. Whatever it doesn't cover would be in full sun. */
  private fitShadow(z: number): void {
    const { shadow, target } = this.sun;
    const [first] = this.rooms;
    const [start, end] = this.staysInside && first ? [first.max.z, first.min.z] : [z + BEHIND, z - AHEAD];
    const from = line.toWorld(scratch.set(0, 2, start), new THREE.Vector3());
    const chord = line.toWorld(scratch.set(0, 2, end), new THREE.Vector3()).sub(from);
    toLight.lookAt(ORIGIN, sunWay, chord.cross(sunWay).normalize());
    fromLight.copy(toLight).transpose();
    bounds.makeEmpty();
    for (let at = start; ; at = Math.max(end, at - SHADOW_STEP)) {
      const room = this.rooms.find((box) => at <= box.max.z + SHADOW_STEP && at >= box.min.z - SHADOW_STEP);
      const [left, right, high] = room ? [room.min.x - 0.9, room.max.x + 0.9, room.max.y + 0.4] : [-4.6, 4.6, 5.2];
      for (const x of [left, right]) for (const y of [-0.4, high]) bounds.expandByPoint(line.toWorld(scratch.set(x, y, at), corner).applyMatrix4(fromLight));
      if (at === end) break;
    }
    // It only grows and moves by whole steps, or its edges would crawl.
    const { camera, mapSize } = shadow;
    bounds.getSize(corner);
    const [wide, high, deep] = [Math.ceil(corner.x / 8) * 8, Math.ceil(corner.y / 4) * 4, corner.z / 2 + 8];
    bounds.getCenter(corner);
    corner.x = Math.round((corner.x * mapSize.x) / wide) * (wide / mapSize.x);
    corner.y = Math.round((corner.y * mapSize.y) / high) * (high / mapSize.y);
    corner.applyMatrix4(toLight);
    Object.assign(camera, { left: -wide / 2, right: wide / 2, bottom: -high / 2, top: high / 2, near: 1, far: deep * 2 });
    // In metres. More than a wall is thick would let the sun through it.
    shadow.bias = -0.02 / camera.far;
    camera.up.setFromMatrixColumn(toLight, 1);
    camera.updateProjectionMatrix();
    target.position.copy(corner);
    this.sun.position.copy(corner).addScaledVector(sunWay, -deep);
    daylightUniforms.uSunShadow.value = shadow.map?.depthTexture ?? null;
    daylightUniforms.uHasSunShadow.value = shadow.map ? 1 : 0;
    daylightUniforms.uSunMatrix.value = shadow.matrix;
  }

  /** Twigs before the holes next to the cart, and bars in the big ones. They sway in a wind that takes its time. */
  private hangTwigs(z: number): void {
    const { leaves, bars, sunny } = this;
    const time = this.shaftUniforms.uTime.value;
    leaves.position.set(Math.sin(time * 0.5) * 0.05, Math.sin(time * 0.37 + 1) * 0.04, Math.sin(time * 0.43 + 2) * 0.07);
    const near = sunny.slice(0, TWIGS);
    const hung = `${Math.round(this.now.side / 10)} ${Math.round(z / BOARD)} ${near.map((gap) => gap.z.toFixed(1) + gap.side).join()}`;
    if (this.twigsHungFor === hung) return;
    this.twigsHungFor = hung;
    let [leaf, bar] = [0, 0];
    for (const gap of near) {
      const { side, x, y, z: at, width, height } = gap;
      const random = new Random(Math.round(at * 100) + sideInShader(side));
      const way = shaft.way.copy(sunWay).applyQuaternion(line.at(at, spot).turn.invert());
      // A place in the light on its way to a place in the hole: `u` across it and `v` up it, in halves of its size.
      const inTheWay = (u: number, v: number, before: number) => {
        const [across, up] = [(u * width) / 2, (v * height) / 2];
        return corner.set(x, y, at).add(side === "ahead" ? scratch.set(across, up, 0) : side === 0 ? scratch.set(up, 0, across) : scratch.set(0, up, across)).addScaledVector(way, -before);
      };
      const area = width * height;
      // One twig hangs into the hole from the side, and leaves most of it free.
      const [from, lean] = [random.range(-1, 1), random.range(-0.5, 0.5)];
      const size = Math.min(1, Math.sqrt(area) / 1.6);
      for (let i = 0; i < LEAVES_PER_TWIG * size; i++) {
        const down = i / LEAVES_PER_TWIG;
        const place = inTheWay(from + lean * down + random.range(-0.32, 0.32) / size, 1.25 - down * 1.3 + random.range(-0.16, 0.16), 0.75 + random.next() * 0.9);
        leaves.setMatrixAt(leaf++, leafMatrix.compose(place, leafTurn.setFromEuler(euler.set(random.range(0, 6), random.range(0, 6), random.range(0, 6))), scratch.setScalar(random.range(0.55, 1.5) * size)));
      }
      const [standing, lying] = barsOf(gap);
      const thick = 0.05 * Math.min(width, height);
      for (let i = 0; i < standing + lying && bar < BARS; i++) {
        const stands = i < standing;
        const share = stands ? ((i + 1) / (standing + 1)) * 2 - 1 : ((i - standing + 1) / (lying + 1)) * 2 - 1;
        const place = inTheWay(stands ? share : 0, stands ? 0 : share, 0.4);
        const [long, tall] = [stands ? thick : width * 1.3, stands ? height * 1.3 : thick];
        bars.setMatrixAt(bar++, leafMatrix.compose(place, leafTurn.identity(), side === "ahead" ? scratch.set(long, tall, thick) : side === 0 ? scratch.set(tall, thick, long) : scratch.set(thick, tall, long)));
      }
    }
    if (!this.staysInside) bar = this.boardEdges(Math.round(z / BOARD) * BOARD, bar);
    leaves.count = leaf;
    bars.count = bar;
    leaves.instanceMatrix.needsUpdate = bars.instanceMatrix.needsUpdate = true;
  }

  private boardEdges(from: number, bar: number): number {
    const towardsSun = sunWay.x > 0 ? -1 : 1;
    for (let at = from + BOARD * 2; at > from - AHEAD && bar < BARS - 1; at -= BOARD) {
      const isFree = (side: Gap["side"], above: number) => !this.openings.some((gap) => gap.side === side && gap.y - gap.height / 2 < above && Math.abs(gap.z - at) < (gap.width + BOARD) / 2);
      if (isFree(towardsSun, 0.6)) this.bars.setMatrixAt(bar++, leafMatrix.compose(corner.set(towardsSun * 3.9, 0, at), leafTurn.identity(), scratch.set(0.08, 1.5, BOARD * 1.05)));
      if (isFree(0, Infinity)) this.bars.setMatrixAt(bar++, leafMatrix.compose(corner.set(-towardsSun * 3.2, 5, at), leafTurn.identity(), scratch.set(1.6, 0.08, BOARD * 1.05)));
    }
    return bar;
  }

  /** Whether rays carry the light on from where it lands. */
  get isTraced(): boolean {
    return this.gfx.quality !== "low";
  }

  private useTier(tier: Tier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    const { shadow } = this.sun;
    this.sun.visible = this.sun.castShadow = this.leaves.visible = this.bars.visible = tier.shadow !== null;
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

  dispose(): void {
    for (const shafts of [this.shafts, this.shaftsAroundEye, this.sunlight]) shafts.dispose();
    for (const mesh of [this.outside, this.leaves, this.bars]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.leaves.dispose();
    this.bars.dispose();
    this.noise.dispose();
    this.sun.dispose();
    daylightUniforms.uSunShadow.value = null;
    daylightUniforms.uHasSunShadow.value = daylightUniforms.uHoleCount.value = 0;
  }
}

const isChapter = (time: DaylightChapter | HourId): time is DaylightChapter => time in PASSAGES;
function picture(): { value: THREE.Texture | null } {
  return { value: null };
}
/** One piece of the outside for each hole. */
function panels(uniforms: Record<string, THREE.IUniform>): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const shape = new THREE.PlaneGeometry(1, 1, 16, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = shape.index;
  geometry.setAttribute("position", shape.getAttribute("position")).setAttribute("aHole", perInstance(4, MOST_PANELS)).setAttribute("aSize", perInstance(2, MOST_PANELS));
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ vertexShader: OUTSIDE_VERTEX, fragmentShader: OUTSIDE_FRAGMENT, uniforms, defines: { WINDOWS }, side: THREE.DoubleSide }));
  mesh.frustumCulled = false;
  // After the walls, which hide nearly all of it.
  mesh.renderOrder = 9;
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
const [toLight, fromLight, leafMatrix] = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()];
const bounds = new THREE.Box3();
const leafTurn = new THREE.Quaternion();
const euler = new THREE.Euler();

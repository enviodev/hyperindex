import * as THREE from "three";
import type { Gfx, Quality } from "../engine/gfx.ts";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { between, type DaylightChapter, frozen, type Hour, type HourId, HOURS, type Moment, momentAt, momentOf, PASSAGES, type ViewId } from "./daylight-hours.ts";
import { NEAR_HOLES, OUTSIDE_FRAGMENT, OUTSIDE_VERTEX, PATCH_FRAGMENT, PATCH_VERTEX, SHAFT_FRAGMENT, SHAFT_VERTEX, WINDOWS } from "./daylight-shaders.ts";
import { HALL_LENGTH } from "./hall-light.ts";
import type { Opening } from "./hall-plan.ts";
import { line, lineUniforms } from "./line.ts";

export type { DaylightChapter, HourId } from "./daylight-hours.ts";

/** A hole that somebody can look out of: in a wall, in the roof, or in the wall the line ends at. That one faces them, at `z`. */
export type Gap = Omit<Opening, "side"> & { side: Opening["side"] | "ahead" };
/** What the shaders call them. */
const sideInShader = (side: Gap["side"]) => (side === "ahead" ? 2 : side);

interface Tier {
  /** Texels of the sun's shadow, along the line and across it. Null has light that lands without one. */
  shadow: readonly [number, number] | null;
  /** Places looked at along the way through a shaft. */
  steps: number;
}
const TIERS: Record<Quality, Tier> = {
  low: { shadow: null, steps: 3 },
  medium: { shadow: [2048, 512], steps: 10 },
  high: { shadow: [4096, 1024], steps: 16 },
};

const MOST_SHAFTS = 96;
const MOST_PANELS = 48;
/** How far the garden is behind the face of a wall, past whatever the wall is made of. */
const BEHIND_WALL = 1.15;
/** Metres of line that can be seen, behind the cart and ahead of it. */
const BEHIND = 2 * HALL_LENGTH;
const AHEAD = 7.5 * HALL_LENGTH;
/** The sun may lag behind the line this much in a bend, in radians, before it is taken along. */
const SLACK = 0.26;
/** Metres between the places where the line is measured for the shadow. */
const SHADOW_STEP = 6;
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
  /** Half its width, half its height, its side, and whether it is the sun that shines in. */
  uHoleSizes: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector4()) },
  uHoleWays: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
  uHoleLights: { value: Array.from({ length: NEAR_HOLES }, () => new THREE.Vector3()) },
};

type PictureId = ViewId | "windows" | "lamps";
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

const LEAVES = 420;
/** The pattern of twigs repeats after this many halls. */
const TWIGS = 3;
/** Twigs outside, that nobody sees and the sun does: they put leaves in the light on the floor. */
function leafShadows(): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.CircleGeometry(0.09, 5).scale(1, 0.55, 1), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }), LEAVES);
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
  private readonly fill = new THREE.HemisphereLight("#fff", "#fff", 0);
  private readonly noise = noiseTexture();
  private readonly shaftUniforms = { ...daylightUniforms, uNoise: { value: this.noise }, uTime: { value: 0 }, uHaze: { value: 1 }, uEye: { value: new THREE.Vector3() } };
  private readonly viewUniforms = {
    ...lineUniforms,
    ...{ uView: picture(), uNextView: picture(), uWindowView: picture(), uLampView: picture(), uMix: { value: 0 }, uTint: { value: new THREE.Color() }, uBright: { value: 1 } },
    ...{ uWindows: { value: WINDOWS_AT.map(([side, up]) => new THREE.Vector2(side, up)) }, uLamps: { value: new Float32Array(WINDOWS) }, uGardenLamps: { value: 0 }, uGateLamp: { value: 0 }, uSmoke: { value: 0 } },
    ...{ uSway: { value: 0 }, uTime: this.shaftUniforms.uTime, uSunSide: { value: 60 }, uCurtain: { value: new THREE.Color() }, uRoom: { value: new THREE.Color() }, uSkyColor: { value: new THREE.Color() } },
  };
  private readonly outside = panels(new THREE.PlaneGeometry(HALL_LENGTH + 6, 7.4, 20, 1).rotateY(Math.PI / 2).translate(0, 3.1, 0), this.viewUniforms, {});
  private readonly above = panels(new THREE.PlaneGeometry(9, HALL_LENGTH + 2, 2, 16).rotateX(Math.PI / 2), this.viewUniforms, { ROOF: "" });
  private readonly ahead = panels(new THREE.PlaneGeometry(13, 7.4).translate(0, 3.1, 0), this.viewUniforms, { AHEAD: "" });
  private readonly panels = [this.outside, this.above, this.ahead];
  private readonly shafts: Shafts;
  private readonly shaftsAroundEye: Shafts;
  private readonly patches: Shafts;
  private readonly leaves = leafShadows();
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
  private leavesHungFor = Number.NaN;

  static async load(gfx: Pick<Gfx, "quality" | "reducedMotion">, time: DaylightChapter | HourId): Promise<Daylight> {
    const daylight = new Daylight(gfx);
    await daylight.loadPictures(time);
    daylight.setTime(time);
    return daylight;
  }
  private constructor(gfx: Pick<Gfx, "quality" | "reducedMotion">) {
    this.gfx = gfx;
    const shape = new THREE.BoxGeometry(1, 1, 1, 1, 1, 4);
    const shaft = { vertexShader: SHAFT_VERTEX, fragmentShader: SHAFT_FRAGMENT, uniforms: this.shaftUniforms };
    this.shafts = new Shafts(shape, { ...shaft, defines: {} }, 20);
    this.shaftsAroundEye = new Shafts(shape, { ...shaft, defines: { EYE_INSIDE: "" }, depthTest: false }, 21);
    // It multiplies what is there, so the floor keeps its grain.
    this.patches = new Shafts(new THREE.PlaneGeometry(1, 1, 4, 4), { vertexShader: PATCH_VERTEX, fragmentShader: PATCH_FRAGMENT, uniforms: daylightUniforms, blending: THREE.CustomBlending, blendSrc: THREE.DstColorFactor, blendDst: THREE.OneFactor }, 5);
    this.sun.userData["unbent"] = true;
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.radius = 1.2;
  }

  private async loadPictures(time: DaylightChapter | HourId): Promise<void> {
    const hours = isChapter(time) ? [HOURS[PASSAGES[time].from], HOURS[PASSAGES[time].to]] : [HOURS[time]];
    const ids = new Set<PictureId>([...hours.map(({ view }) => view), "windows", "lamps"]);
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
  /** Every hole in the walls. Cheap to call again whenever some of them change. */
  setOpenings(openings: readonly Gap[]): void {
    this.openings = openings;
  }

  addTo(scene: THREE.Scene): void {
    scene.add(this.sun, this.sun.target, this.fill, this.outside, this.above, this.ahead, this.shafts.mesh, this.shaftsAroundEye.mesh, this.patches.mesh, this.leaves);
  }

  /** `camera` is where the driver's eyes are in line space. Before anything is drawn, and after the cart has moved. */
  update(dt: number, z: number, camera: THREE.Camera): void {
    this.useTier(TIERS[this.gfx.quality]);
    const { shaftUniforms, fill, sun } = this;
    shaftUniforms.uTime.value += this.gfx.reducedMotion ? dt * 0.4 : dt;
    shaftUniforms.uEye.value.copy(camera.position);
    this.tellTime(dt);
    const { now } = this;
    // The clouds take their time.
    const time = shaftUniforms.uTime.value;
    now.power *= 1 - now.clouds * smoothstep(-0.5, 0.9, Math.sin(time * 0.23) * 0.7 + Math.sin(time * 0.141 + 2) * 0.5);
    shaftUniforms.uHaze.value = now.haze;
    sun.color.copy(now.sun);
    sun.intensity = now.power;
    fill.color.copy(now.sky);
    fill.groundColor.copy(now.sun).lerp(WARM, 0.5);
    fill.intensity = now.fill;

    this.turnSun(dt, z);
    this.showOutside(z);
    this.shine(z, camera.position);
    if (this.tier!.shadow) {
      this.fitShadow(z);
      this.hangLeaves(z);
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
    const [first, second] = [loaded.get(now.views[0]), loaded.get(now.views[1])];
    uniforms.uView.value = first ?? second ?? null;
    uniforms.uNextView.value = second ?? first ?? null;
    uniforms.uWindowView.value = loaded.get("windows") ?? null;
    uniforms.uLampView.value = loaded.get("lamps") ?? null;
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
    const side = THREE.MathUtils.degToRad(this.now.side) + this.lag;
    const height = THREE.MathUtils.degToRad(this.now.height);
    sunWay.set(-Math.sin(side) * Math.cos(height), -Math.sin(height), Math.cos(side) * Math.cos(height)).applyQuaternion(turn);
    this.viewUniforms.uSway.value = z * 0.012 + 3 - THREE.MathUtils.radToDeg(this.lag);
  }

  /** The garden stands behind every wall that has a hole in it. */
  private showOutside(z: number): void {
    const counts = new Map(this.panels.map((mesh) => [mesh, 0]));
    placed.clear();
    for (const { hall, side, x, y, z: at } of this.openings) {
      const key = hall * 4 + sideInShader(side);
      if (at > z + BEHIND || at < z - AHEAD || placed.has(key)) continue;
      placed.add(key);
      const mesh = side === "ahead" ? this.ahead : side === 0 ? this.above : this.outside;
      const count = counts.get(mesh)!;
      if (count === MOST_PANELS) continue;
      const middle = -(hall + 0.5) * HALL_LENGTH;
      const panel = mesh.geometry.getAttribute("aPanel");
      if (side === "ahead") panel.setXYZ(count, x, 0, at - BEHIND_WALL);
      else if (side === 0) panel.setXYZ(count, 0, y + 0.9, middle);
      else panel.setXYZ(count, x + side * BEHIND_WALL, 0, middle);
      panel.needsUpdate = true;
      counts.set(mesh, count + 1);
    }
    for (const [mesh, count] of counts) {
      mesh.geometry.instanceCount = count;
      mesh.visible = count > 0;
    }
  }

  /** Works out where the light of every hole goes. */
  private shine(z: number, eye: THREE.Vector3): void {
    const { now, shafts, shaftsAroundEye, patches } = this;
    const all = [shafts, shaftsAroundEye, patches];
    for (const each of all) each.begin();
    let count = 0;
    // The dust gets the first few: those around the cart, and rather ahead of it than behind.
    const visible = this.openings.filter((hole) => hole.z < z + 9 && hole.z > z - AHEAD).sort((a, b) => Math.abs(a.z - z + 5) - Math.abs(b.z - z + 5));
    for (const { side, x, y, z: at, width, height } of visible) {
      const { hole, size, way, light } = shaft;
      way.copy(sunWay).applyQuaternion(line.at(at, spot).turn.invert());
      const isSun = (side === "ahead" ? way.z : side === 0 ? -way.y : -side * way.x) > 0.12;
      if (!isSun) way.fromArray(SKY_WAYS[side]).normalize();
      const down = (y + (side === 0 ? 0 : height / 2)) / -way.y;
      const reach = side === 0 || side === "ahead" ? down : Math.min(down, (2 * Math.abs(x) - 0.15) / Math.abs(way.x));
      hole.set(x, y, at, isSun ? reach : reach * 0.8);
      size.set(width / 2, height / 2, sideInShader(side), isSun ? 1 : 0);
      if (isSun) light.set(now.sun.r, now.sun.g, now.sun.b).multiplyScalar(now.power * 0.5);
      else light.set(now.sky.r, now.sky.g, now.sky.b).multiplyScalar(now.skyPower * 0.6);
      if (isInside(shaft, eye)) shaftsAroundEye.add(shaft);
      else shafts.add(shaft);
      if (!this.tier!.shadow && isSun) patches.add(shaft);
      if (count === NEAR_HOLES || at > z + 5 || at < z - 24) continue;
      daylightUniforms.uHoles.value[count]!.copy(hole);
      daylightUniforms.uHoleSizes.value[count]!.copy(size);
      daylightUniforms.uHoleWays.value[count]!.copy(way);
      daylightUniforms.uHoleLights.value[count++]!.copy(light);
    }
    daylightUniforms.uHoleCount.value = count;
    for (const each of all) each.end();
  }

  /** One shadow map, long and narrow, over as much of the line as can be seen. Whatever it doesn't cover would be in full sun. */
  private fitShadow(z: number): void {
    const { shadow, target } = this.sun;
    const from = line.toWorld(scratch.set(0, 2, z + BEHIND), new THREE.Vector3());
    const chord = line.toWorld(scratch.set(0, 2, z - AHEAD), new THREE.Vector3()).sub(from);
    toLight.lookAt(ORIGIN, sunWay, chord.cross(sunWay).normalize());
    fromLight.copy(toLight).transpose();
    bounds.makeEmpty();
    for (let at = z + BEHIND; at >= z - AHEAD; at -= SHADOW_STEP) {
      for (const x of [-4.6, 4.6]) for (const y of [-0.4, 5.2]) bounds.expandByPoint(line.toWorld(scratch.set(x, y, at), corner).applyMatrix4(fromLight));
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

  /** They sway in a wind that takes its time. */
  private hangLeaves(z: number): void {
    const { leaves } = this;
    const time = this.shaftUniforms.uTime.value;
    leaves.position.set(Math.sin(time * 0.5) * 0.05, Math.sin(time * 0.37 + 1) * 0.04, Math.sin(time * 0.43 + 2) * 0.09);
    const side = Math.sign(this.now.side);
    const from = Math.floor(-z / HALL_LENGTH);
    if (this.leavesHungFor === side * (from + 9)) return;
    this.leavesHungFor = side * (from + 9);
    for (let i = 0; i < LEAVES; i++) {
      const twig = new Random((i % 60) * 104729);
      const leaf = new Random(i * 7919 + 13);
      const own = twig.next() * TWIGS;
      // Of all the copies of the pattern, the one that is in sight now.
      const hall = own + Math.round((from + TWIGS / 2 - own) / TWIGS) * TWIGS;
      const along = i / LEAVES;
      scratch.set(side * (4.9 + twig.next() * 1.2), 3.4 + twig.next() * 2.6 - along * 0.9 + leaf.range(-0.2, 0.2), -hall * HALL_LENGTH + (along - 0.5) * 2 * twig.range(-1, 1) + leaf.range(-0.25, 0.25));
      leafTurn.setFromEuler(euler.set(leaf.range(0, 6), leaf.range(0, 6), leaf.range(0, 6)));
      leaves.setMatrixAt(i, leafMatrix.compose(scratch, leafTurn, corner.setScalar(leaf.range(0.6, 1.5))));
    }
    leaves.instanceMatrix.needsUpdate = true;
  }

  private useTier(tier: Tier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    const { shadow } = this.sun;
    this.sun.visible = this.sun.castShadow = this.leaves.visible = tier.shadow !== null;
    if (tier.shadow) shadow.mapSize.set(...tier.shadow);
    daylightUniforms.uHasSunShadow.value = 0;
    for (const { mesh } of [this.shafts, this.shaftsAroundEye]) {
      const { defines } = mesh.material;
      defines["STEPS"] = tier.steps;
      if (tier.shadow) defines["SEES_SHADOWS"] = "";
      else delete defines["SEES_SHADOWS"];
      mesh.material.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const shafts of [this.shafts, this.shaftsAroundEye, this.patches]) shafts.dispose();
    for (const mesh of [...this.panels, this.leaves]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.leaves.dispose();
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
/** One piece of the outside, for as many walls as need it. */
function panels(shape: THREE.BufferGeometry, uniforms: Record<string, THREE.IUniform>, defines: Record<string, string>): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = shape.index;
  geometry.setAttribute("position", shape.getAttribute("position")).setAttribute("aPanel", perInstance(3, MOST_PANELS));
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({ vertexShader: OUTSIDE_VERTEX, fragmentShader: OUTSIDE_FRAGMENT, uniforms, defines: { ...defines, WINDOWS }, side: THREE.DoubleSide }));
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
const placed = new Set<number>();
const leafTurn = new THREE.Quaternion();
const euler = new THREE.Euler();

import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";
import type { Look } from "../engine/gaze.ts";
import { approach, clamp, lerp, Random, smoothstep } from "../engine/math.ts";
import type { ForestAllRound } from "../world/forest-all-round.ts";
import { BACK, CEILING, HALF, WINDOW } from "../cabin/floor-plan.ts";
import { PAINT, plain, put, Workbench } from "../world/workshop.ts";
import { type RoomThing, thingsIn } from "./room-things.ts";
import { movedBy } from "./smash/pace.ts";
import { EYE, Smash } from "./smash/smash.ts";
import { BOX, PACKING, SMASHES, TAKES } from "./smash/smashes.ts";
import { REMOVAL_BOX } from "./smash/toys.ts";

/** Seconds that the ceiling takes to go up, and how far that is. */
const LIFTS = { from: 0.15, until: 1.35, high: 7 };
/** In the dark, with the ceiling off, and once only one is left. */
const LIGHT = { room: [0.004, 0.3, 0.24], exposure: [0.5, 0.8, 0.8], sky: [0, 1.5, 1.1], beam: 34 } as const;
/** Degrees that the eye sees more or less than usual. An upright picture is narrow, and has to have the box in it. */
const SEES = { wide: { all: 0, box: 8, duck: -22 }, tall: { all: 0, box: 14, duck: -18 } } as const;
/** Metres across, on the floor, and from how high up it comes. */
const COIN = { wide: 0.34, from: 3.2 };

/** Thick in the middle and nothing at its rim, or it would be a paper cone. Brightest where it comes in, and gone just before the duck. */
const BEAM = {
  vertexShader: "varying vec3 vNormalSeen; varying vec3 vSeen; varying vec2 vAlong; void main() { vec4 seen = modelViewMatrix * vec4(position, 1.0); vSeen = seen.xyz; vNormalSeen = normalMatrix * normal; vAlong = uv; gl_Position = projectionMatrix * seen; }",
  fragmentShader: "uniform float uLight; varying vec3 vNormalSeen; varying vec3 vSeen; varying vec2 vAlong; void main() { float thick = pow(abs(dot(normalize(vNormalSeen), normalize(vSeen))), 2.4); gl_FragColor = vec4(vec3(1.0, 0.8, 0.45) * uLight * thick * smoothstep(0.02, 0.45, vAlong.y) * mix(0.45, 1.0, vAlong.y), 1.0); }",
};

/** Metres that a thing is wide at most, once it is in the box. */
const FITS = 0.5;
/** Whatever isn't carried hops after it by itself: seconds that takes, and how high it goes. */
const HOP = { seconds: 0.55, high: 0.55 };
/** Where the three that are carried end up, from the middle of the bottom of the box, and how large they still are: they look out over its rim until it is shut. */
const LIES = [{ at: [-0.25, 0.3, 0.02], size: 0.95 }, { at: [0.14, 0.34, -0.08], size: 0.6 }, { at: [0.12, 0.12, 0.1], size: 0.36 }] as const;
/** Wall that has been behind everything, and what the sun has never got to on it. */
const BARE = { wall: "#cfa873", pale: "#e3c594", behind: "#b98f5c" };
/** The roll of wallpaper, in metres. */
const ROLL = { least: 0.05, most: 0.17 };

interface Parts {
  scene: THREE.Scene;
  audio: GameAudio;
  gfx: Gfx;
  /** What nobody takes: the walls, and what is behind them. */
  walls: readonly THREE.Object3D[];
  /** Nobody can look out of a hole in them any more. */
  shutHoles(): void;
  ceiling: THREE.Object3D;
  /** What is over the room, and round it. */
  forest: ForestAllRound;
  /** The lamp that hangs from it. */
  lamp: THREE.Object3D;
  duck: THREE.Object3D;
  /** The three that are carried, one after the other. */
  carried: readonly THREE.Object3D[];
  /** Where the eyes are, along the room. */
  eyesAt: number;
}
interface Packed {
  object: THREE.Object3D;
  /** How it stood before. */
  rest: { position: THREE.Vector3; scale: THREE.Vector3 };
  /** From where the object is to its middle. */
  middle: THREE.Vector3;
  size: number;
  leaves: number;
  /** Which of the three it is, if it is one. */
  trip: number;
  aside: number;
}

/** The boards under the paper, paler where something hung or stood. Its left edge is at x = 0. */
function bareWall(): Promise<THREE.Group> {
  const bench = new Workbench("bare wall").add("card", plain(new THREE.BoxGeometry(HALF * 2, CEILING, 0.012).translate(HALF, CEILING / 2, 0)), BARE.wall);
  const pale = (x: number, y: number, width: number, height: number) => bench.add("card", put(plain(new THREE.PlaneGeometry(width, height)), HALF + x, y, 0.009), BARE.pale);
  for (let i = 0; i < 12; i++) pale(-1.02 + (i % 6) * 0.43, 2.02 - Math.floor(i / 6) * 0.22, 0.37, 0.15);
  pale(WINDOW.x, WINDOW.y, WINDOW.width + 0.12, WINDOW.height + 0.12);
  pale(0.03, 1.02, 0.78, 0.5);
  pale(1.23, 1.3, 0.3, 0.32);
  bench.add("card", put(plain(new THREE.CircleGeometry(0.17, 32)), HALF + 0.06, 2.34, 0.009), BARE.pale);
  bench.add("card", put(plain(new THREE.PlaneGeometry(HALF * 2, 0.1)), HALF, 0.05, 0.009), BARE.behind);
  return bench.glue();
}
/** One unit across. The outside is the back of the paper, with the paint of the room still to be seen at its ends. */
const roll = () => new Workbench("roll of wallpaper")
  .add("matt", plain(new THREE.CylinderGeometry(1, 1, CEILING - 0.95, 20, 1).translate(0, 0.95 + (CEILING - 0.95) / 2, 0)), "#f8e6b9")
  .add("matt", plain(new THREE.CylinderGeometry(1, 1, 0.92, 20, 1).translate(0, 0.46, 0)), PAINT.teal)
  .add("matt", plain(new THREE.CylinderGeometry(1.03, 1.03, 0.06, 20, 1).translate(0, 0.94, 0)), PAINT.cream).glue();

/** Whoever gave the words away is left with the duck: a very large and polite hand puts everything into a box marked THANK YOU, and even takes the wallpaper. */
export class PackedAway {
  private readonly parts: Parts;
  private readonly smash: Smash;
  private readonly bare: THREE.Group;
  private readonly roll: THREE.Group;
  private readonly sky = new THREE.HemisphereLight("#ffe9c4", "#dca763", 0);
  private readonly sun: THREE.SpotLight;
  private readonly beam: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  /** How it all was before. */
  private readonly rest: { duck: THREE.Vector3; turn: number; lamp: number };
  private packed: readonly Packed[] = [];
  /** Which way the head is turned, once it is. */
  private turn: THREE.Quaternion | null = null;
  private age = -1;
  private turned = 0;
  private more = 0;
  private onOver: (() => void) | null = null;

  static async load(parts: Parts): Promise<PackedAway> {
    const { scene, audio, gfx } = parts;
    const [smash, bare, rolled] = await Promise.all([Smash.load(SMASHES.words!, { scene, audio, gfx, railway: null }), bareWall(), roll()]);
    return new PackedAway(parts, smash, bare, rolled);
  }
  private constructor(parts: Parts, smash: Smash, bare: THREE.Group, rolled: THREE.Group) {
    [this.parts, this.smash, this.bare, this.roll] = [parts, smash, bare, rolled];
    const { scene, duck, lamp } = parts;
    this.rest = { duck: duck.position.clone(), turn: duck.rotation.y, lamp: lamp.position.y };
    bare.position.set(-HALF, 0, BACK + 0.055);
    bare.visible = rolled.visible = false;
    const { x, z } = this.rest.duck;
    this.sun = new THREE.SpotLight("#ffe2a4", 0, COIN.from * 1.6, Math.atan(COIN.wide / COIN.from), 0.35, 2);
    this.sun.position.set(x, COIN.from, z);
    this.sun.target = duck;
    const cone = new THREE.CylinderGeometry(COIN.wide * 0.2, COIN.wide * 0.95, COIN.from, 48, 1, true).translate(0, COIN.from / 2, 0);
    this.beam = new THREE.Mesh(cone, new THREE.ShaderMaterial({ ...BEAM, uniforms: { uLight: { value: 0 } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.beam.position.set(x, 0, z);
    this.beam.visible = false;
    scene.add(this.sky, this.sun, this.beam, bare, rolled, parts.forest.object);
  }
  /** Between the box, with what is written on it, and the duck. */
  readonly look: Look = { as: "room", on: this, distance: 1.5 };
  private get middle(): number {
    return this.parts.eyesAt - EYE.z;
  }
  get isPlaying(): boolean {
    return this.age >= 0;
  }
  /** Until there is nothing left to see but the cloth. */
  start(): Promise<void> {
    this.age = 0;
    const { scene, walls, ceiling, lamp, duck, carried } = this.parts;
    const random = new Random("one by one");
    const isInWay = ({ middle, box }: RoomThing) => Math.abs(middle.x) < HALF - 0.1 && (middle.z < 0.4 || box.max.y < 0.3);
    const things = thingsIn(scene, [...walls, ceiling, lamp, duck, this.parts.forest.object, this.bare, this.roll, ...this.smash.objects]).filter(isInWay);
    const sizeOf = ({ box }: RoomThing) => box.getSize(new THREE.Vector3()).length();
    const others = things.filter(({ object }) => !carried.includes(object)).sort((a, b) => sizeOf(a) - sizeOf(b));
    const { from, until } = PACKING.follows;
    this.packed = things.map((thing) => {
      const { object, box, middle } = thing;
      const trip = carried.indexOf(object);
      const size = box.getSize(new THREE.Vector3());
      return {
        object, trip, rest: { position: object.position.clone(), scale: object.scale.clone() }, middle: middle.clone().sub(object.position), size: Math.max(size.x, size.y, size.z),
        leaves: trip < 0 ? lerp(from, until, others.indexOf(thing) / Math.max(1, others.length - 1)) : PACKING.trips[trip]!.takes, aside: random.range(-0.25, 0.25),
      };
    });
    return new Promise((over) => (this.onOver = over));
  }
  update(dt: number): void {
    if (this.age < 0) return;
    this.age += dt;
    const { age, smash, sky, sun, beam, rest, parts: { scene, gfx, ceiling, lamp, forest } } = this;
    smash.update(age, this.middle);
    const now = smash.momentAt(age);
    const isStill = gfx.reducedMotion;

    const lifted = smoothstep(LIFTS.from, LIFTS.until, now) ** 2 * LIFTS.high;
    ceiling.position.y = lifted;
    lamp.position.y = rest.lamp + lifted;
    ceiling.visible = lamp.visible = lifted < LIFTS.high;
    const open = smoothstep(LIFTS.from, LIFTS.until + 0.5, now);
    const alone = smoothstep(PACKING.leaves + 0.2, PACKING.alone + 0.5, now);
    const lit = ([dark, day, evening]: readonly [number, number, number]) => lerp(lerp(dark, day, open), evening, alone);
    gfx.grey = 1 - open;
    gfx.exposure = lit(LIGHT.exposure);
    scene.environmentIntensity = lit(LIGHT.room);
    forest.object.visible = lifted > 0;
    if (lifted > 0) forest.placeAt(this.parts.eyesAt, 0);
    sky.intensity = lit(LIGHT.sky);
    sun.intensity = LIGHT.beam * alone;
    beam.visible = alone > 0;
    beam.material.uniforms.uLight!.value = 0.3 * alone;

    // Every picture is there at once, in the dark between two of them.
    this.turned = isStill ? 1 : approach(this.turned, 1, 2.2, dt);
    const sees = SEES[gfx.camera.aspect < 1 ? "tall" : "wide"];
    const more = now > PACKING.alone ? sees.duck : now > 0.6 ? sees.box : sees.all;
    this.more = isStill ? more : approach(this.more, more, 3.5, dt);
    if (smash.isOver) this.onOver?.();
  }
  /** Last of all in every frame: whoever stands or moves by themselves goes into the box as well. */
  keepPacked(): void {
    if (this.age < 0) return;
    const now = this.smash.momentAt(this.age);
    for (const thing of this.packed) this.pack(thing, now);
    this.takeWallpaper(now);
    this.moveDuck(now);
  }
  private pack({ object, rest, middle, size, leaves, trip, aside }: Packed, now: number): void {
    if (now < leaves) return;
    const gone = now > PACKING.shuts + 0.12;
    object.visible = !gone && (trip >= 0 || now < leaves + HOP.seconds);
    if (!object.visible) return;
    const place = (at: THREE.Vector3, share: number) => {
      object.scale.copy(rest.scale).multiplyScalar(share);
      object.position.copy(at).addScaledVector(middle, -share);
    };
    const from = rest.position.clone().add(middle);
    if (trip < 0) {
      const t = (now - leaves) / HOP.seconds;
      const to = new THREE.Vector3(BOX.x + aside, REMOVAL_BOX.height * 0.45, BOX.z + aside * 0.4);
      const at = from.lerp(to, smoothstep(0, 0.85, t));
      at.y += Math.sin(clamp(t, 0, 1) * Math.PI) * HOP.high;
      return place(at, lerp(1, Math.min(1, FITS / size) * 0.6, smoothstep(0.1, 0.8, t)));
    }
    const { takes, drops } = PACKING.trips[trip]!;
    const pinch = (moment: number) => {
      const { x, y, z } = movedBy(TAKES, moment, "open")!.place;
      return new THREE.Vector3(x, y, this.middle - z);
    };
    const { at, size: fits } = LIES[trip]!;
    const share = lerp(1, fits, smoothstep(takes + 0.12, drops, now));
    const held = pinch(Math.min(now, drops)).add(from.sub(pinch(takes)).multiplyScalar(share));
    const shut = smoothstep(PACKING.shuts - 0.1, PACKING.shuts + 0.1, now);
    const lies = new THREE.Vector3(BOX.x + at[0], lerp(at[1] + (trip === 2 ? 0 : 0.18), 0.2, shut), BOX.z + at[2]);
    place(held.lerp(lies, smoothstep(drops, drops + 0.18, now) ** 2), share * lerp(1, 0.6, shut));
  }
  /** From one end of the wall to the other, and then into the box with the rest. */
  private takeWallpaper(now: number): void {
    const { bare, roll } = this;
    const { peels, peeled, shuts } = PACKING;
    const share = smoothstep(peels, peeled, now);
    if (share > 0 && !bare.visible) this.parts.shutHoles();
    bare.visible = share > 0;
    bare.scale.x = Math.max(0.001, share);
    roll.visible = share > 0 && now < shuts;
    const thick = lerp(ROLL.least, ROLL.most, Math.sqrt(share));
    const goes = smoothstep(peeled, shuts - 0.05, now);
    const size = lerp(1, 0.42, goes);
    roll.scale.set(thick * size, size, thick * size);
    roll.position.set(lerp(lerp(-HALF, HALF - thick, share), BOX.x + 0.3, goes), Math.sin(goes * Math.PI) * 0.4, lerp(BACK + 0.06 + thick, BOX.z, goes));
  }
  /** It stood on the desk. */
  private moveDuck(now: number): void {
    const { rest, parts: { duck } } = this;
    const { falls, returns, goes, alone } = PACKING;
    const drop = clamp((now - falls) / 0.4, 0, 1);
    duck.position.y = rest.duck.y * (1 - drop * drop);
    const landed = now - falls - 0.4;
    // It is made of rubber, and somebody has just touched its head.
    const landing = landed < 0 ? 0 : 0.45 * Math.exp(-landed * 5) * Math.cos(landed * 15);
    const size = 1 - landing - 0.16 * smoothstep(returns - 0.05, returns + 0.05, now) * (1 - smoothstep(returns + 0.2, returns + 0.35, now));
    const wide = 1 / Math.sqrt(clamp(size, 0.3, 2));
    duck.scale.set(wide, size, wide);
    // Facing us, then after the hand that goes, and then us again.
    duck.rotation.y = rest.turn * (1 - smoothstep(falls, falls + 0.4, now)) + 0.9 * smoothstep(alone - 0.4, alone, now) * (1 - smoothstep(goes + 0.1, goes + 0.35, now));
  }
  /** Turns the head to whatever there is to see. */
  leadEyes(camera: THREE.PerspectiveCamera, position: THREE.Vector3, quaternion: THREE.Quaternion, dt: number): void {
    const { lookAt } = this.smash;
    if (this.age < 0 || !lookAt) return;
    const goal = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(position, lookAt, new THREE.Vector3(0, 1, 0)));
    this.turn ??= quaternion.clone();
    this.turn.slerp(goal, this.parts.gfx.reducedMotion ? 1 : 1 - Math.exp(-3.2 * dt));
    quaternion.copy(this.turn);
    camera.fov += this.more * this.turned;
    camera.updateProjectionMatrix();
  }
  dispose(): void {
    this.smash.dispose();
    this.parts.forest.dispose();
  }
}

import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";
import { approach, clamp, lerp, smoothstep } from "../engine/math.ts";
import { EYE, Smash } from "./smash/smash.ts";
import { HOLE_IN_LID, SHOEBOX, SMASHES } from "./smash/smashes.ts";

/** Seconds that the ceiling takes to go up, and how far that is. */
const LIFTS = { from: 0.25, until: 1.05, high: 7 };
const ABOVE = new THREE.Color("#f3c27c");
/** In the dark, and with the ceiling off. */
const LIGHT = { room: [0.004, 0.3], exposure: [0.5, 0.8], sky: 1.5, beam: 26 } as const;
/** Degrees that the eye sees: all of it, the duck, and the duck with a hole over it. */
const SEES = { all: 62, duck: 40, sun: 74 };
/** Metres across, on the desk. */
const COIN = 0.24;

/** Thick in the middle and nothing at its rim, or it would be a paper cone. Brightest where it comes in, and gone just before the duck. */
const BEAM = {
  vertexShader: "varying vec3 vNormalSeen; varying vec3 vSeen; varying vec2 vAlong; void main() { vec4 seen = modelViewMatrix * vec4(position, 1.0); vSeen = seen.xyz; vNormalSeen = normalMatrix * normal; vAlong = uv; gl_Position = projectionMatrix * seen; }",
  fragmentShader: "uniform float uLight; varying vec3 vNormalSeen; varying vec3 vSeen; varying vec2 vAlong; void main() { float thick = pow(abs(dot(normalize(vNormalSeen), normalize(vSeen))), 2.4); gl_FragColor = vec4(vec3(1.0, 0.8, 0.45) * uLight * thick * smoothstep(0.02, 0.45, vAlong.y) * mix(0.45, 1.0, vAlong.y), 1.0); }",
};

interface Parts {
  scene: THREE.Scene;
  audio: GameAudio;
  gfx: Gfx;
  ceiling: THREE.Object3D;
  /** The lamp that hangs from it. */
  lamp: THREE.Object3D;
  duck: THREE.Object3D;
  /** Where the eyes are, along the room. */
  eyesAt: number;
}

/** Whoever gave the words away is put somewhere very safe: the room is a shoebox, and it gets its lid. Nothing breaks. */
export class PackedAway {
  private readonly parts: Parts;
  private readonly smash: Smash;
  private readonly sky = new THREE.HemisphereLight("#ffe9c4", "#dca763", 0);
  private readonly sun: THREE.SpotLight;
  private readonly beam: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  /** How it all was before. */
  private readonly rest: { duck: number; lamp: number; dark: THREE.Color };
  /** Which way the head is turned, once it is. */
  private turn: THREE.Quaternion | null = null;
  private age = -1;
  private turned = 0;
  private fov = SEES.all;
  private onOver: (() => void) | null = null;

  static async load(parts: Parts): Promise<PackedAway> {
    const { scene, audio, gfx } = parts;
    return new PackedAway(parts, await Smash.load(SMASHES.words!, { scene, audio, gfx, railway: null }));
  }
  private constructor(parts: Parts, smash: Smash) {
    [this.parts, this.smash] = [parts, smash];
    const { scene, duck, lamp } = parts;
    this.rest = { duck: duck.rotation.y, lamp: lamp.position.y, dark: (scene.background as THREE.Color).clone() };
    // From the hole, whose place is counted from the wagon that there would be on a railway.
    const from = new THREE.Vector3(HOLE_IN_LID.x, HOLE_IN_LID.y, this.middle - HOLE_IN_LID.z);
    const high = from.y - duck.position.y;
    this.sun = new THREE.SpotLight("#ffe2a4", 0, 4, Math.atan(COIN / high), 0.35, 2);
    this.sun.position.copy(from);
    this.sun.target = duck;
    const cone = new THREE.CylinderGeometry(COIN * 0.16, COIN * 0.95, high, 48, 1, true).translate(0, from.y - high / 2, 0);
    this.beam = new THREE.Mesh(cone, new THREE.ShaderMaterial({ ...BEAM, uniforms: { uLight: { value: 0 } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.beam.position.set(from.x, 0, from.z);
    this.beam.visible = false;
    scene.add(this.sky, this.sun, this.beam);
  }
  private get middle(): number {
    return this.parts.eyesAt - EYE.z;
  }
  /** Whatever is taller than the duck would stick out through it. */
  get isLidOnDesk(): boolean {
    const now = this.smash.momentAt(this.age);
    return now > SHOEBOX.lands - 0.12 && now < SHOEBOX.lifts + 0.12;
  }
  get isPlaying(): boolean {
    return this.age >= 0;
  }
  /** Until there is nothing left to see but the cloth. */
  start(): Promise<void> {
    this.age = 0;
    return new Promise((over) => (this.onOver = over));
  }
  update(dt: number): void {
    if (this.age < 0) return;
    this.age += dt;
    const { age, smash, sky, sun, beam, rest, parts: { scene, gfx, ceiling, lamp, duck } } = this;
    smash.update(age, this.middle);
    const now = smash.momentAt(age);
    const isStill = gfx.reducedMotion;

    const lifted = smoothstep(LIFTS.from, LIFTS.until, now) ** 2 * LIFTS.high;
    ceiling.position.y = lifted;
    lamp.position.y = rest.lamp + lifted;
    ceiling.visible = lamp.visible = lifted < LIFTS.high;
    const open = smoothstep(LIFTS.from, LIFTS.until + 0.5, now) * (1 - smoothstep(SHOEBOX.closes, SHOEBOX.shut, now));
    gfx.grey = 1 - smoothstep(LIFTS.from, LIFTS.until + 0.5, now);
    gfx.exposure = lerp(...LIGHT.exposure, open);
    scene.environmentIntensity = lerp(...LIGHT.room, open);
    scene.background = new THREE.Color().lerpColors(rest.dark, ABOVE, open);
    sky.intensity = LIGHT.sky * open;

    const shines = smoothstep(SHOEBOX.sun, SHOEBOX.sun + 0.6, now);
    sun.intensity = LIGHT.beam * shines;
    beam.visible = shines > 0;
    beam.material.uniforms.uLight!.value = 0.34 * shines;
    this.moveDuck(duck, now);

    // Every picture is there at once, in the dark between two of them.
    this.turned = isStill ? 1 : approach(this.turned, 1, 2.2, dt);
    const sees = now > SHOEBOX.shut + 0.6 ? SEES.sun : now > SHOEBOX.lands - 0.35 && now < SHOEBOX.closes ? SEES.duck : SEES.all;
    this.fov = isStill ? sees : approach(this.fov, sees, 3.5, dt);
    if (smash.isOver) this.onOver?.();
  }
  /** It is made of rubber. */
  private moveDuck(duck: THREE.Object3D, now: number): void {
    const { lands, pushes, lifts, turns } = SHOEBOX;
    const sat = smoothstep(lands - 0.05, lands + 0.05, now) * 0.45 + smoothstep(pushes, pushes + 0.12, now) * 0.17;
    const since = now - lifts;
    const tall = since < 0 ? 1 - sat : 1 - 0.62 * Math.exp(-since * 5) * Math.cos(since * 17);
    // Once more in the sun, because it likes it there.
    const likes = clamp((now - SHOEBOX.squeaks) / 0.4, 0, 1);
    const size = tall * (1 - 0.14 * Math.sin(likes * Math.PI));
    const wide = 1 / Math.sqrt(clamp(size, 0.3, 2));
    duck.scale.set(wide, size, wide);
    duck.rotation.y = this.rest.duck + smoothstep(turns.from, turns.until, now) * (Math.PI * 2 - this.rest.duck + SHOEBOX.faces);
  }
  /** Turns the head to whatever there is to see. */
  leadEyes(camera: THREE.PerspectiveCamera, position: THREE.Vector3, quaternion: THREE.Quaternion, dt: number): void {
    const { lookAt } = this.smash;
    if (this.age < 0 || !lookAt) return;
    const goal = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(position, lookAt, new THREE.Vector3(0, 1, 0)));
    this.turn ??= quaternion.clone();
    this.turn.slerp(goal, this.parts.gfx.reducedMotion ? 1 : 1 - Math.exp(-3.2 * dt));
    quaternion.copy(this.turn);
    camera.fov = lerp(camera.fov, camera.fov + this.fov - SEES.all, this.turned);
    camera.updateProjectionMatrix();
  }
  dispose(): void {
    this.smash.dispose();
  }
}

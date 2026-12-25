import * as THREE from "three";
import { approach, clamp, smoothstep } from "../engine/math.ts";

/** Metres of blanket. Its lower edge is off the floor. */
export const BLANKET = { width: 3.3, height: 3.35, above: 0.34 } as const;
/** A shadow is bigger than whoever throws it, since the sun is low. */
const BIGGER = 1.35;
/** They face away from the window, so what is measured from the left is drawn from here to the left. */
const FACES_LEFT_FROM = 3.73;
/** Where the child is behind it. */
const KNEELING_AT = 1.8;
const TOWER_AT = 2.5;
const BLOCK = 0.3;
const HIGHEST = 4;
const LEAVES_IN = 0.7;
/** Seconds to lift one block and put it down. */
const ONE_BLOCK = 3.4;
const HUM = { quiet: 0.05, note: 0.42, between: 5 } as const;
/** Steps of a major scale from C, for somebody humming to themselves. Null is a breath. */
const TUNE = [4, 4, 5, 7, null, 7, 5, 4, 2, null, 0, 0, 2, 4, null, 2, 0] as const;

const fragmentShader = /* glsl */ `
varying vec2 vUv;
uniform float uBlocks, uGone;
uniform vec2 uHead, uNear, uFar;
uniform vec3 uHeld;
float capsule(vec2 p, vec2 a, vec2 b, float r) {
  vec2 pa = p - a, ba = b - a;
  return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)) - r;
}
float box(vec2 p, vec2 half_) { vec2 d = abs(p) - half_; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - 0.02; }
float both(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
/** An arm with a mitten on it, and a thumb. */
float arm(vec2 p, vec2 shoulder, vec2 hand, float bend) {
  vec2 elbow = (shoulder + hand) * 0.5 + vec2(hand.y - shoulder.y, shoulder.x - hand.x) * bend;
  vec2 way = normalize(hand - elbow), side = vec2(-way.y, way.x);
  float d = both(capsule(p, shoulder, elbow, 0.085), capsule(p, elbow, hand, 0.06), 0.08);
  for (int i = -1; i < 3; i++) d = min(d, capsule(p, hand, hand + normalize(way + side * (float(i) - 0.5) * 0.36) * 0.17, 0.026));
  return min(d, min(length(p - hand) - 0.08, capsule(p, hand, hand + normalize(way * 0.5 - side) * 0.14, 0.03)));
}
float shade(float d, float soft) { return 1.0 - smoothstep(-soft, soft, d); }
void main() {
  vec2 p = vUv * vec2(${BLANKET.width.toFixed(2)}, ${BLANKET.height.toFixed(2)}) / ${BIGGER.toFixed(2)};
  p.x = ${FACES_LEFT_FROM.toFixed(2)} - p.x;
  // The folds bend the shadow with them.
  float fold = sin(p.x * 7.0 + sin(p.y * 1.3) * 0.7) * 0.5 + 0.5;
  p.x += (fold - 0.5) * 0.045;
  // They get up and run, and the tower that they were building stays.
  vec2 child = p + vec2(uGone * 3.2, uGone * -0.5);
  vec2 q = child - uHead;
  // Round, with a button of a nose towards the blocks, and hair that nobody has combed.
  float head = both(length(q * vec2(0.95, 1.0)) - 0.29, length(q - vec2(0.3, -0.04)) - 0.035, 0.05);
  for (int i = 0; i < 5; i++) { float a = 0.95 + float(i) * 0.42; head = both(head, length(q - vec2(cos(a), sin(a)) * 0.27) - 0.085, 0.03); }
  head = both(head, capsule(q, vec2(-0.08, 0.32), vec2(-0.2, 0.37), 0.035), 0.08);
  vec2 neck = uHead + vec2(-0.04, -0.34);
  float body = both(head, capsule(child, neck + vec2(0.0, -0.1), vec2(${KNEELING_AT.toFixed(2)} - 0.12, 0.05), 0.22), 0.1);
  body = both(body, capsule(child, vec2(${KNEELING_AT.toFixed(2)} - 0.4, -0.05), vec2(${KNEELING_AT.toFixed(2)} + 0.15, -0.02), 0.16), 0.1);
  float hands = min(arm(child, neck + vec2(0.14, -0.1), uNear, 0.28), arm(child, neck + vec2(-0.14, -0.1), uFar, -0.28));
  float blocks = uHeld.z > 0.5 ? box(p - uHeld.xy, vec2(${(BLOCK / 2 - 0.03).toFixed(3)})) : 1.0;
  for (int i = 0; i < ${HIGHEST + 1}; i++) if (float(i) < uBlocks) blocks = min(blocks, box(p - vec2(${TOWER_AT.toFixed(2)} + sin(float(i) * 2.4) * 0.03, (float(i) + 0.5) * ${BLOCK.toFixed(2)} - 0.2), vec2(${(BLOCK / 2 - 0.03).toFixed(3)})));
  // Whatever touches the cloth has an edge, and whatever is further back hasn't.
  float dark = max(shade(body, 0.035), max(shade(hands, 0.018), shade(blocks, 0.02)));

  float along = step(0.5, fract(p.x / 0.44)), up = step(0.5, fract(p.y / 0.44));
  vec3 cloth = mix(vec3(1.0, 0.68, 0.3), vec3(1.0, 0.36, 0.16), (along + up) * 0.3);
  float sun = 0.2 + 0.32 * exp(-dot(p - vec2(1.8, 1.4), p - vec2(1.8, 1.4)) * 0.5);
  float hem = 1.0 - 0.3 * smoothstep(0.09, 0.07, p.y);
  vec3 color = cloth * sun * hem * (0.82 + 0.24 * fold);
  gl_FragColor = vec4(mix(color, cloth * vec3(0.05, 0.03, 0.06), dark * 0.95), 1.0);
}`;

/** Whoever built all of this, as the sun sees them, until they come out. */
export class ChildBehindBlanket {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly isStill: boolean;
  private time = 0;
  private waving = 0;
  private isLeaving = false;
  private gone = 0;
  private readonly hum: { gain: GainNode; tone: OscillatorNode; stop: () => void };
  private note = 0;
  private noteIn: number = HUM.between;

  constructor(sounds: AudioNode, isStill: boolean) {
    this.isStill = isStill;
    const geometry = new THREE.PlaneGeometry(BLANKET.width, BLANKET.height, 48, 1);
    const position = geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) position.setZ(i, Math.sin(position.getX(i) * 7) * 0.05);
    geometry.translate(0, BLANKET.above + BLANKET.height / 2, 0);
    const vector = () => ({ value: new THREE.Vector2() });
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        uniforms: { uBlocks: { value: 1 }, uGone: { value: 0 }, uHead: vector(), uNear: vector(), uFar: vector(), uHeld: { value: new THREE.Vector3() } },
        vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader,
        side: THREE.DoubleSide,
      }),
    );
    const { context } = sounds;
    const [gain, soft, tone, shake, depth] = [context.createGain(), context.createBiquadFilter(), context.createOscillator(), context.createOscillator(), context.createGain()];
    gain.gain.value = 0;
    [soft.type, soft.frequency.value] = ["lowpass", 720];
    tone.type = "triangle";
    [shake.frequency.value, depth.gain.value] = [5.2, 5];
    shake.connect(depth).connect(tone.frequency);
    tone.connect(soft).connect(gain).connect(sounds);
    tone.start();
    shake.start();
    this.hum = {
      gain, tone,
      stop: () => {
        tone.stop();
        shake.stop();
        gain.disconnect();
      },
    };
  }

  /** They get up and run out from behind it. */
  leave(): void {
    this.isLeaving = true;
  }
  /** `isSeen` is while the lamp is on them, and `isListening` while anybody speaks. */
  update(dt: number, { isSeen, isSpeaking, isListening, isNear }: { isSeen: boolean; isSpeaking: boolean; isListening: boolean; isNear: boolean }): void {
    this.time += dt;
    this.waving = approach(this.waving, isSeen || isSpeaking ? 1 : 0, 6, dt);
    this.gone = clamp(this.gone + (this.isLeaving ? dt / LEAVES_IN : 0), 0, 1);
    this.mesh.material.uniforms["uGone"]!.value = this.gone ** 1.6;
    this.move();
    this.sing(dt, isNear && !isListening && !this.isLeaving);
  }
  private move(): void {
    const { time, waving } = this;
    const uniforms = this.mesh.material.uniforms as { uBlocks: { value: number } } & Record<"uHead" | "uNear" | "uFar", { value: THREE.Vector2 }> & { uHeld: { value: THREE.Vector3 } };
    const sway = this.isStill ? 0.3 : 1;
    const turn = Math.floor(time / ONE_BLOCK);
    const part = (time / ONE_BLOCK) % 1;
    // Up to the top, and then taken down again one at a time, to be built better.
    const step = turn % (HIGHEST * 2);
    const isBuilding = step < HIGHEST;
    const standing = isBuilding ? step : HIGHEST * 2 - step;
    const top = (isBuilding ? standing : standing - 1) * BLOCK - 0.05;
    const carried = isBuilding ? smoothstep(0.2, 0.62, part) : 1 - smoothstep(0.38, 0.8, part);
    const isHeld = !this.isLeaving && (isBuilding ? part > 0.12 && part < 0.68 : part > 0.32 && part < 0.88);
    const [x, y] = [1.4 + (TOWER_AT - 1.4) * carried, 0.12 + (top - 0.12) * carried + Math.sin(carried * Math.PI) * 0.3];
    uniforms.uBlocks.value = isBuilding ? standing + (part >= 0.68 ? 1 : 0) : standing - (part > 0.32 ? 1 : 0);
    uniforms.uHeld.value.set(x, y, isHeld ? 1 : 0);
    uniforms.uHead.value.set(KNEELING_AT - 0.06 + (carried - 0.5) * 0.12 * sway, 1.5 + Math.sin(time * 1.7) * 0.018 * sway + (top - 0.3) * 0.12);
    uniforms.uNear.value.set(x - 0.14, y + 0.12);
    uniforms.uFar.value.set(1.45 + Math.sin(time * 0.8) * 0.05, 0.62).lerp(new THREE.Vector2(1.45 + Math.sin(time * 5) * 0.09 * sway, 1.98), waving);
  }
  private sing(dt: number, isSinging: boolean): void {
    const { gain, tone } = this.hum;
    const { currentTime } = gain.context;
    this.noteIn -= dt;
    if (!isSinging) {
      gain.gain.setTargetAtTime(0, currentTime, 0.08);
      this.noteIn = Math.max(this.noteIn, 1.2);
      return;
    }
    if (this.noteIn > 0) return;
    const step = TUNE[this.note];
    this.note = (this.note + 1) % TUNE.length;
    this.noteIn = this.note === 0 ? HUM.between : HUM.note;
    if (step !== null && step !== undefined) tone.frequency.setTargetAtTime(330 * 2 ** (step / 12), currentTime, 0.03);
    gain.gain.setTargetAtTime(step === null || this.note === 0 ? 0 : HUM.quiet, currentTime, clamp(HUM.note / 5, 0.03, 0.1));
  }
  dispose(): void {
    this.hum.stop();
  }
}

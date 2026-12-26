import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { FULLSCREEN_VERTEX, IS_OUTSIDE } from "./raytrace-shaders.ts";

/** Things that stay sharp wherever the eye is, because somebody has to read or press them. */
export const MOST_KEPT = 8;
export interface Kept {
  /** In the world. */
  at: THREE.Vector3;
  radius: number;
  /** 0 to 1. */
  share: number;
}
export interface FocusSettings {
  /** The softened picture is this many times smaller. */
  smaller: number;
  taps: number;
}
/** The radius of what is as soft as it gets, in heights of the picture. */
const SOFTEST = 0.016;
/** Below this many pixels nobody could tell. */
const VISIBLE = 0.6;

/** Signed: below zero is nearer than what is looked at. In pixels of the picture. */
const SOFTNESS = /* glsl */ `
uniform sampler2D tDepth, tPaint;
uniform vec2 uNearFar, uLens;
/** Of what is nearer than the focus and of what is further, in pixels. */
uniform vec2 uSoftest;
uniform float uFocus, uIsOut;
/** In view space, and their radius. */
uniform vec4 uKept[MOST_KEPT];
uniform float uKeptShare[MOST_KEPT];
${IS_OUTSIDE}
float metresAt(vec2 uv) { return uNearFar.x * uNearFar.y / (uNearFar.y - texture(tDepth, uv).r * (uNearFar.y - uNearFar.x)); }
/** 1 for what has to stay sharp. */
float keptAt(vec2 uv, float depth) {
  // What is this near is held up to be read: src/world/cue-card.ts.
  if (depth < 0.9) return 1.0;
  vec3 view = vec3((uv * 2.0 - 1.0) * uLens * depth, -depth);
  float kept = 0.0;
  for (int i = 0; i < MOST_KEPT; i++) kept = max(kept, uKeptShare[i] * smoothstep(1.3, 1.0, distance(view, uKept[i].xyz) / uKept[i].w));
  return kept;
}
float softness(vec2 uv, float depth, float kept) {
  // The wood hangs right behind its hole. It says so in its paint, and is as sharp as its own pictures.
  if (uIsOut > 0.4 && isOutside(texture(tPaint, uv).a)) kept = max(kept, smoothstep(0.4, 0.9, uIsOut));
  // As a lens does it, but for a wide stretch around the focus that is perfectly sharp. Whoever looks out has all of the room soft: the end of a long line would be nearly as sharp as the garden.
  return (1.0 - kept) * (depth > uFocus ? uSoftest.y * clamp((1.0 - uFocus / depth - 0.25) / 0.6, 0.0, 1.0) : -uSoftest.x * max(pow(clamp((1.0 / depth - 1.3 / uFocus) * 1.1, 0.0, 1.0), 0.6), 0.45 * smoothstep(0.4, 0.9, uIsOut)));
}
`;
/** How much of the softened picture shows for a softness in pixels. A little of it is a gentle haze: it can't be sharper than its own pixels. */
const SHOWS = /* glsl */ `
uniform float uSmaller;
float shows(float pixels) { return smoothstep(0.4, 0.8 + 1.2 * uSmaller, pixels); }
`;
/** Of four places in the picture the softest counts, and the colours of the others hardly do: a line of ink belongs to one side or the other. */
const SHRINK = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tColor;
uniform vec2 uPixel;
${SOFTNESS}
void main() {
  vec4 parts[4];
  float most = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 at = vUv + (vec2(i & 1, i >> 1) - 0.5) * 0.5 * uPixel;
    float depth = metresAt(at);
    parts[i] = vec4(texture(tColor, at).rgb, softness(at, depth, keptAt(at, depth)));
    if (abs(parts[i].a) > abs(most)) most = parts[i].a;
  }
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 color = parts[i].rgb;
    // A speck of dust in the sun would come out as a ring.
    float weight = (abs(parts[i].a - most) < 0.3 * abs(most) + 0.1 ? 1.0 : 0.03) / (1.0 + max(color.r, max(color.g, color.b)));
    sum += vec4(color, 1.0) * weight;
  }
  colorOut = vec4(sum.rgb / sum.a, most);
}
`;
/** What is far and what is near, each weighed by itself. The share of the near is what covers a pixel. */
const BLUR = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tSmall;
uniform vec2 uPixel;
/** The furthest that anything reaches now, in pixels of this picture. One of them is uSmaller of the whole one. */
uniform float uReach;
${SHOWS}
void main() {
  vec4 middle = textureLod(tSmall, vUv, 0.0);
  vec4 far = vec4(0.0), near = vec4(0.0), behind = vec4(0.0);
  for (int i = 0; i < TAPS; i++) {
    float away = sqrt((float(i) + 0.5) / float(TAPS)) * uReach, angle = float(i) * 2.39996323;
    vec4 tap = textureLod(tSmall, vUv + vec2(cos(angle), sin(angle)) * away * uPixel, 0.0);
    float soft = tap.a / uSmaller;
    // Something soft behind something sharp stays behind it, and a sharp thing doesn't leak into the haze.
    far += vec4(tap.rgb, 1.0) * clamp(max(min(soft, middle.a / uSmaller), 0.0) - away + 1.0, 0.0, 1.0);
    // It is spread thinner the further it reaches.
    float wide = max(-soft, 1.0);
    near += vec4(tap.rgb, 1.0) * shows(-tap.a) * clamp(wide - away + 1.0, 0.0, 1.0) * (uReach * uReach) / (wide * wide);
    behind += vec4(tap.rgb, 1.0) * step(middle.a * 0.5, tap.a);
  }
  vec3 back = far.a > 0.0 ? far.rgb / far.a : behind.a > 0.0 ? behind.rgb / behind.a : middle.rgb;
  float covers = clamp(near.a / float(TAPS), 0.0, 1.0);
  colorOut = vec4(near.a > 0.0 ? mix(back, near.rgb / near.a, covers) : back, covers);
}
`;
/** Closes the gaps between the taps. */
const FILL = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tBlurred;
uniform vec2 uPixel;
void main() {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 4; i++) sum += textureLod(tBlurred, vUv + (vec2(i & 1, i >> 1) - 0.5) * 1.5 * uPixel, 0.0);
  colorOut = sum * 0.25;
}
`;
const LAY_OVER = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tFilled;
${SHOWS}${SOFTNESS}
void main() {
  vec4 soft = texture(tFilled, vUv);
  float depth = metresAt(vUv), kept = keptAt(vUv, depth);
  // The edge of a near thing lies over what is behind it, though that is sharp. Never over what has to be read.
  float over = smoothstep(0.02, 0.5, soft.a) * (1.0 - kept);
  colorOut = vec4(soft.rgb, max(shows(abs(softness(vUv, depth, kept))), over));
}
`;

/** The shallow focus of a lens held close to something small. It is what makes a model look like one. */
export class Focus {
  private readonly settings: FocusSettings;
  private readonly targets = Array.from({ length: 3 }, () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
  private readonly shared = {
    ...{ tDepth: { value: null as THREE.Texture | null }, tPaint: { value: null as THREE.Texture | null }, uIsOut: { value: 0 }, uNearFar: { value: new THREE.Vector2() }, uLens: { value: new THREE.Vector2() }, uSoftest: { value: new THREE.Vector2() }, uFocus: { value: 6 } },
    ...{ uPixel: { value: new THREE.Vector2() }, uReach: { value: 1 }, uSmaller: { value: 2 }, uKept: { value: Array.from({ length: MOST_KEPT }, () => new THREE.Vector4(0, 0, 0, 1)) }, uKeptShare: { value: new Float32Array(MOST_KEPT) } },
  };
  private readonly shrink: THREE.ShaderMaterial;
  private readonly passes: readonly (readonly [THREE.ShaderMaterial, THREE.WebGLRenderTarget | null])[];
  private readonly quad = new FullScreenQuad();
  private height = 1;

  constructor(settings: FocusSettings) {
    this.settings = settings;
    const [small, blurred, filled] = this.targets as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
    const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, options: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, fragmentShader, uniforms: { ...this.shared, ...uniforms }, defines: { TAPS: settings.taps, MOST_KEPT }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...options });
    this.shrink = pass(SHRINK, { tColor: { value: null } });
    this.passes = [
      [this.shrink, small],
      [pass(BLUR, { tSmall: { value: small.texture } }), blurred],
      [pass(FILL, { tBlurred: { value: blurred.texture } }), filled],
      // Over the picture itself.
      [pass(LAY_OVER, { tFilled: { value: filled.texture } }, { blending: THREE.NormalBlending, transparent: true }), null],
    ];
    this.shared.uSmaller.value = settings.smaller;
  }
  setSize(width: number, height: number): void {
    const { smaller } = this.settings;
    this.height = height;
    const [across, down] = [Math.ceil(width / smaller), Math.ceil(height / smaller)];
    for (const target of this.targets) target.setSize(across, down);
    this.shared.uPixel.value.set(1 / across, 1 / down);
  }
  /** Softens `target` in place. `near` and `far` are shares of the softest there is. It costs nothing where nothing would be soft. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, target: THREE.WebGLRenderTarget, drawn: { depthTexture: THREE.Texture; paintTexture: THREE.Texture }, { distance, near, far, outside }: { distance: number; near: number; far: number; outside: number }, kept: readonly Kept[]): void {
    const { shared } = this;
    const most = Math.max(near, far) * SOFTEST * this.height;
    if (most < VISIBLE) return;
    shared.tDepth.value = drawn.depthTexture;
    shared.tPaint.value = drawn.paintTexture;
    shared.uIsOut.value = outside;
    shared.uNearFar.value.set(camera.near, camera.far);
    shared.uLens.value.set(camera.projectionMatrixInverse.elements[0]!, camera.projectionMatrixInverse.elements[5]!);
    shared.uSoftest.value.set(near, far).multiplyScalar(SOFTEST * this.height);
    shared.uFocus.value = distance;
    shared.uReach.value = Math.max(1, most / this.settings.smaller);
    for (const [i, place] of shared.uKept.value.entries()) {
      const one = kept[i];
      shared.uKeptShare.value[i] = one?.share ?? 0;
      if (!one) continue;
      const { x, y, z } = view.copy(one.at).applyMatrix4(camera.matrixWorldInverse);
      place.set(x, y, z, one.radius);
    }
    this.shrink.uniforms["tColor"]!.value = target.texture;
    const { autoClear } = renderer;
    renderer.autoClear = false;
    for (const [material, to] of this.passes) {
      this.quad.material = material;
      renderer.setRenderTarget(to ?? target);
      this.quad.render(renderer);
    }
    renderer.autoClear = autoClear;
  }
  dispose(): void {
    for (const target of this.targets) target.dispose();
    for (const [material] of this.passes) material.dispose();
    this.quad.dispose();
  }
}
const view = new THREE.Vector3();

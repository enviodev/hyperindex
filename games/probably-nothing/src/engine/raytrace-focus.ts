import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { FULLSCREEN_VERTEX } from "./raytrace-shaders.ts";

/** Signed: below zero is nearer than the focus. 1 is as soft as it gets. */
const SOFTNESS = /* glsl */ `
uniform vec2 uNearFar;
uniform float uFocus, uAperture;
float softness(float deviceDepth) {
  float depth = uNearFar.x * uNearFar.y / (uNearFar.y - deviceDepth * (uNearFar.y - uNearFar.x));
  // What is this near is held up to be read: src/world/cue-card.ts.
  if (depth < 0.9) return 0.0;
  float circle = uAperture * (1.0 / uFocus - 1.0 / depth);
  // A real lens hardly blurs what is far behind the focus. A picture of a toy does.
  if (circle > 0.0) circle *= 3.0;
  // A stretch either side of the focus stays perfectly sharp.
  return clamp(sign(circle) * max(abs(circle) - 0.1, 0.0), -1.0, 1.0);
}
`;
const HALVE = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tColor, tDepth;
${SOFTNESS}
void main() {
  vec3 color = texture(tColor, vUv).rgb;
  colorOut = vec4(color * min(1.0, 12.0 / max(max(color.r, color.g), max(color.b, 1e-4))), softness(texture(tDepth, vUv).r));
}
`;
const BLUR = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tHalf;
uniform float uRadius;
void main() {
  vec2 pixel = 1.0 / vec2(textureSize(tHalf, 0));
  vec4 middle = textureLod(tHalf, vUv, 0.0);
  vec4 sum = vec4(middle.rgb, abs(middle.a));
  float total = 1.0;
  for (int i = 1; i <= TAPS; i++) {
    float part = sqrt(float(i) / float(TAPS)), angle = float(i) * 2.39996323;
    vec4 tap = textureLod(tHalf, vUv + vec2(cos(angle), sin(angle)) * part * uRadius * pixel, 0.0);
    // A pixel only reaches as far as its own softness, so sharp things don't leak into the haze.
    // Something soft behind something sharp stays behind it.
    float reach = tap.a > middle.a ? min(tap.a, max(abs(middle.a), 0.0)) : abs(tap.a);
    float weight = smoothstep(-0.12, 0.12, reach - part * 0.85);
    sum += vec4(tap.rgb, abs(tap.a)) * weight;
    total += weight;
  }
  colorOut = sum / total;
}
`;
const LAY_OVER = /* glsl */ `
layout(location = 0) out vec4 colorOut;
in vec2 vUv;
uniform sampler2D tBlurred, tDepth;
${SOFTNESS}
void main() {
  vec4 blurred = texture(tBlurred, vUv);
  // The softness around a pixel counts too: the edge of a near thing spreads over what is behind it.
  colorOut = vec4(blurred.rgb, smoothstep(0.04, 0.3, max(abs(softness(texture(tDepth, vUv).r)), blurred.a * 0.8)));
}
`;

/** The shallow focus of a lens held close to something small. It is what makes a model look like one. */
export class Focus {
  private readonly halved = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly blurred = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly shared = { uNearFar: { value: new THREE.Vector2() }, uFocus: { value: 6 }, uAperture: { value: 1.5 }, tDepth: { value: null as THREE.Texture | null } };
  private readonly halve: THREE.ShaderMaterial;
  private readonly blur: THREE.ShaderMaterial;
  private readonly layOver: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();

  constructor(taps: number) {
    const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, options: THREE.ShaderMaterialParameters = {}) =>
      new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, fragmentShader, uniforms: { ...this.shared, ...uniforms }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...options });
    this.halve = pass(HALVE, { tColor: { value: null } });
    this.blur = pass(BLUR, { tHalf: { value: this.halved.texture }, uRadius: { value: 8 } }, { defines: { TAPS: taps } });
    this.layOver = pass(LAY_OVER, { tBlurred: { value: this.blurred.texture } }, { blending: THREE.NormalBlending, transparent: true });
  }
  setSize(width: number, height: number): void {
    for (const target of [this.halved, this.blurred]) target.setSize(Math.ceil(width / 2), Math.ceil(height / 2));
    this.blur.uniforms["uRadius"]!.value = height * 0.0065;
  }
  /** Softens `target` in place. `aperture` 0 is a pinhole. */
  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, target: THREE.WebGLRenderTarget, depth: THREE.Texture, distance: number, aperture: number): void {
    this.shared.uNearFar.value.set(camera.near, camera.far);
    this.shared.uFocus.value = distance;
    this.shared.uAperture.value = aperture;
    this.shared.tDepth.value = depth;
    this.halve.uniforms["tColor"]!.value = target.texture;
    const { autoClear } = renderer;
    renderer.autoClear = false;
    for (const [material, to] of [[this.halve, this.halved], [this.blur, this.blurred], [this.layOver, target]] as const) {
      this.quad.material = material;
      renderer.setRenderTarget(to);
      this.quad.render(renderer);
    }
    renderer.autoClear = autoClear;
  }
  dispose(): void {
    for (const target of [this.halved, this.blurred]) target.dispose();
    for (const material of [this.halve, this.blur, this.layOver]) material.dispose();
    this.quad.dispose();
  }
}

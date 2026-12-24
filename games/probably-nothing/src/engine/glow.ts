import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { FULLSCREEN_VERTEX } from "./raytrace-shaders.ts";

/** Each is half as wide as the one before. The first is a quarter of the picture. */
const LEVELS = 4;

// The dual filter from Arm's "Bandwidth-efficient rendering": five reads on the way down and eight on the way up.
const DOWN = /* glsl */ `
layout(location = 0) out vec4 glowOut;
in vec2 vUv;
uniform sampler2D tFrom;
uniform vec2 uReach;
uniform float uFrom;
void main() {
  vec3 sum = texture(tFrom, vUv).rgb * 4.0;
  for (int i = 0; i < 4; i++) sum += min(texture(tFrom, vUv + uReach * vec2(i & 1, i >> 1) * 2.0 - uReach).rgb, 6.0);
  sum /= 8.0;
  // What is less bright than this doesn't glow.
  float bright = max(sum.r, max(sum.g, sum.b));
  glowOut = vec4(sum * smoothstep(uFrom, uFrom * 2.0 + 1e-3, bright), 1.0);
}
`;
const UP = /* glsl */ `
layout(location = 0) out vec4 glowOut;
in vec2 vUv;
uniform sampler2D tFrom;
uniform vec2 uReach;
void main() {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec2 corner = vec2(i & 1, i >> 1) * 2.0 - 1.0;
    sum += texture(tFrom, vUv + uReach * corner).rgb * 2.0;
    sum += texture(tFrom, vUv + uReach * (i < 2 ? vec2(corner.x * 2.0, 0.0) : vec2(0.0, (float(i) - 2.5) * 4.0))).rgb;
  }
  glowOut = vec4(sum / 12.0, 1.0);
}
`;

/** The light that a lens spreads around whatever is very bright, for a machine that can't afford much: about one read for each pixel of the picture, and one more to add it. */
export class Glow {
  private readonly targets = Array.from({ length: LEVELS }, () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
  private readonly down = pass(DOWN, { uFrom: { value: 0 } });
  private readonly up = pass(UP);
  private readonly quad = new FullScreenQuad();
  private readonly from: number;
  constructor(from: number) {
    this.from = from;
  }
  setSize(width: number, height: number): void {
    for (const [i, target] of this.targets.entries()) target.setSize(Math.max(1, width >> (i + 2)), Math.max(1, height >> (i + 2)));
  }
  /** Gives the glow by itself, for whatever comes next to add. */
  render(renderer: THREE.WebGLRenderer, picture: THREE.Texture, width: number, height: number): THREE.Texture {
    const { targets, down, up } = this;
    this.quad.material = down;
    let [from, wide, high] = [picture, width, height];
    for (const [i, target] of targets.entries()) {
      down.uniforms["uFrom"]!.value = i === 0 ? this.from : 0;
      this.draw(renderer, down, from, wide, high, target);
      [from, wide, high] = [target.texture, target.width, target.height];
    }
    this.quad.material = up;
    for (let i = LEVELS - 2; i >= 0; i--) this.draw(renderer, up, targets[i + 1]!.texture, targets[i + 1]!.width, targets[i + 1]!.height, targets[i]!);
    return targets[0]!.texture;
  }
  private draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, from: THREE.Texture, width: number, height: number, target: THREE.WebGLRenderTarget): void {
    material.uniforms["tFrom"]!.value = from;
    material.uniforms["uReach"]!.value.set(1 / width, 1 / height);
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }
  dispose(): void {
    for (const target of this.targets) target.dispose();
    this.down.dispose();
    this.up.dispose();
    this.quad.dispose();
  }
}
const pass = (fragmentShader: string, more: Record<string, THREE.IUniform> = {}) =>
  new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, fragmentShader, uniforms: { tFrom: { value: null }, uReach: { value: new THREE.Vector2() }, ...more }, depthTest: false, depthWrite: false, blending: THREE.NoBlending });

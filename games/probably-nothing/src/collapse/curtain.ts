import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { clamp } from "../engine/math.ts";

const cloth = new THREE.ShaderMaterial({
  uniforms: { uDown: { value: 1 }, uTime: { value: 0 }, uSway: { value: 1 }, uDark: { value: 0 }, uSize: { value: new THREE.Vector2(1, 1) } },
  vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    varying vec2 vUv;
    uniform float uDown, uTime, uSway, uDark;
    uniform vec2 uSize;
    // How far a thread is into its check, with edges as sharp as the screen allows.
    float check(float at) {
      float inside = abs(fract(at) - 0.5) * 2.0;
      float edge = fwidth(at) * 2.0;
      return smoothstep(0.5 - edge, 0.5 + edge, inside);
    }
    void main() {
      float aspect = uSize.x / uSize.y;
      float x = (vUv.x - 0.5) * aspect;
      float loose = 1.0 - smoothstep(0.9, 1.0, uDown);
      float wave = sin(x * 5.0 + uTime * 1.3 * uSway) * 0.6 + sin(x * 11.0 - uTime * 0.9 * uSway + 1.7) * 0.4;
      float hem = 1.16 - uDown * 1.42 + wave * (0.018 + 0.03 * loose);
      // Metres of cloth above its edge. It comes down as one piece, so the checks move with it.
      float up = vUv.y - hem;
      if (up < 0.0) discard;
      float folds = sin(x * 7.0 + sin(up * 1.6) * 0.7 + uTime * 0.35 * uSway) * 0.5 + sin(x * 16.0 + up * 0.9 - uTime * 0.2 * uSway) * 0.22;
      vec2 thread = vec2(x + folds * 0.02, up) * 7.0;
      float checks = check(thread.x) + check(thread.y);
      vec3 pale = mix(vec3(0.97, 0.88, 0.70), vec3(0.23, 0.19, 0.29), uDark);
      vec3 half_ = mix(vec3(0.90, 0.55, 0.36), vec3(0.16, 0.13, 0.24), uDark);
      vec3 deep = mix(vec3(0.78, 0.24, 0.17), vec3(0.10, 0.08, 0.17), uDark);
      vec3 color = checks < 1.0 ? mix(pale, half_, checks) : mix(half_, deep, checks - 1.0);
      // Three flat tones, as everything else here is drawn in.
      float soft = fwidth(folds) * 1.5;
      float shade = mix(0.80, 0.95, smoothstep(-0.3 - soft, -0.3 + soft, folds));
      shade = mix(shade, 1.06, smoothstep(0.34 - soft, 0.34 + soft, folds));
      color *= shade;
      // Somebody is moving a lamp about behind it.
      vec2 lamp = vec2(sin(uTime * 0.31 * uSway) * 0.42 * aspect, 0.5 + 0.12 * sin(uTime * 0.47 * uSway));
      float glow = exp(-3.2 * dot(vec2(x, vUv.y) - lamp, vec2(x, vUv.y) - lamp));
      color *= 0.62 + 0.55 * glow * vec3(1.12, 1.0, 0.82);
      // A sewn edge, and the ink round everything.
      float dash = step(0.36, fract(x * 22.0)) * step(abs(up - 0.035), 0.0035);
      color = mix(color, vec3(0.99, 0.93, 0.78) * mix(1.0, 0.5, uDark), dash);
      color = mix(vec3(0.11, 0.07, 0.07), color, smoothstep(0.004, 0.007, up));
      gl_FragColor = vec4(color, 1.0);
    }`,
  depthTest: false,
  depthWrite: false,
});

/** Metres a second that cloth falls faster in every second, in heights of the picture. */
const GRAVITY = 7.5;

/**
 * A cloth that hangs before the picture. It covers whatever has to be got ready between two places, and
 * it is what comes down when everything does. It needs no scene and nothing from the light, so there is always something to see.
 */
export class Curtain {
  private readonly quad = new FullScreenQuad(cloth);
  private readonly isStill: boolean;
  /** 1 is right down. It starts down: nothing has been made yet. */
  private down = 1;
  private goal: 0 | 1 = 1;
  private speed = 0;
  /** Seconds that it takes, unless it falls. */
  private seconds = 1;
  private isFalling = false;
  private arrived: (() => void)[] = [];
  onLanded: (() => void) | null = null;

  constructor({ isStill }: { isStill: boolean }) {
    this.isStill = isStill;
    cloth.uniforms["uSway"]!.value = isStill ? 0 : 1;
  }
  /** Nothing behind it can be seen. */
  get covers(): boolean {
    return this.down >= 0.98;
  }
  get isUp(): boolean {
    return this.down <= 0;
  }
  private go(goal: 0 | 1, seconds: number): Promise<void> {
    this.goal = goal;
    this.seconds = seconds;
    if (this.down === goal) return Promise.resolve();
    return new Promise((done) => this.arrived.push(done));
  }
  /** The other side of it, which is for when everything has fallen down. Only while nobody can see it change. */
  set isDark(isDark: boolean) {
    cloth.uniforms["uDark"]!.value = Number(isDark);
  }
  close(seconds = 0.7): Promise<void> {
    if (this.isUp) this.isDark = false;
    return this.go(1, seconds);
  }
  open(seconds = 0.9): Promise<void> {
    return this.go(0, seconds);
  }
  /** Down over somebody's eyes, all at once. Where things shouldn't move much, it is let down. */
  fall(): Promise<void> {
    if (this.isUp) this.isDark = true;
    this.isFalling = !this.isStill;
    this.speed = 0;
    return this.go(1, 1.4);
  }
  update(dt: number): void {
    cloth.uniforms["uTime"]!.value += dt;
    if (this.down === this.goal) return;
    if (this.isFalling) {
      this.speed += GRAVITY * dt;
      this.down = clamp(this.down + this.speed * dt, 0, 1);
    } else this.down = clamp(this.down + ((this.goal ? 1 : -1) * dt) / this.seconds, 0, 1);
    if (this.down !== this.goal) return;
    if (this.isFalling) this.onLanded?.();
    this.isFalling = false;
    for (const done of this.arrived.splice(0)) done();
  }
  /** Over the picture that has just been drawn, or over nothing. */
  render(renderer: THREE.WebGLRenderer): void {
    if (this.isUp) return;
    const eased = this.isFalling ? this.down : this.down * this.down * (3 - 2 * this.down);
    cloth.uniforms["uDown"]!.value = eased;
    renderer.getSize(cloth.uniforms["uSize"]!.value as THREE.Vector2);
    const { autoClear } = renderer;
    renderer.setRenderTarget(null);
    renderer.autoClear = false;
    this.quad.render(renderer);
    renderer.autoClear = autoClear;
  }
}

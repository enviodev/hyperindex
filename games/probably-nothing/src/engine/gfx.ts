import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { Glow } from "./glow.ts";
import { approach } from "./math.ts";
import { Focus } from "./raytrace-focus.ts";
import { Raytrace, type RaytraceSettings } from "./raytrace.ts";
import { isStill, type Quality, setStill } from "../settings.ts";

/** What a lens, a film and a printer do to the light. The last pass, straight to the screen. */
const LENS_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tGlow: { value: null as THREE.Texture | null },
    uGlow: { value: 0 },
    uExposure: { value: 1 },
    uTime: { value: 0 },
    uFade: { value: 0 },
    uGrey: { value: 0 },
    uGrain: { value: 0.022 },
    uVignette: { value: 0.3 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tGlow;
    uniform float uGlow, uExposure, uTime, uFade, uGrey, uGrain, uVignette;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    /** Hable's curve: a soft toe that keeps detail in the dark, and a long shoulder for lamps. */
    vec3 film(vec3 x) { return (x * (0.22 * x + 0.03) + 0.002) / (x * (0.22 * x + 0.3) + 0.06) - 0.0333; }
    // Lines come from one depth a pixel, so they have stairs that multisampling cannot see. This is the
    // short form of FXAA: where brightness jumps, blend along the edge and never across it.
    float level(vec3 c) { return sqrt(min(dot(c, vec3(0.3, 0.59, 0.11)) * uExposure, 1.0)); }
    vec3 withoutStairs(vec2 uv) {
      vec2 pixel = 1.0 / vec2(textureSize(tDiffuse, 0));
      vec3 middle = texture2D(tDiffuse, uv).rgb;
      float nw = level(texture2D(tDiffuse, uv + vec2(-1.0, 1.0) * pixel).rgb), ne = level(texture2D(tDiffuse, uv + pixel).rgb);
      float sw = level(texture2D(tDiffuse, uv - pixel).rgb), se = level(texture2D(tDiffuse, uv + vec2(1.0, -1.0) * pixel).rgb);
      float here = level(middle), low = min(here, min(min(nw, ne), min(sw, se))), high = max(here, max(max(nw, ne), max(sw, se)));
      if (high - low < max(0.04, high * 0.125)) return middle;
      // Bright on one corner and no more is a speck of dust, or the pip of a domino. There is no edge to blend along, and it would come out as a cross.
      float second = max(min(max(nw, ne), max(sw, se)), max(min(nw, ne), min(sw, se)));
      if (second - min(min(nw, ne), min(sw, se)) < (high - low) * 0.3) return middle;
      vec2 along = vec2(sw + se - nw - ne, nw + sw - ne - se);
      float reduce = max((nw + ne + sw + se) * 0.03125, 0.0078125);
      along = clamp(along / (min(abs(along.x), abs(along.y)) + reduce), -8.0, 8.0) * pixel;
      vec3 close = 0.5 * (texture2D(tDiffuse, uv - along / 6.0).rgb + texture2D(tDiffuse, uv + along / 6.0).rgb);
      vec3 wide = 0.5 * close + 0.25 * (texture2D(tDiffuse, uv - along * 0.5).rgb + texture2D(tDiffuse, uv + along * 0.5).rgb);
      float wideLevel = level(wide);
      return wideLevel < low || wideLevel > high ? close : wide;
    }
    void main() {
      vec2 fromCenter = vUv - 0.5;
      float edge = dot(fromCenter, fromCenter);
      vec3 color = withoutStairs(vUv);
      if (uGlow > 0.0) color += texture2D(tGlow, vUv).rgb * uGlow;
      color = min(color, 8.0) * uExposure * (1.0 - smoothstep(0.12, 0.6, edge) * uVignette);

      // Half by the brightness and half by channel: lamps go cream, and paint keeps its colour.
      float bright = max(dot(color, vec3(0.3, 0.55, 0.15)), 1e-5);
      const float WHITE = 7.0;
      vec3 scale = 1.0 / film(vec3(WHITE));
      vec3 byChannel = film(color * 2.5) * scale;
      vec3 byBrightness = color / bright * film(vec3(bright * 2.5)) * scale;
      color = clamp(mix(byChannel, min(byBrightness, vec3(1.0)), 0.4), 0.0, 1.0);

      color = mix(color * 12.92, 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
      // Honey in the shadows and cream in the lights.
      float tone = dot(color, vec3(0.3, 0.59, 0.11));
      color += vec3(0.022, 0.012, 0.010) * (1.0 - tone) * (1.0 - tone) * smoothstep(0.0, 0.08, tone);
      color *= mix(vec3(1.0), vec3(1.025, 1.0, 0.955), smoothstep(0.1, 0.8, tone));
      color = mix(vec3(tone), color, 1.14);
      color = mix(color, vec3(tone) * vec3(0.93, 1.0, 0.98), uGrey);
      // Film grain sits in the shadows, but not in black.
      color += (hash(vUv * 913.0 + fract(uTime)) - 0.5) * uGrain * (1.0 - tone * 0.8) * smoothstep(0.0, 0.1, tone + 0.02);
      gl_FragColor = vec4(color * uFade, 1.0);
    }
  `,
};

export type { Quality };
interface Look {
  pixels: number;
  shadows: number;
  rays: RaytraceSettings;
  /** Samples of the blur outside the focus. */
  focusTaps: number;
  /** What spreads the light of what is very bright: a pyramid of blurs, or three small pictures. */
  bloom: "wide" | "cheap";
}
const LOOK: Record<Quality, Look> = {
  low: { pixels: 1, shadows: 1024, rays: { rays: 0, raySteps: 0, mirrorSteps: 0, smoothing: 0, samples: 4 }, focusTaps: 8, bloom: "cheap" },
  medium: { pixels: 1, shadows: 1024, rays: { rays: 2, raySteps: 8, mirrorSteps: 10, smoothing: 3, samples: 4 }, focusTaps: 14, bloom: "wide" },
  high: { pixels: 1.5, shadows: 2048, rays: { rays: 4, raySteps: 10, mirrorSteps: 18, smoothing: 3, samples: 4 }, focusTaps: 24, bloom: "wide" },
};
/** However sharp the screen, more pixels than this don't fit in a frame. A little over 1080p. */
const MOST_PIXELS = 2.4e6;

/** Something huge has come down: how far the view goes with it, in metres and radians, and the seconds until it is as low as it gets. */
const DIP = { down: 0.04, nod: 0.0085, lowest: 0.12 };
/** 0 to 1, `seconds` after it. Down and up again once, and never past where it was: what goes to and fro makes people ill. */
export function dipAt(seconds: number): number {
  const t = Math.max(0, seconds) / DIP.lowest;
  return t * Math.exp(1 - t);
}

export class Gfx {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.03, 900);
  scene = new THREE.Scene();
  /** The finished picture in linear light, before the lens. */
  private readonly picture = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  private rays!: Raytrace;
  private blur!: Focus;
  private bloom: UnrealBloomPass | null = null;
  private glow: Glow | null = null;
  private readonly lens = new THREE.ShaderMaterial({ ...LENS_SHADER, depthTest: false, depthWrite: false, toneMapped: false });
  private readonly screen = new FullScreenQuad(this.lens);
  /** How far away things are sharp, in metres. It gets there in its own time. */
  focus = 5;
  private shownFocus = 5;
  /** How soft the rest gets. 0 has everything sharp. */
  aperture = 0.45;
  private shake = 0;
  private readonly dipped = { amount: 0, seconds: 0 };
  private fadeGoal = 1;
  private fadeRate = 2;
  /** Off for whoever wants everything sharp. */
  hasSoftBackground = true;
  quality: Quality = "high";
  private slowFor = 0;
  private autoQuality = true;
  /** Told when the shadow maps should change size. */
  onQuality: ((shadowSize: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: location.search.includes("capture") });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.build();
    addEventListener("resize", () => this.resize());
  }

  get reducedMotion(): boolean {
    return isStill();
  }
  set reducedMotion(still: boolean) {
    setStill(still);
  }

  get shadowSize(): number {
    return LOOK[this.quality].shadows;
  }

  private build(): void {
    const look = LOOK[this.quality];
    this.rays?.dispose();
    this.blur?.dispose();
    this.bloom?.dispose();
    this.glow?.dispose();
    this.rays = new Raytrace(look.rays, this.renderer.extensions.has("EXT_color_buffer_float"));
    this.blur = new Focus(look.focusTaps);
    this.bloom = look.bloom === "wide" ? new UnrealBloomPass(new THREE.Vector2(256, 256), 0.06, 0.6, 0.9) : null;
    this.glow = look.bloom === "cheap" ? new Glow(0.9) : null;
    this.lens.uniforms["uGlow"]!.value = this.glow ? 0.16 : 0;
    this.resize();
    this.onQuality?.(look.shadows);
  }

  setQuality(quality: Quality, chosenByPlayer: boolean): void {
    if (chosenByPlayer) this.autoQuality = false;
    if (quality === this.quality) return;
    this.quality = quality;
    this.build();
  }

  /** Null leaves it to how fast this machine is. */
  choose(quality: Quality | null): void {
    if (quality) this.setQuality(quality, true);
    else this.autoQuality = true;
  }

  resize(): void {
    const ratio = Math.min(devicePixelRatio, LOOK[this.quality].pixels, Math.sqrt(MOST_PIXELS / Math.max(1, innerWidth * innerHeight)));
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(innerWidth, innerHeight, false);
    const { width, height } = this.renderer.domElement;
    for (const part of [this.picture, this.rays, this.blur, this.bloom, this.glow]) part?.setSize(width, height);
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }

  /** Has everything in a scene ready before anybody sees it: shaders, shadows, and textures on the graphics card. Call it while the picture is black. */
  async prepare(scene: THREE.Scene): Promise<void> {
    const { renderer, camera } = this;
    await this.rays.compile(renderer, scene, camera);
    // The rest is only made when a thing is drawn, so everything is drawn once, wherever it is.
    const putBack = showEverything(scene);
    const { scene: before } = this;
    this.scene = scene;
    this.draw();
    this.scene = before;
    putBack();
    this.forget();
  }

  /** After a jump: the last picture says nothing about the next. */
  forget(): void {
    this.shownFocus = this.focus;
    this.rays.forget();
  }

  setScene(scene: THREE.Scene, exposure = 1): void {
    this.scene = scene;
    this.exposure = exposure;
    this.rays.forget();
  }
  set exposure(value: number) {
    this.lens.uniforms["uExposure"]!.value = value;
  }
  get exposure(): number {
    return this.lens.uniforms["uExposure"]!.value;
  }

  addShake(amount: number): void {
    if (!this.reducedMotion) this.shake = Math.min(1, this.shake + amount);
  }
  /** The view goes down with something heavy, once, and comes back. `amount` is 0 to 1. */
  dip(amount: number): void {
    if (!this.reducedMotion) Object.assign(this.dipped, { amount, seconds: 0 });
  }
  /** Eyes closing and opening. */
  fadeTo(level: number, seconds: number): Promise<void> {
    this.fadeGoal = level;
    this.fadeRate = 1 / Math.max(0.01, seconds);
    return new Promise((done) => setTimeout(done, seconds * 1000));
  }
  cut(level: number): void {
    this.fadeGoal = level;
    this.lens.uniforms["uFade"]!.value = level;
    this.forget();
  }
  set grey(value: number) {
    this.lens.uniforms["uGrey"]!.value = value;
  }

  /** Moves effects on. Not called while the game is paused. */
  advance(dt: number): void {
    const uniforms = this.lens.uniforms;
    this.shake = approach(this.shake, 0, 4, dt);
    this.dipped.seconds += dt;
    uniforms["uTime"]!.value += dt;
    this.shownFocus = approach(this.shownFocus, this.focus, 3, dt);
    const fade = uniforms["uFade"]!;
    const step = this.fadeRate * dt;
    fade.value += Math.max(-step, Math.min(step, this.fadeGoal - fade.value));
  }

  render(dt: number): void {
    const { position, quaternion } = this.camera;
    const down = this.dipped.amount * dipAt(this.dipped.seconds);
    const facing = quaternion.clone();
    this.camera.rotateX(-DIP.nod * down);
    const x = (Math.random() - 0.5) * this.shake * 0.05;
    const y = (Math.random() - 0.5) * this.shake * 0.05 - DIP.down * down;
    position.x += x;
    position.y += y;
    this.draw();
    position.x -= x;
    position.y -= y;
    quaternion.copy(facing);
    this.watchFrameRate(dt);
  }

  private draw(): void {
    const { renderer, camera, picture } = this;
    this.rays.render(renderer, this.scene, camera, picture);
    if (this.aperture > 0 && this.hasSoftBackground) this.blur.render(renderer, camera, picture, this.rays.depthTexture, this.shownFocus, this.aperture);
    // It adds itself to the picture. Its other arguments belong to a composer.
    this.bloom?.render(renderer, picture, picture, 0, false);
    if (this.glow) this.lens.uniforms["tGlow"]!.value = this.glow.render(renderer, picture.texture, picture.width, picture.height);
    renderer.setRenderTarget(null);
    this.lens.uniforms["tDiffuse"]!.value = picture.texture;
    this.screen.render(renderer);
  }

  /** Steps quality down after two bad seconds. A slow machine should get a smooth game, not a pretty one. */
  private watchFrameRate(dt: number): void {
    if (!this.autoQuality || document.hidden) return;
    this.slowFor = dt > 1 / 34 ? this.slowFor + dt : Math.max(0, this.slowFor - dt * 2);
    if (this.slowFor < 2.5) return;
    this.slowFor = -4;
    if (this.quality !== "low") this.setQuality(this.quality === "high" ? "medium" : "low", false);
  }
}

/** Makes hidden things and those out of sight count, all but lights: a light more or less, and every shader is another. Returns how to undo it. */
function showEverything(scene: THREE.Scene): () => void {
  const hidden: THREE.Object3D[] = [];
  const culled: THREE.Object3D[] = [];
  const isLamp = (root: THREE.Object3D): boolean => root instanceof THREE.Light || root.children.some(isLamp);
  scene.traverse((object) => {
    if (!object.visible && !isLamp(object)) hidden.push(object);
    if (object.frustumCulled) culled.push(object);
  });
  for (const object of hidden) object.visible = true;
  for (const object of culled) object.frustumCulled = false;
  return () => {
    for (const object of hidden) object.visible = false;
    for (const object of culled) object.frustumCulled = true;
  };
}

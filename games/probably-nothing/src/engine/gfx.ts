import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ChosenByEye } from "./chosen-by-eye.ts";
import { DrawnDistances } from "./drawn-distances.ts";
import { Glow } from "./glow.ts";
import { Gaze, type Look } from "./gaze.ts";
import { KeepingUp } from "./keeping-up.ts";
import { approach } from "./math.ts";
import { Focus, type FocusSettings, type Kept } from "./raytrace-focus.ts";
import { Raytrace, type RaytraceSettings } from "./raytrace.ts";
import { sharpnessOf } from "./how-sharp.ts";
import { isStill, type Quality, setStill } from "../settings.ts";

/** What a lens, a film and a printer do to the light. The last pass, straight to the screen. */
export const LENS_SHADER = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tGlow: { value: null as THREE.Texture | null },
    uGlow: { value: 0 },
    uExposure: { value: 1 },
    uFade: { value: 0 },
    uGrey: { value: 0 },
    uGrain: { value: 0.008 },
    uVignette: { value: 0.3 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tGlow;
    uniform float uGlow, uExposure, uFade, uGrey, uGrain, uVignette;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    /** Hable's curve: a soft toe that keeps detail in the dark, and a long shoulder for lamps. */
    vec3 film(vec3 x) { return (x * (0.22 * x + 0.03) + 0.002) / (x * (0.22 * x + 0.3) + 0.06) - 0.0333; }
    #ifdef LARGER
    /** Catmull and Rom's curve through sixteen pixels in five reads: the corners weigh next to nothing. A phone would stretch the picture along straight lines, and show its pixels. */
    vec3 pictureAt(vec2 uv) {
      vec2 size = vec2(textureSize(tDiffuse, 0)), at = uv * size, middle = floor(at - 0.5) + 0.5, f = at - middle;
      vec2 before = f * (-0.5 + f * (1.0 - 0.5 * f)), first = 1.0 + f * f * (-2.5 + 1.5 * f), second = f * (0.5 + f * (2.0 - 1.5 * f)), after = f * f * (-0.5 + 0.5 * f);
      vec2 inner = first + second, left = (middle - 1.0) / size, center = (middle + second / inner) / size, right = (middle + 2.0) / size;
      vec4 sum = vec4(texture2D(tDiffuse, center).rgb, 1.0) * inner.x * inner.y;
      sum += vec4(texture2D(tDiffuse, vec2(left.x, center.y)).rgb, 1.0) * before.x * inner.y + vec4(texture2D(tDiffuse, vec2(right.x, center.y)).rgb, 1.0) * after.x * inner.y;
      sum += vec4(texture2D(tDiffuse, vec2(center.x, left.y)).rgb, 1.0) * inner.x * before.y + vec4(texture2D(tDiffuse, vec2(center.x, right.y)).rgb, 1.0) * inner.x * after.y;
      return max(sum.rgb / sum.a, 0.0);
    }
    #else
    vec3 pictureAt(vec2 uv) { return texture2D(tDiffuse, uv).rgb; }
    #endif
    void main() {
      vec2 fromCenter = vUv - 0.5;
      float edge = dot(fromCenter, fromCenter);
      vec3 color = pictureAt(vUv);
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
      // Only as much grain as it takes for a wall not to be in bands. It sits in the shadows, but not in black.
      color += (hash(vUv * 913.0) - 0.5) * uGrain * (1.0 - tone * 0.8) * smoothstep(0.0, 0.1, tone + 0.02);
      gl_FragColor = vec4(color * uFade, 1.0);
    }
  `,
};

export type { Quality };
interface Settings {
  shadows: number;
  rays: RaytraceSettings;
  /** The blur outside the focus. */
  focus: FocusSettings;
  /** Whether what is far is a little soft all the time, or only around something that is looked at. */
  alwaysSoft: boolean;
  /** What spreads the light of what is very bright: a pyramid of blurs, or three small pictures. */
  bloom: "wide" | "cheap";
}
export const LOOK: Record<Quality, Settings> = {
  low: { shadows: 1024, rays: { rays: 0, raySteps: 0, mirrorSteps: 0, smoothing: 0, samples: 4 }, focus: { smaller: 4, taps: 12 }, alwaysSoft: false, bloom: "cheap" },
  medium: { shadows: 1024, rays: { rays: 2, raySteps: 8, mirrorSteps: 10, smoothing: 3, samples: 4 }, focus: { smaller: 2, taps: 22 }, alwaysSoft: true, bloom: "wide" },
  high: { shadows: 2048, rays: { rays: 4, raySteps: 10, mirrorSteps: 18, smoothing: 3, samples: 4 }, focus: { smaller: 2, taps: 32 }, alwaysSoft: true, bloom: "wide" },
};

/** The finished picture in linear light, before the lens. */
export const finishedPicture = (): THREE.WebGLRenderTarget => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, stencilBuffer: true });
/** Everything that a picture of this quality goes through on its way to the lens. graphics-memory.ts counts what it keeps. */
export function passesOf(quality: Quality, canRenderFloats: boolean): { rays: Raytrace; blur: Focus; bloom: UnrealBloomPass | null; glow: Glow | null } {
  const { rays, focus, bloom } = LOOK[quality];
  return {
    rays: new Raytrace(rays, canRenderFloats),
    blur: new Focus(focus),
    bloom: bloom === "wide" ? new UnrealBloomPass(new THREE.Vector2(256, 256), 0.06, 0.6, 0.9) : null,
    glow: bloom === "cheap" ? new Glow(0.9) : null,
  };
}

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
  private readonly picture = finishedPicture();
  private rays!: Raytrace;
  private blur!: Focus;
  private bloom: UnrealBloomPass | null = null;
  private glow: Glow | null = null;
  private readonly lens = new THREE.ShaderMaterial({ ...LENS_SHADER, depthTest: false, depthWrite: false, toneMapped: false });
  private readonly screen = new FullScreenQuad(this.lens);
  /** What is held up, leant in to or led to now, and null while the eye is on whatever the pointer is on. Whoever has the picture says so every frame. */
  looksAt: Look | null = null;
  /** Places that are never soft. */
  kept: readonly Kept[] = [];
  /** False for a photograph of a model, which is sharp all over. */
  hasLens = true;
  private readonly gaze = new Gaze();
  /** Where the pointer is, -1 to 1 on both axes, y up. Null where there is none. */
  pointer: { readonly x: number; readonly y: number } | null = null;
  private readonly distances = new DrawnDistances();
  private readonly pointing = new THREE.Raycaster();
  private shake = 0;
  private readonly dipped = { amount: 0, seconds: 0 };
  private fadeGoal = 1;
  private fadeRate = 2;
  /** Off for whoever wants everything sharp. */
  hasSoftBackground = true;
  /** A finger is only on the glass to press something, so what it was on last says nothing about what the eye is on. */
  private readonly hasFinger = matchMedia("(pointer: coarse)").matches;
  /** A phone gets warm, and slow with it. */
  quality: Quality = this.hasFinger ? "medium" : "high";
  private keepingUp = new KeepingUp();
  private autoQuality = true;
  /** Told when the graphics card has been taken away, with everything on it. */
  onGone: (() => void) | null = null;
  /** Told when the shadow maps should change size. */
  onQuality: ((shadowSize: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", preserveDrawingBuffer: location.search.includes("capture") });
    canvas.addEventListener("webglcontextlost", () => this.onGone?.());
    // To ask is to wait for the graphics card, once for each of a hundred shaders. The checks still ask.
    this.renderer.debug.checkShaderErrors = import.meta.env.MODE !== "production";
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

  /** Pixels from the top of the picture to its bottom, before it is made larger for the screen. */
  get drawnHeight(): number {
    return this.picture.height;
  }

  private build(): void {
    const look = LOOK[this.quality];
    this.rays?.dispose();
    this.blur?.dispose();
    this.bloom?.dispose();
    this.glow?.dispose();
    ({ rays: this.rays, blur: this.blur, bloom: this.bloom, glow: this.glow } = passesOf(this.quality, this.renderer.extensions.has("EXT_color_buffer_float")));
    this.gaze.softAtRest = look.alwaysSoft && !this.hasFinger;
    this.lens.uniforms["uGlow"]!.value = this.glow ? 0.16 : 0;
    this.resize();
    this.onQuality?.(look.shadows);
  }

  setQuality(quality: Quality, chosenByPlayer: boolean): void {
    if (chosenByPlayer) {
      this.autoQuality = false;
      this.keepingUp = new KeepingUp();
    }
    if (quality === this.quality) return this.sizePicture();
    this.quality = quality;
    this.build();
  }

  /** Null leaves it to how fast this machine is. */
  choose(quality: Quality | null): void {
    if (quality) this.setQuality(quality, true);
    else this.autoQuality = true;
  }

  private get sharpness(): { drawn: number; shown: number } {
    return sharpnessOf(this.quality, { width: innerWidth, height: innerHeight, dense: devicePixelRatio });
  }
  resize(): void {
    // A frame that isn't shown has no size, and its shape would be no number.
    if (innerWidth === 0 || innerHeight === 0) return;
    this.renderer.setPixelRatio(this.sharpness.shown);
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.sizePicture();
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
  }
  /** Leaves the canvas as it is, which would go black for a frame. */
  private sizePicture(): void {
    if (innerWidth === 0 || innerHeight === 0) return;
    const { drawn, shown } = this.sharpness;
    const ratio = drawn * this.keepingUp.size, width = Math.max(1, Math.floor(innerWidth * ratio)), height = Math.max(1, Math.floor(innerHeight * ratio));
    this.lens.defines = shown > ratio ? { LARGER: 1 } : {};
    this.lens.needsUpdate = true;
    for (const part of [this.picture, this.rays, this.blur, this.bloom, this.glow]) part?.setSize(width, height);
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
    // Its shaders too: nothing is soft yet, and the game would stop for a moment the first time that somebody looks at something.
    this.blur.render(renderer, camera, this.picture, this.rays, { distance: 1, near: 1, far: 1, outside: 1 }, []);
    this.scene = before;
    putBack();
    this.forget();
  }

  /** After a jump: the last picture says nothing about the next. */
  forget(): void {
    this.gaze.settle();
    this.distances.forget();
    this.rays.forget();
  }

  /** Metres along a ray of the world to the first thing that is drawn on it. Null right after a cut. */
  metresAlong(ray: THREE.Ray): number | null {
    return this.distances.along(ray);
  }
  /** Straight ahead to what the pointer is on. */
  private get metresToPointer(): number | null {
    const { pointer, pointing, camera } = this;
    if (!pointer) return null;
    pointing.setFromCamera(new THREE.Vector2(pointer.x, pointer.y), camera);
    const along = this.metresAlong(pointing.ray);
    return along && along * pointing.ray.direction.dot(camera.getWorldDirection(new THREE.Vector3()));
  }
  /** Metres to what is held up or leant in to. */
  get focus(): number {
    return this.gaze.goal;
  }
  /** 0 to 1: how much the eye is on what is outside. */
  get outside(): number {
    return this.gaze.outside;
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
    this.gaze.isStill = this.reducedMotion;
    this.gaze.update(this.looksAt, this.metresToPointer, dt);
    const fade = uniforms["uFade"]!;
    const step = this.fadeRate * dt;
    fade.value += Math.max(-step, Math.min(step, this.fadeGoal - fade.value));
  }

  render(dt: number): void {
    // Before it is drawn: a canvas that changes its size is empty.
    this.keepUp(dt);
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
  }

  private draw(): void {
    const { renderer, camera, picture } = this;
    this.rays.render(renderer, this.scene, camera, picture);
    if (this.pointer) this.distances.ask(renderer, camera, this.rays.depthTexture, this.pointer);
    if (this.hasLens && this.hasSoftBackground) this.blur.render(renderer, camera, picture, this.rays, this.gaze, this.kept);
    // It adds itself to the picture. Its other arguments belong to a composer.
    this.bloom?.render(renderer, picture, picture, 0, false);
    if (this.glow) this.lens.uniforms["tGlow"]!.value = this.glow.render(renderer, picture.texture, picture.width, picture.height);
    renderer.setRenderTarget(null);
    this.lens.uniforms["tDiffuse"]!.value = picture.texture;
    this.screen.render(renderer);
  }

  /** A slow machine should get a smooth game, not a pretty one. */
  private keepUp(dt: number): void {
    if (!this.autoQuality || document.hidden) return;
    const change = this.keepingUp.add(dt, this.quality !== "low");
    if (change === "sized") this.sizePicture();
    if (change === "plainer") this.setQuality(this.quality === "high" ? "medium" : "low", false);
  }
}

/** Makes hidden things and those out of sight count, all but lights: a light more or less, and every shader is another. Returns how to undo it. */
export function showEverything(scene: THREE.Scene): () => void {
  const hidden: THREE.Object3D[] = [];
  const culled: THREE.Object3D[] = [];
  const chosen: ChosenByEye[] = [];
  // What stands nowhere near hides itself when it is asked for everything, so that comes before anything is made to show.
  scene.traverse((object) => void (object instanceof ChosenByEye && chosen.push(object)));
  for (const object of chosen) {
    object.showAll();
    object.autoUpdate = false;
  }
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
    for (const object of chosen) object.autoUpdate = true;
  };
}

import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { FULLSCREEN_VERTEX } from "./raytrace-shaders.ts";

const [ACROSS, DOWN] = [256, 144];
/** Metres. Nothing on a wagon or in a room comes nearer to the eye, and nothing is asked about beyond the other. */
const NEAREST = 0.1;
const FURTHEST = 100;
/** Each step along a way is this much longer than the way so far. */
const STEP = 1.05;
/** While the head turns, the pointer is already beside the last picture. What is at its edge goes on there, up to this many times as far from the middle. */
const GOES_ON = 1.6;
/** Where it is looked at from the edge which way that goes, a share of the way there from the middle. */
const BEFORE_EDGE = 0.85;

/** How far away everything is, as a share that evens out what is far. In bytes, which every graphics card gives back. */
const SHRINK = /* glsl */ `
layout(location = 0) out vec4 bytesOut;
in vec2 vUv;
uniform sampler2D tDepth;
uniform vec2 uPointer, uNearFar;
void main() {
  const vec2 size = vec2(${ACROSS}.0, ${DOWN}.0);
  // Where the pointer is, it is what is right under it, however thin.
  vec2 at = floor(vUv * size) == floor(uPointer * size) ? uPointer : vUv;
  float metres = uNearFar.x * uNearFar.y / (uNearFar.y - texture(tDepth, at).r * (uNearFar.y - uNearFar.x));
  vec3 bytes = fract(min(${NEAREST.toFixed(2)} / metres, 0.9999) * vec3(1.0, 255.0, 65025.0));
  bytes.xy -= bytes.yz / 255.0;
  bytesOut = vec4(bytes, 1.0);
}
`;

interface Seen {
  bytes: Uint8Array;
  /** From the world to the eye, and what a lens makes of that. */
  view: THREE.Matrix4;
  lens: { x: number; y: number };
}
const seenBy = (): Seen => ({ bytes: new Uint8Array(ACROSS * DOWN * 4), view: new THREE.Matrix4(), lens: { x: 1, y: 1 } });

/**
 * How far it is to whatever was drawn, in any direction, so it is right for all that stands there, bent or not. It is asked of
 * the last picture that the graphics card has given back. That is a few pictures old, because waiting for it would stop the
 * game, so a way is followed through the world as it was seen then.
 */
export class DrawnDistances {
  private readonly small = new THREE.WebGLRenderTarget(ACROSS, DOWN, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private readonly material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERTEX, fragmentShader: SHRINK, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    uniforms: { tDepth: { value: null as THREE.Texture | null }, uPointer: { value: new THREE.Vector2() }, uNearFar: { value: new THREE.Vector2() } },
  });
  private readonly quad = new FullScreenQuad(this.material);
  private last: Seen | null = null;
  /** An answer takes more than one picture, and every picture is asked about: as many as are under way at once, and the last answer. */
  private readonly free = Array.from({ length: 4 }, seenBy);
  /** Answers about what was there before a cut are about nothing. */
  private cuts = 0;

  /** `pointer` is -1 to 1 on both axes, y up. Call it once the solid things are drawn. */
  ask(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, depth: THREE.Texture, pointer: { x: number; y: number }): void {
    const next = this.free.pop();
    if (!next) return;
    const { material: { uniforms } } = this;
    uniforms["tDepth"]!.value = depth;
    uniforms["uPointer"]!.value.set((pointer.x + 1) / 2, (pointer.y + 1) / 2);
    uniforms["uNearFar"]!.value.set(camera.near, camera.far);
    renderer.setRenderTarget(this.small);
    this.quad.render(renderer);
    next.view.copy(camera.matrixWorldInverse);
    const { elements } = camera.projectionMatrix;
    next.lens = { x: elements[0]!, y: elements[5]! };
    void this.answer(renderer, next);
  }
  private async answer(renderer: THREE.WebGLRenderer, next: Seen): Promise<void> {
    const { cuts } = this;
    try {
      await renderer.readRenderTargetPixelsAsync(this.small, 0, 0, ACROSS, DOWN, next.bytes);
    } catch {
      // The graphics card is gone or has no time. The last answer has to do.
      this.free.push(next);
      return;
    }
    if (cuts !== this.cuts) return void this.free.push(next);
    if (this.last) this.free.push(this.last);
    this.last = next;
  }
  forget(): void {
    this.cuts++;
    if (this.last) this.free.push(this.last);
    this.last = null;
  }

  /** Metres along a ray of the world to the first thing on it. Null: nobody knows yet, or it is beside the last picture. */
  along({ origin, direction }: THREE.Ray): number | null {
    if (!this.last) return null;
    const { bytes, view: { elements: view }, lens } = this.last;
    const seen = (row: 0 | 1 | 2, w: 0 | 1, { x, y, z }: THREE.Vector3) => view[row]! * x + view[row + 4]! * y + view[row + 8]! * z + w * view[row + 12]!;
    const [fromX, fromY, fromAhead] = [seen(0, 1, origin), seen(1, 1, origin), -seen(2, 1, origin)];
    const [goesX, goesY, goesAhead] = [seen(0, 0, direction), seen(1, 0, direction), -seen(2, 0, direction)];
    let [before, isInPicture] = [0, false];
    for (let along = NEAREST; along < FURTHEST; before = along, along *= STEP) {
      const ahead = fromAhead + goesAhead * along;
      if (ahead <= 0) continue;
      const [x, y] = [((fromX + goesX * along) / ahead) * lens.x, ((fromY + goesY * along) / ahead) * lens.y];
      isInPicture = Math.max(Math.abs(x), Math.abs(y)) < GOES_ON;
      if (!isInPicture) continue;
      const there = metresAt(bytes, x, y);
      if (ahead < there) continue;
      // What was drawn there, unless the way has come behind the edge of something.
      return Math.min(along, Math.max(before, (there - fromAhead) / goesAhead));
    }
    return isInPicture ? FURTHEST : null;
  }
}
/** Straight ahead to what was drawn at a place of the picture, -1 to 1, or to what goes on beside it. */
function metresAt(bytes: Uint8Array, x: number, y: number): number {
  const cell = (at: number, cells: number) => Math.min(cells - 1, Math.max(0, Math.floor(((at + 1) / 2) * cells)));
  /** One divided by the metres: along anything flat that is a straight line over the picture. */
  const nearness = (share: number) => {
    const i = (cell(y * share, DOWN) * ACROSS + cell(x * share, ACROSS)) * 4;
    return Math.max(1 / FURTHEST, (bytes[i]! + bytes[i + 1]! / 255 + bytes[i + 2]! / 65025) / 255 / NEAREST);
  };
  const beyond = Math.max(Math.abs(x), Math.abs(y));
  if (beyond <= 1) return 1 / nearness(1);
  const atEdge = nearness(1 / beyond);
  const goesOn = atEdge + ((atEdge - nearness(BEFORE_EDGE / beyond)) * (beyond - 1)) / (1 - BEFORE_EDGE);
  return 1 / Math.min(atEdge * 1.6, Math.max(atEdge * 0.8, goesOn));
}

import * as THREE from "three";
import type { Corners } from "../desktop/corners.ts";
import { GLASS_ABOVE_MIDDLE, TUBE_SHARE } from "../desktop/casing.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import type { Screen } from "../world/screen.ts";

export interface View {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  fov: number;
}
/** Degrees. As narrow as when somebody sits before the screen. */
const FOV = 40;
/** Seconds of the way that the flat picture stays on top. It hides that the colours of the room aren't those of a page. */
const HANDS_OVER = 0.6;
/** The most seconds of the way that one picture may take. Without it, a machine that stops to think as the view sets off shows nothing but the end. */
const LONGEST_STEP = 0.25;
/** In shares of the way: when the glass becomes a tube, and when the head turns to where it rests. */
const SWELLS = [0.12, 0.6] as const;
const TURNS = [0.35, 1] as const;

const halfOf = (fov: number) => Math.tan(THREE.MathUtils.degToRad(fov / 2));

/** How far away a glass of that height is as high in the window as on the first screen, whatever the window's shape. */
export const startsAt = (height: number): number => height / 2 / halfOf(FOV) / TUBE_SHARE;

/** Where the eye is at `share` of the way, 0 to 1. The distance grows by the same factor each moment, so that the glass shrinks evenly. */
export function viewAt(share: number, { center, turn, size }: { center: THREE.Vector3; turn: THREE.Quaternion; size: { height: number } }, rest: View): View {
  const way = share * share * (3 - 2 * share);
  const from = startsAt(size.height);
  const out = rest.position.clone().sub(center);
  const to = out.length();
  const straight = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  // Straight before it at first, and a little lower than its middle: below the glass there is more frame than above.
  const lower = new THREE.Vector3(0, (-GLASS_ABOVE_MIDDLE * size.height * (1 - way)) / TUBE_SHARE, 0).applyQuaternion(turn);
  const direction = straight.lerp(out.divideScalar(to), way).normalize();
  return {
    position: direction.multiplyScalar(from * (to / from) ** way).add(center).add(lower),
    quaternion: turn.clone().slerp(rest.quaternion, smoothstep(...TURNS, share)),
    fov: FOV + (rest.fov - FOV) * way,
  };
}

/** The view goes back out of the picture on the television, into the room that it stands in. */
export class OutOfGlass {
  /** 0 before the glass, 1 where the eye rests. */
  share = 0;
  private readonly screen: Screen;
  private readonly size: { width: number; height: number };
  private isOff = false;
  private gone = 0;
  /** When the picture before was drawn, once it is on its way. */
  private drawnAt: number | null = null;
  private seconds = 1;
  private follow: (corners: Corners, opacity: number) => void = () => {};
  private done: () => void = () => {};

  constructor(screen: Screen, size: { width: number; height: number }) {
    this.screen = screen;
    this.size = size;
    screen.flat = 1;
  }
  /** Sets off. `follow` is told where the corners of the glass are in the window, for the flat picture that hangs before it. */
  go(seconds: number, follow: (corners: Corners, opacity: number) => void): Promise<void> {
    Object.assign(this, { seconds, follow, isOff: true });
    return new Promise((done) => (this.done = done));
  }
  get isThere(): boolean {
    return this.share === 1;
  }
  /** By the clock and not by frames: on a slow machine it has fewer pictures, and takes hardly longer. */
  move(camera: THREE.PerspectiveCamera, rest: View): void {
    const { screen, size } = this;
    if (this.isOff) {
      const now = performance.now();
      this.gone += Math.min(LONGEST_STEP, (now - (this.drawnAt ?? now)) / 1000);
      this.drawnAt = now;
    }
    this.share = clamp(this.gone / this.seconds, 0, 1);
    screen.flat = 1 - smoothstep(...SWELLS, this.share);
    screen.mesh.updateWorldMatrix(true, false);
    const center = screen.mesh.getWorldPosition(new THREE.Vector3());
    const turn = screen.mesh.getWorldQuaternion(new THREE.Quaternion());
    const { position, quaternion, fov } = viewAt(this.share, { center, turn, size }, rest);
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    if (!this.isOff) return;
    const corner = (x: number, y: number) => {
      const at = screen.mesh.localToWorld(new THREE.Vector3((x * size.width) / 2, (y * size.height) / 2, 0)).project(camera);
      return [((at.x + 1) / 2) * innerWidth, ((1 - at.y) / 2) * innerHeight] as const;
    };
    this.follow([corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)], 1 - smoothstep(0, HANDS_OVER, this.gone));
    if (this.isThere) this.done();
  }
}

import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Gfx } from "../engine/gfx.ts";
import type { Input } from "../engine/input.ts";

/** Metres from the eyes. Nothing on the wagon and nothing on the desk comes as near. */
export const ARM = 0.72;

/** Where a toy is played with. While one is, the place shouldn't update its `Hands`: they would press what is behind it. */
export interface Holding {
  gfx: Gfx;
  input: Input;
  audio: GameAudio;
  scene: THREE.Scene;
  /** What somebody looks with, in the space of `scene`: the camera, or what stands for it where the line bends. */
  eyes: THREE.Object3D;
  /** Degrees, from the top of the picture to the bottom. */
  fov(): number;
  /** The share of the picture at the bottom that is wanted for what somebody says just now. */
  speech(): number;
  /** For the foot of a card. */
  address: string;
}
export interface Spot {
  x: number;
  y: number;
}

/** Whatever is held up goes in here. One long in here is as high as the picture is, with its middle at the origin. */
export class BeforeEyes {
  readonly group = new THREE.Group();
  private readonly holding: Holding;
  private readonly speech: { share: number } = { share: 0 };

  constructor(holding: Holding) {
    this.holding = holding;
    holding.scene.add(this.group);
    this.update();
  }
  get aspect(): number {
    return this.holding.gfx.camera.aspect;
  }
  /** Where the pointer is in here. */
  get pointer(): Spot {
    const { finger } = this.holding.input;
    const { share } = this.speech;
    return { x: (finger.x * this.aspect) / 2 / (1 - share), y: (finger.y / 2 - share / 2) / (1 - share) };
  }
  /** Something that stands in the scene, as seen from in here. */
  fromScene(matrix: THREE.Matrix4): THREE.Matrix4 {
    return this.group.matrix.clone().invert().multiply(matrix);
  }
  /** Call it once the eyes are where they will look from. */
  update(): void {
    const { eyes, fov, gfx, speech } = this.holding;
    this.speech.share = speech();
    const { share } = this.speech;
    const high = 2 * Math.tan(THREE.MathUtils.degToRad(fov() / 2)) * ARM;
    this.group.scale.setScalar(high * (1 - share));
    this.group.quaternion.copy(eyes.quaternion);
    this.group.position.set(0, (high * share) / 2, -ARM).applyQuaternion(eyes.quaternion).add(eyes.position);
    this.group.updateMatrixWorld();
    gfx.focus = ARM;
  }
  dispose(): void {
    this.group.removeFromParent();
  }
}

/** What is said for whoever cannot see it. The page reads it aloud, and it is gone with whoever said it. */
export class Aloud {
  private readonly said: HTMLElement[] = [];
  say(text: string): void {
    const words = document.createElement("p");
    words.textContent = text;
    document.querySelector("#spoken")?.append(words);
    this.said.push(words);
  }
  dispose(): void {
    for (const words of this.said) words.remove();
  }
}

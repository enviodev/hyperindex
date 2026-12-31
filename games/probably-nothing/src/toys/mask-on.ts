import type * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { smoothstep } from "../engine/math.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import type { Holding } from "./before-eyes.ts";
import { VIEWS } from "./mask-views.ts";
import type { MaskId } from "./masks.ts";
import { wearOnDuck } from "./on-the-duck.ts";
import { loadToy, type ToyModel } from "./toy-model.ts";

/** Seconds that it takes to pull one down over the eyes, and to take it off. */
const PULLS = 0.45;
/** What is heard of each, and when. */
const HEARD: Readonly<Record<MaskId, readonly (readonly [seconds: number, sound: (audio: GameAudio) => void])[]>> = {
  me: [[0.1, (audio) => audio.squeak(1.3)]],
  fox: [[0, (audio) => audio.tock(0, 0.5)], [1.2, (audio) => audio.tock(1, 0.6)]],
  glasses: [[0, (audio) => audio.squeak(1.2, 0.5)], [0.9, (audio) => audio.tock(1, 0.4)]],
  nobody: [[0.2, (audio) => audio.unfold(1, 0.6)]],
  squares: [[0.95, (audio) => audio.impact(0.05, 4, "box")], [2.7, (audio) => audio.pop(1.2, 0.5)]],
  ghost: [[0.4, (audio) => audio.creak(0.6, 0.5)]],
  toad: [[0.2, (audio) => audio.creak(0.35, 0.9)], [1.3, (audio) => audio.creak(0.3, 0.6)]],
  cow: [[0.2, (audio) => audio.meow(0.8, 0.42)], [0.9, (audio) => audio.meow(0.8, 0.5)]],
};

interface Parts {
  holding: Holding;
  /** What was worn when the page was last open, or null for whoever hasn't been at the mirror yet. */
  worn: MaskId | null;
  /** The one that rides along. */
  duck: THREE.Object3D | null;
}

/** The share of its edge that is there at the top, all but the thinnest. */
const HIDES = 0.7;

/** The mask that somebody has on during the ride: its edge round the picture, its trick, and the same one on the duck. It is changed at the mirror, in the hall or in the room. */
export class MaskOn {
  private readonly parts: Parts;
  private readonly canvas = document.createElement("canvas");
  private id: MaskId | null = null;
  /** What is seen of it: the last one is pulled off before the next comes down. */
  private seen: MaskId = "me";
  private down = 0;
  private trickAge: number | null = null;
  private hers: { model: ToyModel; copy: THREE.Object3D } | null = null;
  private isDisposed = false;
  /** Nobody sees the inside of a mask in a mirror. */
  isAtMirror = false;
  private drawn = "";

  private get isStill(): boolean {
    return this.parts.holding.gfx.reducedMotion;
  }
  constructor(parts: Parts) {
    this.parts = parts;
    const { gfx } = parts.holding;
    const game = gfx.renderer.domElement;
    Object.assign(this.canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none" });
    this.canvas.setAttribute("aria-hidden", "true");
    game.after(this.canvas);
    if (parts.worn) this.wear(parts.worn);
  }
  get worn(): MaskId | null {
    return this.id;
  }
  /** Pixels at the top of the picture that it hides. */
  get covers(): number {
    const { width, height } = this.parts.holding.input.size;
    return this.seen === "me" ? 0 : smoothstep(0, 1, this.down) * edgeFor(width, height) * HIDES;
  }
  /** From the corner with the mirror, where it was put on already. */
  wear(id: MaskId): void {
    if (id === this.id) return;
    this.id = id;
    this.trickAge = null;
    void this.dressDuck(id);
  }
  private async dressDuck(id: MaskId): Promise<void> {
    const { duck } = this.parts;
    if (!duck) return;
    const model = id === "me" ? null : await loadToy(id, this.isStill);
    if (this.isDisposed || this.id !== id) return void (model && scrapWithPictures(model.group));
    this.undressDuck();
    if (!model) return;
    const copy = wearOnDuck(duck, model.group, id === "glasses");
    duck.add(copy);
    this.hers = { model, copy };
  }
  private undressDuck(): void {
    if (!this.hers) return;
    this.hers.copy.removeFromParent();
    scrapWithPictures(this.hers.model.group);
    this.hers = null;
  }
  /** What it does. Pressed twice, it starts once. */
  trick(): void {
    if (!this.id || this.trickAge !== null) return;
    this.trickAge = 0;
  }

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { audio } = this.parts.holding;
    if (this.id && this.trickAge !== null) {
      const before = this.trickAge;
      this.trickAge += dt;
      for (const [at, sound] of HEARD[this.id]) if ((before < at || (before === 0 && at === 0)) && this.trickAge >= at) sound(audio);
      if (this.trickAge >= VIEWS[this.id].seconds) this.trickAge = null;
    }
    const isDown = this.id !== null && this.seen === this.id && !this.isAtMirror;
    this.down = this.isStill ? Number(isDown) : Math.min(1, Math.max(0, this.down + (isDown ? dt : -dt) / PULLS));
    if (this.down === 0 && this.id) this.seen = this.id;
    this.draw();
  }
  private draw(): void {
    const { canvas, seen, down, trickAge } = this;
    const { width, height } = this.parts.holding.input.size;
    // Nothing moves on most pictures, and then nothing is drawn.
    const looks = [seen, down, trickAge, width, height].join();
    if (looks === this.drawn) return;
    this.drawn = looks;
    const sharp = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(width * sharp) || canvas.height !== Math.round(height * sharp)) [canvas.width, canvas.height] = [Math.round(width * sharp), Math.round(height * sharp)];
    const pencil = canvas.getContext("2d")!;
    pencil.setTransform(sharp, 0, 0, sharp, 0, 0);
    pencil.clearRect(0, 0, width, height);
    if (down === 0) return;
    // It comes down over the eyes from above, and is a bit too large until it sits.
    const sits = smoothstep(0, 1, down);
    pencil.translate(width / 2, height / 2 - (1 - sits) * height * 1.25);
    pencil.scale(1.25 - sits * 0.25, 1.25 - sits * 0.25);
    pencil.translate(-width / 2, -height / 2);
    // Whoever wants less movement gets the middle of the trick as a picture.
    VIEWS[seen].draw(pencil, { width, height, edge: edgeFor(width, height) }, trickAge !== null && this.isStill ? VIEWS[seen].seconds * 0.6 : trickAge);
  }

  dispose(): void {
    this.isDisposed = true;
    this.undressDuck();
    this.canvas.remove();
  }
}
/** In pixels. On a phone, what is said begins right beside it. */
export const edgeFor = (width: number, height: number): number => Math.min(width * 0.055, height * 0.085, 72);

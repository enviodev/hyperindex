import type * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import { smoothstep } from "../engine/math.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import type { Holding } from "./before-eyes.ts";
import { BigSquares } from "./big-squares.ts";
import { MaskStop } from "./mask-stop.ts";
import { VIEWS } from "./mask-views.ts";
import type { MaskId } from "./masks.ts";
import { wearOnDuck } from "./on-the-duck.ts";
import { loadToy, type ToyModel } from "./toy-model.ts";

/** Seconds that it takes to pull one down over the eyes, and to take it off. */
const PULLS = 0.45;
/** Written on the small mirror. */
export const CHANGE = { text: "Change your mask (M)", key: "KeyM" } as const;

/** What is heard of each, and when. */
const HEARD: Readonly<Record<MaskId, readonly (readonly [seconds: number, sound: (audio: GameAudio) => void])[]>> = {
  me: [[0.1, (audio) => audio.humThroughWall(0.7, 1.4)]],
  fox: [0, 0.6, 1.2].map((at, i) => [at, (audio: GameAudio) => audio.tock(i, 0.5)] as const),
  glasses: [[0, (audio) => audio.boing(0.6, 0.8)]],
  nobody: [[0.2, (audio) => audio.unfold(1, 0.6)], [1.8, (audio) => audio.unfold(0.9, 0.6)]],
  squares: [[0.95, (audio) => audio.impact(0.1, 4, "box")], [3.1, (audio) => audio.pop(1.2, 0.5)]],
  ghost: [[0, (audio) => audio.scrape(0.4)], [0.5, (audio) => audio.humThroughWall(0.8, 0.8)]],
  honey: [[1.5, (audio) => audio.impact(0.05, 2, "box")], [2.4, (audio) => audio.squeak(1.6, 0.4)]],
  dinosaur: [[0, (audio) => audio.squeak(0.5)], [3, (audio) => audio.pop(0.8)]],
  toad: [[0.5, (audio) => audio.creak(0.35, 0.9)]],
  cow: [[0.2, (audio) => audio.meow(0.8, 0.42)], [0.75, (audio) => audio.meow(0.8, 0.5)]],
  owl: [[5, (audio) => audio.creak(4, 0.5)]],
  horn: [[0, (audio) => audio.stomp(0.6)], [2, (audio) => audio.squeak(0.7, 0.5)]],
};

interface Parts {
  holding: Holding;
  /** What was worn when the page was last open, or null for whoever hasn't been at the mirror yet. */
  worn: MaskId | null;
  /** The one that rides along, as `place` made it. */
  duck: THREE.Object3D | null;
  /** Another one was put on, wherever that was. */
  onWear(id: MaskId): void;
}

/** The mask that somebody has on during the ride: its edge round the picture, its trick, the same one on the duck, and a small mirror to change it anywhere. */
export class MaskOn {
  readonly button = document.createElement("button");
  private readonly parts: Parts;
  private readonly canvas = document.createElement("canvas");
  private readonly squares: BigSquares;
  private readonly isStill: boolean;
  private id: MaskId | null = null;
  /** What is seen of it: the last one is pulled off before the next comes down. */
  private seen: MaskId = "me";
  private down = 0;
  private trickAge: number | null = null;
  private hers: { model: ToyModel; copy: THREE.Object3D } | null = null;
  private stop: MaskStop | null = null;
  private isFetching = false;
  /** Not any more, if somebody changed their mind while it was fetched. */
  private wantsMirror = false;
  private isDisposed = false;
  private drawn = "";

  constructor(parts: Parts) {
    this.parts = parts;
    const { gfx } = parts.holding;
    this.isStill = gfx.reducedMotion;
    const game = gfx.renderer.domElement;
    this.squares = new BigSquares(game);
    Object.assign(this.canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none" });
    this.canvas.setAttribute("aria-hidden", "true");
    game.after(this.canvas);
    Object.assign(this.button, { type: "button", title: CHANGE.text, innerHTML: SMALL_MIRROR, onclick: () => void this.openMirror() });
    this.button.setAttribute("aria-label", CHANGE.text);
    Object.assign(this.button.style, { position: "fixed", left: "max(14px, env(safe-area-inset-left))", bottom: "max(14px, env(safe-area-inset-bottom))", width: "52px", height: "52px", padding: "0", border: "0", background: "none", cursor: "pointer", touchAction: "manipulation" });
    this.button.onkeydown = (event) => void ((event.key === "Enter" || event.key === " ") && event.stopPropagation());
    this.canvas.after(this.button);
    this.button.hidden = true;
    addEventListener("keydown", this.onKey);
    if (parts.worn) this.wear(parts.worn);
  }
  /** Not while a word is being typed on something. */
  private readonly onKey = (event: KeyboardEvent): void => {
    if (event.code === CHANGE.key && !event.repeat && !event.metaKey && !event.ctrlKey && this.parts.holding.input.onKey === null && this.id) void this.openMirror();
  };

  get worn(): MaskId | null {
    return this.id;
  }
  /** The mirror is held up. The ride then waits, and doesn't update its hands. */
  get isBusy(): boolean {
    return this.stop !== null;
  }
  /** From the corner with the mirror, where it was put on already. */
  wear(id: MaskId): void {
    if (id === this.id) return;
    this.id = id;
    this.button.hidden = false;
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
    // Hers is too large here too. She likes it that way.
    const copy = wearOnDuck(duck, model.group, 0.92);
    duck.parent!.add(copy);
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
    if (!this.id || this.trickAge !== null || this.stop) return;
    this.trickAge = 0;
    if (this.id === "glasses") this.squares.begin(VIEWS.glasses.seconds);
  }

  async openMirror(): Promise<void> {
    this.wantsMirror = true;
    if (this.isFetching || this.stop) return;
    this.isFetching = true;
    this.button.style.opacity = "0.5";
    const stop = await MaskStop.load({ holding: this.parts.holding, worn: this.id, isInHand: true });
    this.isFetching = false;
    this.button.style.opacity = "1";
    if (this.isDisposed || !this.wantsMirror) return stop.dispose();
    this.stop = stop;
    this.button.hidden = true;
    stop.begin();
  }

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { holding: { input, audio }, onWear } = this.parts;
    if (input.justPressed("pause")) this.wantsMirror = false;
    if (this.stop) {
      if (input.justPressed("pause")) this.stop.putAway();
      this.stop.update(dt);
      if (this.stop.isOver) {
        const { worn } = this.stop;
        this.stop.dispose();
        this.stop = null;
        this.button.hidden = false;
        if (worn && worn !== this.id) {
          this.wear(worn);
          onWear(worn);
        }
      }
    }
    if (this.id && this.trickAge !== null) {
      const before = this.trickAge;
      this.trickAge += dt;
      for (const [at, sound] of HEARD[this.id]) if ((before < at || (before === 0 && at === 0)) && this.trickAge >= at) sound(audio);
      if (this.trickAge >= VIEWS[this.id].seconds) this.trickAge = null;
    }
    // Off while the mirror is there: nobody sees the inside of a mask in a mirror.
    const isDown = this.id !== null && this.seen === this.id && !this.stop;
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
  /** Right after each picture, in the same turn. */
  afterPicture(dt: number): void {
    this.stop?.afterPicture(dt);
    this.squares.afterPicture(dt);
  }

  dispose(): void {
    this.isDisposed = true;
    removeEventListener("keydown", this.onKey);
    this.stop?.dispose();
    this.undressDuck();
    this.squares.dispose();
    this.canvas.remove();
    this.button.remove();
  }
}
/** In pixels. A phone has less room at its sides. */
export const edgeFor = (width: number, height: number): number => Math.min(width * 0.085, height * 0.085, 72);

const SMALL_MIRROR = `<svg viewBox="0 0 52 52" width="52" height="52" aria-hidden="true"><path d="M26 33v15" stroke="#4b2f22" stroke-width="11" stroke-linecap="round"/><path d="M26 33v15" stroke="#e2483b" stroke-width="6" stroke-linecap="round"/><circle cx="26" cy="20" r="17.5" fill="#ffcf45" stroke="#4b2f22" stroke-width="2.5"/><circle cx="26" cy="20" r="12" fill="#bfe8f2" stroke="#4b2f22" stroke-width="2"/><circle cx="22" cy="18" r="1.8" fill="#4b2f22"/><circle cx="30" cy="18" r="1.8" fill="#4b2f22"/><path d="M21.5 23.5q4.5 4 9 0" fill="none" stroke="#4b2f22" stroke-width="2" stroke-linecap="round"/></svg>`;

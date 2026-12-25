import type * as THREE from "three";
import { scrapWithPictures } from "../world/workshop.ts";
import type { Holding } from "./before-eyes.ts";
import { scrapProps, SecretsInHand } from "./secrets-in-hand.ts";
import { ToyInHand } from "./toy-in-hand.ts";
import { loadToy, type ToyModel } from "./toy-model.ts";
import type { Toy } from "./toys.ts";

/** On the one that has more to do than its trick. */
const TEST = "Play the secrets game";

interface Parts {
  holding: Holding;
  toy: Toy;
  /** Where it lies, in the space of the scene. */
  home: () => THREE.Matrix4;
  /** It lay about, and can be taken along. */
  canBeKept?: boolean;
}

/** One toy, from being taken until it is home again. This is all that a ride, the room or the tray has to know. */
export class PlayWith {
  readonly toy: Toy;
  private readonly parts: Parts;
  private readonly model: ToyModel;
  private readonly isOurs: boolean;
  private hand: ToyInHand | null = null;
  private test: SecretsInHand | null = null;
  private isFetching = false;
  private isDisposed = false;

  /** For one that nobody has loaded yet. */
  static async take({ startsWith = "toy", ...parts }: Parts & { startsWith?: "toy" | "test" }): Promise<PlayWith> {
    const play = new PlayWith({ ...parts, model: await loadToy(parts.toy.id, parts.holding.gfx.reducedMotion) }, true);
    if (startsWith === "test") await play.beginTest();
    return play;
  }
  /** `model` stays with whoever loaded it. */
  constructor({ model, ...parts }: Parts & { model: ToyModel }, isOurs = false) {
    [this.toy, this.parts, this.model, this.isOurs] = [parts.toy, parts, model, isOurs];
    this.hold();
  }
  private hold(): void {
    const { parts, model, toy } = this;
    const alsoDo = toy.id === "keeper" ? { text: TEST, press: () => void this.beginTest() } : null;
    this.hand = new ToyInHand({ ...parts, model, ...(alsoDo ? { alsoDo } : {}) });
  }
  private async beginTest(): Promise<void> {
    if (this.isFetching) return;
    this.isFetching = true;
    const test = await SecretsInHand.prepare();
    this.isFetching = false;
    if (this.isDisposed || this.hand?.isGone) return scrapProps(test);
    this.hand?.dispose();
    this.hand = null;
    this.test = new SecretsInHand(this.parts.holding, this.model, test);
  }
  get isGone(): boolean {
    return this.hand?.isGone ?? false;
  }
  /** Somebody has taken it along, and not put it back. */
  get isKept(): boolean {
    return this.hand?.isKept ?? false;
  }
  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    this.hand?.update(dt);
    if (!this.test) return;
    this.test.update(dt);
    if (!this.test.isGone) return;
    this.test.dispose();
    this.test = null;
    this.hold();
  }
  dispose(): void {
    this.isDisposed = true;
    this.hand?.dispose();
    this.test?.dispose();
    if (this.isOurs) scrapWithPictures(this.model.group);
  }
}

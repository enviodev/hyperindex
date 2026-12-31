import * as THREE from "three";
import type { Grip, Hands } from "../play/hands.ts";
import type { Services } from "../services.ts";
import type { Holding } from "../toys/before-eyes.ts";
import { FullSet, hasThemAll } from "../toys/full-set.ts";
import { holdingIn } from "../toys/holding.ts";
import { layDown } from "../toys/lay-down.ts";
import { MaskStop } from "../toys/mask-stop.ts";
import { PlayWith } from "../toys/play-with.ts";
import { loadToy, type ToyModel } from "../toys/toy-model.ts";
import { type Toy, type ToyId, TOYS } from "../toys/toys.ts";
import { ToyTray } from "../toys/tray.ts";
import { PAINT, put, turned, Workbench } from "../world/workshop.ts";

interface Stand {
  at: readonly [x: number, y: number, z: number];
  turn: number;
  size: number;
}
/** Those from the rides look out of the chest, the newest first. In its own space. */
const IN_THE_CHEST: readonly Stand[] = [{ at: [0.12, 0.42, 0.02], turn: 0.2, size: 1.2 }, { at: [-0.26, 0.4, 0.04], turn: -0.3, size: 1.1 }, { at: [0.38, 0.38, 0], turn: 0.5, size: 1 }];
const MIRROR: Stand = { at: [2.66, 1.42, -0.56], turn: -Math.PI / 2, size: 1 };

const spotFor = ({ at, turn, size }: Stand): THREE.Group => {
  const spot = new THREE.Group();
  spot.position.set(...at);
  spot.rotation.y = turn;
  spot.scale.setScalar(size);
  return spot;
};
const smallMirror = (): Promise<THREE.Group> =>
  new Workbench("a small mirror")
    .add("paint", put(turned(0.1, 0.1, 0.018, 36, 0.006), 0, 0, 0, { tilt: Math.PI / 2 }), PAINT.red, 0.3)
    .add("paint", put(turned(0.02, 0.024, 0.14, 16), 0, -0.16, 0), PAINT.red, 0.3)
    .add("gloss", put(turned(0.082, 0.082, 0.02, 36), 0, 0, 0.002, { tilt: Math.PI / 2 }), "#cfe8f2")
    .glue();

export interface ForgottenToysParts {
  services: Services;
  scene: THREE.Scene;
  hands: Hands;
  /** What was found on rides looks out of it, and can be taken out of it. */
  chest: THREE.Object3D;
  /** Nothing else is going on, so that they may be touched. */
  isFree(): boolean;
}

/** The chest with the toys that were found on rides, and the mirror. Nobody speaks about them, and nobody is told how many there are. */
export class ForgottenToys {
  private readonly parts: ForgottenToysParts;
  private readonly holding: Holding;
  private readonly grips: Grip[] = [];
  private play: PlayWith | null = null;
  private tray: ToyTray | null = null;
  private stop: MaskStop | null = null;
  private set: FullSet | null = null;
  /** Something is being fetched, and nothing else is to be taken meanwhile. */
  private isFetching = false;
  private isDisposed = false;

  static async load(parts: ForgottenToysParts): Promise<ForgottenToys> {
    const { services: { save, gfx } } = parts;
    const looksOut = found(save.data.toys).reverse().slice(0, IN_THE_CHEST.length);
    const [inChest, mirror] = await Promise.all([
      Promise.all(looksOut.map(({ id }) => loadToy(id, gfx.reducedMotion))),
      save.data.worn ? smallMirror() : null,
    ]);
    return new ForgottenToys(parts, inChest, mirror);
  }
  private constructor(parts: ForgottenToysParts, inChest: readonly ToyModel[], mirror: THREE.Group | null) {
    this.parts = parts;
    const { scene, chest, services } = parts;
    this.holding = holdingIn(services, { scene, eyes: services.gfx.camera, wordsFrom: "below" });
    for (const [i, { group }] of inChest.entries()) {
      const spot = spotFor(IN_THE_CHEST[i]!);
      layDown(group, spot);
      chest.add(spot);
    }
    if (inChest.length > 0) this.press("toy-chest", chest, 0.4, () => this.openChest());
    if (!mirror) return;
    const hangs = spotFor(MIRROR).add(mirror);
    scene.add(hangs);
    this.press("mirror", hangs, 0.14, () => void this.lookInMirror());
  }
  private press(id: string, object: THREE.Object3D, radius: number, onPress: () => void): void {
    const { hands, scene, isFree } = this.parts;
    const isIdle = () => !this.isBusy && isFree();
    const grip: Grip = { id, verb: "press", clicks: "key", on: scene, object, radius, isWhole: true, get enabled() { return isIdle(); }, onPress };
    this.grips.push(grip);
    hands.add(grip);
  }

  /** Something is held up, and the hands are nobody else's. */
  get isBusy(): boolean {
    return this.play !== null || this.tray !== null || this.stop !== null || this.isShowing || this.isFetching;
  }
  /** Everybody goes by on a train, in a place of their own. The room isn't seen, and its eyes are theirs. */
  get isShowing(): boolean {
    return this.set !== null;
  }

  private onPutBack: (() => void) | null = null;
  private openChest(): void {
    const { holding } = this;
    this.parts.hands.lookAway();
    const tray = new ToyTray({ holding, found: new Set(found(this.parts.services.save.data.toys).map(({ id }) => id)) });
    this.tray = tray;
    tray.onTake = (toy, model, home) => {
      this.play = new PlayWith({ holding, toy, model, home });
      this.onPutBack = () => tray.putBack();
    };
  }
  private async lookInMirror(): Promise<void> {
    const { services, hands } = this.parts;
    const { save } = services;
    hands.lookAway();
    this.isFetching = true;
    const stop = await MaskStop.load({ holding: this.holding, worn: save.data.worn, isInHand: true });
    this.isFetching = false;
    if (this.isDisposed) return stop.dispose();
    this.stop = stop;
    stop.onWear = (id) => {
      save.data.worn = id;
      save.write();
    };
    stop.begin();
  }
  private async showEverybody(): Promise<void> {
    this.isFetching = true;
    const { gfx, save } = this.parts.services;
    const set = await FullSet.load({ holding: this.holding, worn: save.data.worn ?? "me" });
    this.isFetching = false;
    if (this.isDisposed) return set.dispose();
    this.set = set;
    gfx.setScene(set.scene);
  }

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { services: { input, gfx, save }, scene } = this.parts;
    this.tray?.update(dt);
    this.play?.update(dt);
    if (this.play?.isGone) {
      this.play.dispose();
      this.play = null;
      this.onPutBack?.();
      this.onPutBack = null;
      input.releaseAll();
      if (!this.tray && hasThemAll(new Set(save.data.toys as ToyId[]))) void this.showEverybody();
    }
    if (this.tray?.isGone) {
      this.tray.dispose();
      this.tray = null;
      input.releaseAll();
    }
    if (this.stop) {
      if (input.justPressed("pause") && !this.stop.isBusy) this.stop.putAway();
      this.stop.update(dt);
      if (this.stop.isOver) {
        this.stop.dispose();
        this.stop = null;
        input.releaseAll();
      }
    }
    if (!this.set) return;
    this.set.update(dt);
    if (!this.set.isOver) return;
    this.set.dispose();
    this.set = null;
    gfx.setScene(scene);
  }
  /** Right after each picture. */
  afterPicture(dt: number): void {
    this.stop?.afterPicture(dt);
  }
  /** Their models are in the room, and go with it. */
  dispose(): void {
    this.isDisposed = true;
    for (const held of [this.play, this.tray, this.stop, this.set]) held?.dispose();
    for (const grip of this.grips) this.parts.hands.remove(grip);
  }
}
/** In the order they were found. */
const found = (ids: readonly string[]): Toy[] => ids.flatMap((id) => TOYS.filter((toy) => toy.id === id && toy.isOn));

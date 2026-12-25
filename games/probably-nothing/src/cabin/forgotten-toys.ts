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
import type { Lies } from "../toys/where.ts";
import { PAINT, put, turned, Workbench } from "../world/workshop.ts";

type InTheRoom = Extract<Lies, { room: unknown }>["room"];
interface Stand {
  at: readonly [x: number, y: number, z: number];
  turn: number;
  size: number;
}
/** Where each of them lies about. All of these can be seen from where the player sits. */
const STANDS: Record<InTheRoom, Stand> = {
  door: { at: [2.0, 0, -0.62], turn: -0.9, size: 1.6 },
  cushion: { at: [-1.25, 0, -0.5], turn: 0.6, size: 1.5 },
  chest: { at: [-1.75, 0, 0.12], turn: 0.9, size: 1.5 },
  rug: { at: [1.35, 0, -0.45], turn: -0.6, size: 1.6 },
  television: { at: [0.03, 1.2, -1.02], turn: 0.1, size: 1 },
};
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
  completed: readonly string[];
  /** Nothing else is going on, so that they may be touched. */
  isFree(): boolean;
}

/** The child's toys that lie about in the room, the chest with those from the rides, and the mirror. Nobody speaks about them, and nobody is told how many there are. */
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
    const { services: { save, gfx }, completed } = parts;
    const lying = TOYS.flatMap((toy) => (toy.isOn && "room" in toy.at && completed.includes(toy.at.after) ? [{ toy, stand: STANDS[toy.at.room] }] : []));
    const looksOut = fromRides(save.data.toys).reverse().slice(0, IN_THE_CHEST.length);
    const [there, inChest, mirror] = await Promise.all([
      Promise.all(lying.map(async ({ toy, stand }) => ({ toy, stand, model: await loadToy(toy.id, gfx.reducedMotion) }))),
      Promise.all(looksOut.map(({ id }) => loadToy(id, gfx.reducedMotion))),
      save.data.worn ? smallMirror() : null,
    ]);
    return new ForgottenToys(parts, there, inChest, mirror);
  }
  private constructor(parts: ForgottenToysParts, there: readonly { toy: Toy; stand: Stand; model: ToyModel }[], inChest: readonly ToyModel[], mirror: THREE.Group | null) {
    this.parts = parts;
    const { scene, chest, services } = parts;
    this.holding = holdingIn(services, { scene, eyes: services.gfx.camera, wordsFrom: "below" });
    for (const { toy, stand, model } of there) {
      const spot = spotFor(stand);
      layDown(model.group, spot);
      scene.add(spot);
      this.press(`toy-${toy.id}`, spot, 0.16, () => this.take(toy, model, spot));
    }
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
    const grip: Grip = { id, verb: "press", on: scene, object, radius, isWhole: true, get enabled() { return isIdle(); }, onPress };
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

  // ---- What can be taken ----

  private take(toy: Toy, model: ToyModel, spot: THREE.Object3D): void {
    this.parts.hands.lookAway();
    this.remember(toy.id);
    spot.updateWorldMatrix(true, false);
    this.play = new PlayWith({ holding: this.holding, toy, model, home: () => spot.matrixWorld });
    this.onPutBack = () => layDown(model.group, spot);
  }
  private onPutBack: (() => void) | null = null;
  private remember(id: ToyId): void {
    const { save } = this.parts.services;
    if (save.data.toys.includes(id)) return;
    save.data.toys.push(id);
    save.write();
  }
  private openChest(): void {
    const { holding } = this;
    this.parts.hands.lookAway();
    const tray = new ToyTray({ holding, found: new Set(fromRides(this.parts.services.save.data.toys).map(({ id }) => id)) });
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
const fromRides = (found: readonly string[]): Toy[] => found.flatMap((id) => TOYS.filter((toy) => toy.id === id && toy.isOn && "ride" in toy.at));

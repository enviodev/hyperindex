import * as THREE from "three";
import { markMoving } from "../engine/raytrace-surface.ts";
import type { Grip } from "../play/hands.ts";
import { holdingIn } from "../toys/holding.ts";
import { layDown } from "../toys/lay-down.ts";
import { PlayWith } from "../toys/play-with.ts";
import { loadToy, type ToyModel } from "../toys/toy-model.ts";
import { type Toy, TOYS } from "../toys/toys.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { board, PAINT, put, scrap, scrapWithPictures, turned, Workbench } from "../world/workshop.ts";
import type { Ride } from "./ride.ts";

const IN_SIGHT = 45;
const BEHIND = 4;
/** Metres ahead at which it can be taken, and from which the wagon goes a little slower. */
const REACH = { most: 9, least: 0.4 };
const SLOWS_WITHIN = 8;
const PACE = 0.6;
/** Beside the track, where a claimed hall has nothing else. On the left a phone sees it for longest. */
const X = -1.7;
/** A toy of twenty centimetres is only a dot from the wagon, and what stands on the desk hides whatever is low. */
const LARGER = 3.4;

type OnTheLine = Extract<Toy["at"], { ride: unknown }>;
/** How high above the floor it is, and what it stands or hangs on there. */
const STANDS: Record<OnTheLine["on"], { y: number; makes(bench: Workbench): Workbench }> = {
  floor: { y: 0.3, makes: (bench) => bench.add("card", put(board(0.8, 0.3, 0.62, 0.02), 0, 0.15, 0)).add("paint", put(board(0.1, 0.305, 0.626, 0.02), 0, 0.15, 0), PAINT.cream, 0.2) },
  crate: {
    y: 0.5,
    makes: (bench) => {
      bench.add("wood", put(board(0.84, 0.05, 0.64, 0.01), 0, 0.475, 0));
      for (const side of [-1, 1]) for (const y of [0.1, 0.32]) bench.add("wood", put(board(0.84, 0.17, 0.04, 0.01), 0, y, side * 0.29)).add("wood", put(board(0.04, 0.17, 0.56, 0.01), side * 0.39, y, 0));
      return bench;
    },
  },
  shelf: {
    y: 0.8,
    makes: (bench) => {
      bench.add("paint", put(board(0.84, 0.06, 0.5, 0.015), 0, 0.77, 0), PAINT.teal, 0.4);
      for (const side of [-1, 1]) bench.add("wood", put(board(0.06, 0.74, 0.42, 0.012), side * 0.34, 0.37, 0));
      return bench;
    },
  },
  /** Under the brow of a mask, whose back is a hand away from the middle of it. */
  nail: {
    y: 0.85,
    makes: (bench) => bench.add("wood", put(turned(0.03, 0.035, 1.26, 16), 0, 0.63, -0.06)).add("wood", put(turned(0.2, 0.22, 0.05, 24), 0, 0.025, -0.06)).add("paint", put(turned(0.03, 0.03, 0.28, 12), 0, 1.22, 0.08, { tilt: Math.PI / 2 }), PAINT.red, 0.3),
  },
};

const toyOn = (look: string): Toy | undefined => TOYS.find(({ isOn, at }) => isOn && "ride" in at && at.ride === look);
/** Where the forgotten toy of a chapter lies. Nothing else happens there. */
export function lyingHall(look: string): number | null {
  const at = toyOn(look)?.at;
  return at && "hall" in at ? at.hall : null;
}

/** The toy that somebody forgot beside the line. Nobody speaks about it. One press takes it, and the wagon stops for as long as it is in the hand. */
export class LyingToy {
  private readonly ride: Ride;
  private readonly toy: Toy;
  private readonly model: ToyModel;
  private readonly stand: THREE.Group;
  /** Where it lies. The hands may push this about, and the toy is out of it while it is held. */
  private readonly spot = new THREE.Group();
  private readonly grip: Grip;
  private play: PlayWith | null = null;
  private isTaken = false;

  /** Null where there is none, or for whoever has it already. */
  static async load(look: string, ride: Ride): Promise<LyingToy | null> {
    const toy = toyOn(look);
    if (!toy || !("ride" in toy.at) || ride.services.save.data.toys.includes(toy.id)) return null;
    try {
      const [model, stand] = await Promise.all([loadToy(toy.id, ride.services.gfx.reducedMotion), STANDS[toy.at.on].makes(new Workbench(`under the ${toy.id}`)).glue()]);
      return new LyingToy(ride, toy, toy.at, model, stand);
    } catch (error) {
      console.warn(`The ${toy.id} didn't load. The ride goes on without it.`, error);
      return null;
    }
  }
  private constructor(ride: Ride, toy: Toy, { hall, on }: OnTheLine, model: ToyModel, stand: THREE.Group) {
    [this.ride, this.toy, this.model, this.stand] = [ride, toy, model, stand];
    const at = new THREE.Vector3(X, 0, -(hall + 0.5) * HALL_LENGTH);
    // To whoever comes.
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.35, 0));
    stand.position.copy(at);
    stand.quaternion.copy(turn);
    this.spot.position.copy(at).setY(STANDS[on].y);
    this.spot.quaternion.copy(turn);
    this.spot.scale.setScalar(LARGER);
    this.spot.updateMatrix();
    markMoving(model.group);
    ride.scene.add(stand, this.spot);
    layDown(model.group, this.spot);
    this.grip = { id: `lying-${toy.id}`, verb: "press", on: ride.scene, object: this.spot, radius: 0.17, isWhole: true, needsTap: true, enabled: false, onPress: () => this.take() };
    ride.hands.add(this.grip);
  }
  /** It is in the hand, and the hands are nobody else's. */
  get isHeld(): boolean {
    return this.play !== null;
  }
  private take(): void {
    if (this.play || this.isTaken) return;
    const { ride, toy, model } = this;
    ride.fast = false;
    ride.brakes.set("toy", 0);
    ride.hands.letGo();
    ride.hands.lookAway();
    ride.services.audio.brake();
    this.play = new PlayWith({ holding: holdingIn(ride.services, { scene: ride.scene, eyes: ride.camera, wordsFrom: "above" }), toy, model, home: () => this.spot.matrix, canBeKept: true });
  }
  private letGo(): void {
    const { play, ride } = this;
    if (!play) return;
    this.play = null;
    this.isTaken = play.isKept;
    play.dispose();
    ride.brakes.delete("toy");
    ride.services.input.releaseAll();
    layDown(this.model.group, this.spot);
    if (!this.isTaken) return;
    const { save } = ride.services;
    if (!save.data.toys.includes(this.toy.id)) save.data.toys.push(this.toy.id);
    save.write();
  }
  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { ride, stand, spot, grip, play } = this;
    const ahead = ride.z - stand.position.z;
    const isInSight = ahead < IN_SIGHT && ahead > -BEHIND;
    stand.visible = isInSight;
    if (play) {
      play.update(dt);
      if (play.isGone) this.letGo();
      return;
    }
    spot.visible = isInSight && !this.isTaken;
    grip.enabled = spot.visible && ahead < REACH.most && ahead > REACH.least;
    if (spot.visible && !ride.fast && ahead > 0 && ahead < SLOWS_WITHIN) ride.brakes.set("near a toy", PACE);
    else ride.brakes.delete("near a toy");
    // Further than an arm: the wagon stops for it all the same.
    if (ride.hands.claimed === grip) this.take();
  }
  /** For whoever goes somewhere else with it in the hand: it is back where it lay. */
  drop(): void {
    this.letGo();
  }
  dispose(): void {
    const { play, ride, grip, stand, spot, model } = this;
    play?.dispose();
    ride.hands.remove(grip);
    stand.removeFromParent();
    spot.removeFromParent();
    scrap(stand);
    scrapWithPictures(model.group);
  }
}

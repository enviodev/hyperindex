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
const BEHIND = 26;
/** Metres ahead at which it can be taken. */
const REACH = { most: 13, least: 0.4 };
/** Metres ahead between which the wagon goes a little slower: any nearer, and on an upright telephone it is beside the picture. Whoever looks at it stops anyway. */
const SLOWS = { from: 9, to: 5 };
const PACE = 0.7;
/** Beside the track, where a claimed hall has nothing else. On the left a phone sees it for longest. Metres into the hall, and from the middle of the line. */
export const LIES = { side: -1, into: HALL_LENGTH / 2, x: 1.7 } as const;
/** A toy of twenty centimetres is only a dot from the wagon, and what stands on the desk hides whatever is low. */
const LARGER = 3.4;

/** How high above the floor it is, and what it stands or hangs on there. */
const STANDS: Record<Toy["at"]["on"], { y: number; makes(bench: Workbench): Workbench }> = {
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

const toysOn = (look: string): Toy[] => TOYS.filter(({ isOn, at }) => isOn && at.ride === look);
/** Where the forgotten toys of a chapter lie. Nothing else happens there. */
export const lyingHalls = (look: string): number[] => toysOn(look).map(({ at }) => at.hall);

/** The toy that somebody forgot beside the line. Nobody speaks about it. One press takes it, and the wagon stands for as long as it is in the hand. */
export class LyingToy {
  private readonly ride: Ride;
  private readonly toy: Toy;
  private readonly model: ToyModel;
  private readonly stand: THREE.Group;
  /** Where it lies. The hands may push this about, and the toy is out of it while it is held. */
  private readonly spot = new THREE.Group();
  private readonly grip: Grip;
  private readonly brake: string;
  private play: PlayWith | null = null;
  private isTaken = false;

  /** Without those that somebody has already. */
  static async loadAll(look: string, ride: Ride): Promise<LyingToy[]> {
    const left = toysOn(look).filter(({ id }) => !ride.services.save.data.toys.includes(id));
    return (await Promise.all(left.map((toy) => LyingToy.load(toy, ride)))).filter((toy) => toy !== null);
  }
  private static async load(toy: Toy, ride: Ride): Promise<LyingToy | null> {
    try {
      const [model, stand] = await Promise.all([loadToy(toy.id, ride.services.gfx.reducedMotion), STANDS[toy.at.on].makes(new Workbench(`under the ${toy.id}`)).glue()]);
      return new LyingToy(ride, toy, toy.at, model, stand);
    } catch (error) {
      console.warn(`The ${toy.id} didn't load. The ride goes on without it.`, error);
      return null;
    }
  }
  private constructor(ride: Ride, toy: Toy, { hall, on }: Toy["at"], model: ToyModel, stand: THREE.Group) {
    [this.ride, this.toy, this.model, this.stand, this.brake] = [ride, toy, model, stand, `near the ${toy.id}`];
    const at = new THREE.Vector3(LIES.side * LIES.x, 0, -hall * HALL_LENGTH - LIES.into);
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
    this.grip = { id: `lying-${toy.id}`, verb: "press", on: ride.scene, object: this.spot, radius: 0.17, isWhole: true, isLookedAt: true, enabled: false, onPress: () => this.take() };
    ride.hands.add(this.grip);
  }
  /** It is in the hand, and the hands are nobody else's. */
  get isHeld(): boolean {
    return this.play !== null;
  }
  private take(): void {
    if (this.play || this.isTaken) return;
    const { ride, toy, model } = this;
    if (ride.speed !== 0) ride.services.audio.brake();
    // Held back and not stopped: whoever took it in passing goes on with their way once they have put it down.
    ride.brakes.set(this.brake, 0);
    ride.hands.letGo();
    ride.hands.lookAway();
    this.play = new PlayWith({ holding: holdingIn(ride.services, { scene: ride.scene, eyes: ride.camera, wordsFrom: "above" }), toy, model, home: () => this.spot.matrix, canBeKept: true });
  }
  private letGo(): void {
    const { play, ride } = this;
    if (!play) return;
    this.play = null;
    this.isTaken = true;
    ride.brakes.delete(this.brake);
    play.dispose();
    ride.services.input.releaseAll();
    layDown(this.model.group, this.spot);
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
    if (spot.visible && !ride.fast && ahead > SLOWS.to && ahead < SLOWS.from) ride.brakes.set(this.brake, PACE);
    else ride.brakes.delete(this.brake);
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

import type * as THREE from "three";
import { board, put, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { ball, trottingDog } from "./shapes.ts";
import { comesRound, Sight, type SightHost, type Spot } from "./sight.ts";

const RADIUS = 0.46;
/** Metres it rolls to either side, and seconds there and back. */
const REACH = 0.34;
const EVERY = 4.4;
const LEGS = [[0.09, 0.055, 0], [0.09, -0.055, 1], [-0.09, 0.055, 1], [-0.09, -0.055, 0]] as const;

/** The same coin, with a dog. The dog runs, the coin rolls, and neither gets anywhere. */
export class DogOnACoin extends Sight {
  protected readonly still = 0.5;
  private readonly coin: THREE.Group;
  private readonly dog: THREE.Group;
  private readonly legs: readonly THREE.Object3D[];
  static async load(host: SightHost, spot: Spot): Promise<Sight> {
    const { body, leg } = trottingDog();
    const plank = new Workbench("plank for a coin").add("wood", put(board(1.5, 0.1, 0.5, 0.045), 0, 0.05, 0));
    // A stop at each end, or it would be gone.
    for (const side of [-1, 1]) plank.add("paint", ball(0.12, side * 0.72, 0.1, 0, [0.8, 1, 1.6]), "#ee8a7a", 0);
    return new DogOnACoin(host, spot, await plank.glue(), await coin("bitcoin", RADIUS), await body, await leg);
  }
  private constructor(host: SightHost, spot: Spot, plank: THREE.Group, rolling: THREE.Group, dog: THREE.Group, leg: THREE.Group) {
    super(host, { ...spot, x: 1.8, turn: 0.25 });
    [this.coin, this.dog] = [rolling, dog];
    this.legs = LEGS.map(([x, z]) => {
      const each = leg.clone();
      each.position.set(x, 0.12, z);
      dog.add(each);
      return each;
    });
    dog.scale.setScalar(1.35);
    this.show(plank, rolling, dog);
  }
  protected pose(time: number): void {
    const angle = (time / EVERY) * Math.PI * 2;
    const x = Math.sin(angle) * REACH;
    this.coin.position.set(x, 0.1 + RADIUS, 0);
    this.coin.rotation.z = -x / RADIUS;
    // On top of it one has to walk against it, and faster the faster it goes.
    const speed = Math.cos(angle);
    const walked = -x * 26;
    this.dog.position.set(x + speed * 0.05, 0.1 + RADIUS * 2 + 0.01 + Math.abs(Math.sin(walked)) * 0.02 * Math.abs(speed), 0);
    this.dog.rotation.set(0, 0, -speed * 0.13);
    for (const [i, leg] of this.legs.entries()) leg.rotation.z = Math.sin(walked + LEGS[i]![2] * Math.PI) * 0.6 * Math.min(1, Math.abs(speed) * 2);
  }
  protected override sounds(before: number, time: number): void {
    if (comesRound(before, time, EVERY / 4, EVERY / 2)) this.host.services.audio.tock(1, 0.35);
  }
}

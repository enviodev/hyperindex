import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { CatBox } from "../machines/cat-box.ts";
import { RidingCat } from "../machines/riding-cat.ts";
import { Temptation } from "./temptation.ts";
import { TEMPTING_INTO } from "./where.ts";

const STANDS = { hall: FORKS.cats.hall, into: TEMPTING_INTO.cats, side: 1, x: 1.66 } as const;

/** A box of cats, and a handle that makes it bigger, for everybody. */
class Cats extends Temptation {
  private readonly box: CatBox;
  private readonly rider: RidingCat;
  private readonly hook = new THREE.Vector3();
  constructor(ride: Ride, box: CatBox, rider: RidingCat) {
    super({ ride, machine: box, card: "cats", lines: TEMPTED.cats, stands: STANDS });
    [this.box, this.rider] = [box, rider];
    ride.scene.add(rider.group);
  }
  override update(dt: number): void {
    super.update(dt);
    const { ride, box } = this;
    this.light(box.hasBurst ? 2.4 : 1, dt, box.hasBurst ? new THREE.Vector3(0, 2.2, ride.z - 0.4) : undefined);
  }
  override get torch(): number {
    return 1 - smoothstep(0, 0.8, this.box.since ?? 0);
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, box, at } = this;
    return box.hasBurst ? new THREE.Vector3(0.1, 1.8, ride.z - 5) : new THREE.Vector3(at.x - 0.1, 1.2, at.z);
  }
  protected fall(since: number): void {
    const { ride, box, broughtDown, rider, hook } = this;
    box.standBefore(ride.z);
    if (!broughtDown) return;
    const { object, carries } = broughtDown.partOf("foot");
    object.updateMatrixWorld();
    rider.show(broughtDown.momentAt(since), ride.z, carries.getWorldPosition(hook));
  }
  override dispose(): void {
    super.dispose();
    this.rider.dispose();
  }
}

export async function loadCats(ride: Ride): Promise<Temptation> {
  const [box, rider] = await Promise.all([CatBox.load(ride.services.audio, ride.services.gfx.reducedMotion), RidingCat.load()]);
  return new Cats(ride, box, rider);
}

import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { OneMoreYam } from "../machines/one-more-yam.ts";
import { YamButton } from "../machines/yam-button.ts";
import { Temptation } from "./temptation.ts";

const STANDS = { hall: FORKS.yams.hall, into: 8, side: 1, x: 1.62 } as const;
/** From the middle of the sandwich. */
const BESIDE_LUNCH = new THREE.Vector3(-0.8, 0.06, 0.1);

/** A button with which everybody gets more yams, and nobody gets more lunch. */
class Yams extends Temptation {
  private readonly button: YamButton;
  private readonly oneMore: OneMoreYam;
  constructor(ride: Ride, button: YamButton, oneMore: OneMoreYam) {
    super({ ride, machine: button, card: "yams", lines: TEMPTED.yams, stands: STANDS });
    [this.button, this.oneMore] = [button, oneMore];
    ride.scene.add(oneMore.group);
  }
  override update(dt: number): void {
    super.update(dt);
    const { ride, button } = this;
    this.light(button.isPouring ? 2.3 : 1, dt, button.isPouring ? new THREE.Vector3(-0.1, 2.3, ride.z - 1.6) : undefined);
  }
  override get torch(): number {
    return 1 - smoothstep(0, 0.8, this.button.since ?? 0);
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, button, at } = this;
    return button.isPouring ? new THREE.Vector3(0.5, 2, ride.z - 4.5) : new THREE.Vector3(at.x - 0.1, 1.3, at.z);
  }
  protected fall(since: number): void {
    const { ride, button, broughtDown, oneMore } = this;
    button.standBefore(ride.z);
    if (!broughtDown) return;
    const { object, carries } = broughtDown.partOf("scoop");
    object.updateMatrixWorld();
    oneMore.show(broughtDown.momentAt(since), carries.matrixWorld, button.lunchAt.add(BESIDE_LUNCH));
  }
  override dispose(): void {
    super.dispose();
    this.oneMore.dispose();
  }
}

export async function loadYams(ride: Ride): Promise<Temptation> {
  const [button, oneMore] = await Promise.all([YamButton.load(ride.services.audio, ride.services.gfx.reducedMotion), OneMoreYam.load()]);
  return new Yams(ride, button, oneMore);
}

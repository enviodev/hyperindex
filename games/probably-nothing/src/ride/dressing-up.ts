import type { Holding } from "../toys/before-eyes.ts";
import { MaskStop, STOPS_BEFORE } from "../toys/mask-stop.ts";
import { MASK_STOP } from "../toys/where.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import type { Ride } from "./ride.ts";

/** The hall of a chapter with the mirror in it. */
export const mirrorHall = (look: string): number | null => (look === MASK_STOP.ride ? MASK_STOP.hall : null);
/** How far into its hall: whatever else lies in there is passed before. */
export const MIRROR_INTO = 0.78;
const IN_SIGHT = 45;

/** The board with the masks, across the line. The wagon stands before it until somebody is somebody, and it swings out of the way. */
export class DressingUp {
  private readonly ride: Ride;
  private readonly stop: MaskStop;
  private hasBegun = false;
  private isDisposed = false;

  static async load(look: string, ride: Ride, holding: Holding): Promise<DressingUp | null> {
    const hall = mirrorHall(look);
    if (hall === null) return null;
    return new DressingUp(ride, await MaskStop.load({ holding, worn: ride.services.save.data.worn }), hall);
  }
  private constructor(ride: Ride, stop: MaskStop, hall: number) {
    [this.ride, this.stop] = [ride, stop];
    stop.group.position.z = -(hall + MIRROR_INTO) * HALL_LENGTH;
    ride.scene.add(stop.group);
    stop.onWear = (id) => {
      const { save } = ride.services;
      save.data.worn = id;
      save.write();
      ride.wear(id);
    };
  }
  /** Where the wagon stands for it, as long as it is in the way. */
  get stopAt(): number | null {
    const { ride, stop } = this;
    const at = stop.group.position.z + STOPS_BEFORE - (ride.camera.position.z - ride.z);
    // Behind it already: somebody has skipped ahead.
    return this.isDisposed || stop.isOver || ride.z < at - 0.5 ? null : at;
  }
  /** Somebody stands before it, and has the hands full with it. */
  get isBefore(): boolean {
    return this.hasBegun && !this.isDisposed && !this.stop.isOver;
  }
  /** A card or a photograph is held up, and Escape is for that. */
  get isBusy(): boolean {
    return this.isBefore && this.stop.isBusy;
  }
  /** Without another look at it. */
  goOn(): void {
    if (this.isBefore) this.stop.putAway();
  }
  /** While the settings are open. */
  hide(isHidden: boolean): void {
    if (this.isBefore) this.stop.hide(isHidden);
  }
  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { ride, stop } = this;
    if (this.isDisposed) return;
    const ahead = ride.camera.position.z - stop.group.position.z;
    stop.group.visible = ahead < IN_SIGHT;
    if (!stop.group.visible) return;
    const { stopAt } = this;
    if (!this.hasBegun && stopAt !== null && ride.z - stopAt < 0.05) {
      this.hasBegun = true;
      ride.hands.letGo();
      ride.hands.lookAway();
      stop.begin();
    }
    stop.update(dt);
    if (ahead < -HALL_LENGTH / 2) this.dispose();
  }
  /** Right after each picture. */
  afterPicture(dt: number): void {
    if (!this.isDisposed) this.stop.afterPicture(dt);
  }
  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.stop.dispose();
  }
}

import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import { HALL_LENGTH } from "../../world/hall-light.ts";
import type { Piece } from "../../world/tunnel.ts";
import { DoormanDesk } from "../machines/doorman-desk.ts";
import { Temptation } from "./temptation.ts";

const STANDS = { hall: FORKS.doorman.hall, into: 9, side: 1, x: 1.62 } as const;
/** The floor, and what lies about on it, if it is lower than this. Walls and shelves hold on to each other. */
const FLOOR: ReadonlySet<Piece> = new Set<Piece>(["paperFloor", "track", "sticker", "woolBall", "button", "crayon", "domino", "sock", "lollyStick", "paperBall"]);
const ON_THE_FLOOR = 0.4;
const OPENS_BY = 1.45;
/** The room under a floor made of paper. */
const UNDER_IT = new THREE.Color("#a9694a");

/** A doorman who lets everybody on, and the stamp that he has never used. */
class Doorman extends Temptation {
  private readonly desk: DoormanDesk;
  constructor(ride: Ride, desk: DoormanDesk) {
    super({ ride, machine: desk, card: "doorman", lines: TEMPTED.doorman, stands: STANDS });
    this.desk = desk;
  }
  protected get lookAt(): THREE.Vector3 {
    const { desk, at, ride } = this;
    // First with the sign beside him, and then only the hole.
    if (desk.isOnTrack) return new THREE.Vector3(desk.opened > 0 ? 0.35 : 0.8, 0.75, ride.z - 4);
    return new THREE.Vector3(at.x - (desk.since === null ? 0.12 : 0.4), 1.15, at.z);
  }
  override update(dt: number): void {
    super.update(dt);
    this.light(0.35 + this.desk.lamplight * 0.65, dt);
  }
  /** Or nobody could read what is on his forehead. */
  override get torch(): number {
    return 1 - this.near * 0.65;
  }
  protected fall(): void {
    const { desk, ride } = this;
    const { opened, dropped } = desk;
    if (opened <= 0) return;
    ride.scene.background = UNDER_IT;
    ride.tunnel.falls = openTheFloor(opened);
    desk.group.position.y = -dropped;
    // The wagon was standing on it, too.
    ride.cart.body.position.y = -Math.min(dropped, 1.5);
  }
}
const opened = new THREE.Matrix4();
const [there, back] = [new THREE.Matrix4(), new THREE.Matrix4()];
/** The floor of every hall is one trapdoor, with its hinge at the far end. */
const openTheFloor = (share: number) => {
  const turn = new THREE.Matrix4().makeRotationX(share * OPENS_BY);
  return (matrix: THREE.Matrix4, piece: Piece): THREE.Matrix4 => {
    const { elements } = matrix;
    if (elements[13]! > ON_THE_FLOOR || !FLOOR.has(piece)) return matrix;
    const hinge = -Math.ceil(-elements[14]! / HALL_LENGTH + 1e-3) * HALL_LENGTH;
    there.makeTranslation(0, 0, hinge).multiply(turn);
    return opened.multiplyMatrices(there.multiply(back.makeTranslation(0, 0, -hinge)), matrix);
  };
};

export const loadDoorman = async (ride: Ride): Promise<Temptation> => new Doorman(ride, await DoormanDesk.load(ride.services.audio, ride.services.gfx.reducedMotion));

import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import { smoothstep } from "../../engine/math.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import type { Piece } from "../../world/tunnel.ts";
import { CatBox } from "../machines/cat-box.ts";
import { Temptation } from "./temptation.ts";

const STANDS = { hall: FORKS.cats.hall, into: 8, side: 1, x: 1.66 } as const;
/** The sunny room outside the blanket. */
const OUTSIDE = new THREE.Color("#ffd99a");
/** Walls and roof in one: one blanket. */
const BLANKET: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole"]);
/** Higher than this, it hangs from the blanket, and goes up with it. */
const HANGS_FROM = 2.3;
/** Metres either way in which the cats push. */
const PUSH = 8;

/** A box of cats, and a handle that makes it bigger, for everybody. */
class Cats extends Temptation {
  private readonly box: CatBox;
  constructor(ride: Ride, box: CatBox) {
    super({ ride, machine: box, card: "cats", lines: TEMPTED.cats, stands: STANDS });
    this.box = box;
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
  protected fall(): void {
    const { ride, box, at } = this;
    box.standBefore(ride.z);
    if (box.lifted <= 0) return;
    ride.scene.background = OUTSIDE;
    // The sun comes in under the blanket, over the cats.
    const [, sun] = ride.borrowedLights;
    sun.color.copy(OUTSIDE);
    sun.position.set(-1.6, 3.3, ride.z - 4.4);
    sun.intensity = 5 * box.lifted;
    ride.tunnel.falls = liftTheBlanket(box.lifted, at.z);
  }
}
const lifted = new THREE.Matrix4();
const liftTheBlanket = (metres: number, z: number) => (matrix: THREE.Matrix4, piece: Piece): THREE.Matrix4 => {
  if (matrix.elements[13]! < HANGS_FROM && !BLANKET.has(piece)) return matrix;
  lifted.copy(matrix).elements[13]! += metres * Math.exp(-(((matrix.elements[14]! - z) / PUSH) ** 2));
  return lifted;
};

export const loadCats = async (ride: Ride): Promise<Temptation> => new Cats(ride, await CatBox.load(ride.services.audio, ride.services.gfx.reducedMotion));

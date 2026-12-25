import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import type { Piece } from "../../world/tunnel.ts";
import { SumCheckers } from "../machines/sum-checkers.ts";
import { Temptation } from "./temptation.ts";

const WORD = "FISH";
const STANDS = { hall: FORKS.twins.hall, into: 6.4, side: 1, x: 1.8 } as const;
/** The room that all of this stands in. */
const BEHIND_IT_ALL = new THREE.Color("#8a5f45");

/** Knitted walls are one arch each, a metre and a half deep. Lying down they are as flat as a scarf. */
const KNITTED: ReadonlySet<Piece> = new Set<Piece>(["knitBand", "knitBandWallHole", "knitBandRoofHole", "plushArch"]);
const FLATTEST = 0.08;
/** What runs the whole length of a hall would stand up, and not lie down. It drops where it hangs. */
const DROPS: ReadonlySet<Piece> = new Set<Piece>(["string", "bulb"]);
/** What lies down already, as long as it isn't up on a shelf. */
const STAYS: ReadonlySet<Piece> = new Set<Piece>(["feltFloor", "track", "board", "sticker"]);

/** Six check each other's sums, and two of those are different. A crate has more of the same kind, cheaper. */
class Twins extends Temptation {
  private readonly checkers: SumCheckers;
  private isEverywhere = false;
  private hasShaken = false;
  constructor(ride: Ride, checkers: SumCheckers) {
    super({ ride, machine: checkers, card: "twins", lines: TEMPTED.twins, stands: STANDS });
    this.checkers = checkers;
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, checkers, at } = this;
    // Once the walls go, that is what there is to see.
    return checkers.isEverywhere ? new THREE.Vector3(0.7, 1.5, ride.z - 8) : new THREE.Vector3(at.x - 0.25, 1.05, at.z + 0.1);
  }
  override get everySign(): string | null {
    return this.isEverywhere ? WORD : null;
  }
  override update(dt: number): void {
    super.update(dt);
    this.light(1, dt);
  }
  protected fall(): void {
    const { ride, checkers } = this;
    if (checkers.isEverywhere && !this.isEverywhere) {
      this.isEverywhere = true;
      ride.tunnel.makeEverySignSay(WORD);
    }
    const { lying } = checkers;
    if (lying <= 0) return;
    ride.scene.background = BEHIND_IT_ALL;
    ride.tunnel.falls = lieDown(lying);
    if (lying < 0.99 || this.hasShaken) return;
    this.hasShaken = true;
    ride.services.gfx.addShake(0.7);
  }
}
const fallen = new THREE.Matrix4();
const [there, back] = [new THREE.Matrix4(), new THREE.Matrix4()];
/** Everything comes forward about where it stands, all of it at once. Whoever is on the line is under the middle of an arch. */
const lieDown = (lying: number) => {
  const turn = new THREE.Matrix4().makeRotationX(lying * (Math.PI / 2));
  return (matrix: THREE.Matrix4, piece: Piece): THREE.Matrix4 => {
    if (STAYS.has(piece) && matrix.elements[13]! < 0.3) return matrix;
    if (DROPS.has(piece)) return fallen.multiplyMatrices(back.makeScale(1, 1 - lying * 0.98, 1), matrix);
    const z = matrix.elements[14]!;
    there.makeTranslation(0, 0, z).multiply(turn);
    if (KNITTED.has(piece)) there.multiply(back.makeScale(1, 1, 1 - lying * (1 - FLATTEST)));
    return fallen.multiplyMatrices(there.multiply(back.makeTranslation(0, 0, -z)), matrix);
  };
};

export const loadTwins = async (ride: Ride): Promise<Temptation> => new Twins(ride, await SumCheckers.load(ride.services.audio, ride.services.gfx.reducedMotion));

import * as THREE from "three";
import { FORKS } from "../../collapse/forks.ts";
import type { Ride } from "../../ride/ride.ts";
import { TEMPTED } from "../../story/collapse-lines.ts";
import type { Piece } from "../../world/tunnel.ts";
import { YamButton } from "../machines/yam-button.ts";
import { Temptation } from "./temptation.ts";

const STANDS = { hall: FORKS.yams.hall, into: 8, side: 1, x: 1.62 } as const;
/** The sunny room outside the blanket. */
const OUTSIDE = new THREE.Color("#ffd99a");
/** The blanket, the pencils that it lies on, and all that hangs from those. */
const UP_THERE = 2.75;
/** Metres either way in which the yams push. */
const PUSH = 8;

/** A button with which everybody gets more yams, and nobody gets more lunch. */
class Yams extends Temptation {
  private readonly button: YamButton;
  constructor(ride: Ride, button: YamButton) {
    super({ ride, machine: button, card: "yams", lines: TEMPTED.yams, stands: STANDS });
    this.button = button;
  }
  override update(dt: number): void {
    super.update(dt);
    this.light(1, dt);
  }
  protected get lookAt(): THREE.Vector3 {
    const { ride, button, at } = this;
    return button.isPouring ? new THREE.Vector3(0.5, 2, ride.z - 4.5) : new THREE.Vector3(at.x - 0.1, 1.3, at.z);
  }
  protected fall(): void {
    const { ride, button, at } = this;
    button.standBefore(ride.z);
    if (button.lifted === 0) return;
    ride.scene.background = OUTSIDE;
    ride.tunnel.falls = moveTheBlanket(button.lifted, at.z);
  }
}
const moved = new THREE.Matrix4();
const moveTheBlanket = (metres: number, z: number) => (matrix: THREE.Matrix4, piece: Piece): THREE.Matrix4 => {
  if (matrix.elements[13]! < UP_THERE || piece === "board" || piece === "panel") return matrix;
  moved.copy(matrix).elements[13]! += metres * Math.exp(-(((matrix.elements[14]! - z) / PUSH) ** 2));
  return moved;
};

export const loadYams = async (ride: Ride): Promise<Temptation> => new Yams(ride, await YamButton.load(ride.services.audio, ride.services.gfx.reducedMotion));

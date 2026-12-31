import * as THREE from "three";
import { ChosenByEye } from "../../src/engine/chosen-by-eye.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { Picture } from "../model/eye.ts";
import { isIn } from "./misplaced.ts";

/** Pixels that the picture is high. */
const HEIGHT = 150;

/**
 * How much of the scene of a hall the wagon and GM-9 stand in front of, 0 to 1. Null where there is none. Asked in a browser by ../whole and without
 * one by ../model. It is looked at as it is drawn: along a bent line a straight ray meets something else near the desk than what is seen there.
 */
export function behindWagon(ride: Ride, camera: THREE.PerspectiveCamera, hall: number): number | null {
  const { cart, people, sights } = ride as unknown as { cart: { group: THREE.Group }; people: { group: THREE.Group }; sights: { group: THREE.Group; pointIn(hall: number): THREE.Vector3 | null }[] };
  const scenes = sights.filter((sight) => sight.pointIn(hall)).map(({ group }) => group);
  if (scenes.length === 0) return null;
  // The halls hand out only what was in the last picture that was really drawn.
  ride.scene.traverse((node) => {
    if (node instanceof ChosenByEye) node.showAll();
  });
  const drawn = () => new Picture(ride.scene, camera, { height: HEIGHT });
  const isOf = (picture: Picture, x: number, y: number, roots: readonly THREE.Object3D[]): boolean => {
    const mesh = picture.at(x, y)?.mesh;
    return mesh !== undefined && roots.some((root) => isIn(mesh, root));
  };
  const whole = drawn();
  cart.group.visible = false;
  const without = drawn();
  cart.group.visible = true;
  let [all, behind] = [0, 0];
  for (let x = 0; x < whole.width; x++) for (let y = 0; y < whole.height; y++) {
    if (!isOf(without, x, y, [...scenes, people.group])) continue;
    all++;
    if (isOf(whole, x, y, [cart.group])) behind++;
  }
  return all === 0 ? null : behind / all;
}

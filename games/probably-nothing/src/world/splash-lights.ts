import * as THREE from "three";
import { approach } from "../engine/math.ts";
import type { Daylight } from "./daylight.ts";

/** Lamps to stand in for patches of sun. Each costs something in every pixel. */
const LIGHTS = 3;
/**
 * Share of the sun on a patch that goes on from it. More than would be fair, so a room is lit by its patches.
 * And the most that is, in candela: however big a patch, whoever stands beside it isn't blinded. Where no rays
 * are traced these lamps are all the light that is thrown back.
 */
const PASSED_ON = { traced: { share: 0.32, most: 2.2 }, untraced: { share: 0.8, most: 5 } } as const;
/** Metres above the patch that its light seems to come from. */
const ABOVE = 0.85;
/** Nothing further off than this gets one: rays find what is on the screen. */
const FAR = 16;

/**
 * Where the sun lands, light goes on from there, in the colour of what it landed on. This does that for
 * the few patches that matter most, whether or not they are on the screen.
 */
export class SplashLights {
  readonly group = new THREE.Group();
  private readonly lights = Array.from({ length: LIGHTS }, () => new THREE.PointLight("#fff", 0, 9, 1.6));
  private readonly wanted = new THREE.Vector3();
  private readonly surface: THREE.Color;
  private isFirst = true;
  constructor(surface: THREE.ColorRepresentation) {
    this.surface = new THREE.Color(surface).lerp(new THREE.Color("#fff"), 0.45);
    // The patches are where they are in the world.
    for (const light of this.lights) light.userData["unbent"] = true;
    this.group.add(...this.lights);
  }
  update(dt: number, { splashes, isTraced }: Pick<Daylight, "splashes" | "isTraced">, eye: THREE.Vector3): void {
    const { share, most } = PASSED_ON[isTraced ? "traced" : "untraced"];
    const near = splashes.filter(({ position }) => position.distanceTo(eye) < FAR);
    const taken = new Set<number>();
    for (const light of this.lights) {
      // A light stays with its patch as long as it is there. Otherwise it goes out before it goes elsewhere.
      let match = near.findIndex(({ position, normal }, i) => !taken.has(i) && this.wanted.copy(position).addScaledVector(normal, ABOVE).distanceTo(light.position) < 0.7);
      if (match < 0 && light.intensity < 0.02) {
        match = near.findIndex(({ position }, i) => !taken.has(i) && !this.lights.some((other) => other !== light && other.intensity > 0.02 && other.position.distanceTo(position) < 1.2));
        if (match >= 0) light.position.copy(near[match]!.position).addScaledVector(near[match]!.normal, ABOVE);
      }
      const splash = near[match];
      if (splash) {
        taken.add(match);
        light.position.copy(splash.position).addScaledVector(splash.normal, ABOVE);
        light.color.copy(splash.color).multiply(this.surface);
      }
      const goal = splash ? Math.min(most, (splash.power * share) / Math.PI) : 0;
      light.intensity = this.isFirst ? goal : approach(light.intensity, goal, splash ? 3 : 7, dt);
    }
    this.isFirst = false;
  }
  dispose(): void {
    for (const light of this.lights) light.dispose();
  }
}

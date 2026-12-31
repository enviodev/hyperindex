import * as THREE from "three";
import { approach } from "../engine/math.ts";
import type { Daylight } from "./daylight.ts";

/** Lamps to stand in for patches of sun. Each costs something in every pixel. */
const LIGHTS = 3;
/**
 * Share of the sun on a patch that goes on from it. More than would be fair, so a room is lit by its patches.
 * And the most that is, in candela: however big a patch, whoever stands beside it isn't blinded. No ray finds
 * the patches, so these lamps are all the light that is thrown back.
 */
const PASSED_ON = { share: 0.8, most: 5 } as const;
/** Metres above the patch that its light seems to come from. */
const ABOVE = 0.85;
/** Nothing further off than this gets one. */
const FAR = 16;

/** Seconds from when a lamp began to shine or to go out until it may shine again. A patch behind the wagon is soon gone, and a lamp that went from one to the next would flicker. */
const RESTS = 1.1;

/** Of white, in what comes back. The rest has the colour of what was hit, so that whatever is beside a patch on a red rug is a little red. */
const STAYS_WHITE = 0.2;
const brightness = ({ r, g, b }: THREE.Color): number => r * 0.2126 + g * 0.7152 + b * 0.0722;
/** The colour of a surface as light has it that comes from there. A strong colour gives back as much light as a pale one, or rooms with a dark rug would be cellars. */
function tinted(surface: THREE.ColorRepresentation): THREE.Color {
  const paint = new THREE.Color(surface), white = new THREE.Color("#fff");
  const pale = brightness(paint.clone().lerp(white, 0.45));
  const color = paint.lerp(white, STAYS_WHITE);
  return color.multiplyScalar(pale / brightness(color));
}

/**
 * Where the sun lands, light goes on from there, in the colour of what it landed on. This does that for
 * the few patches that matter most, whether or not they are on the screen.
 */
export class SplashLights {
  readonly group = new THREE.Group();
  private readonly lights = Array.from({ length: LIGHTS }, () => new THREE.PointLight("#fff", 0, 9, 1.6));
  /** For each lamp, whether it shines on a patch, and the seconds until it may again. */
  private readonly rests = this.lights.map(() => ({ isOn: false, seconds: 0 }));
  private readonly wanted = new THREE.Vector3();
  private readonly floor: THREE.Color;
  private readonly wall: THREE.Color;
  private isFirst = true;
  /** The colours that the floor and the walls give back. */
  constructor(floor: THREE.ColorRepresentation, wall = floor) {
    [this.floor, this.wall] = [tinted(floor), tinted(wall)];
    // The patches are where they are in the world.
    for (const light of this.lights) light.userData["unbent"] = true;
    this.group.add(...this.lights);
  }
  update(dt: number, { splashes }: Pick<Daylight, "splashes">, eye: THREE.Vector3): void {
    const { share, most } = PASSED_ON;
    const near = splashes.filter(({ position }) => position.distanceTo(eye) < FAR);
    const taken = new Set<number>();
    for (const [which, light] of this.lights.entries()) {
      const rest = this.rests[which]!;
      rest.seconds -= dt;
      // A light stays with its patch as long as it is there. Otherwise it goes out before it goes elsewhere.
      let match = near.findIndex(({ position, normal }, i) => !taken.has(i) && this.wanted.copy(position).addScaledVector(normal, ABOVE).distanceTo(light.position) < 0.7);
      if (match < 0 && light.intensity < 0.02) {
        match = near.findIndex(({ position }, i) => !taken.has(i) && !this.lights.some((other) => other !== light && other.intensity > 0.02 && other.position.distanceTo(position) < 1.2));
        if (match >= 0) light.position.copy(near[match]!.position).addScaledVector(near[match]!.normal, ABOVE);
      }
      const splash = this.isFirst || rest.isOn || rest.seconds <= 0 ? near[match] : undefined, isOn = splash !== undefined;
      if (isOn !== rest.isOn) Object.assign(rest, { isOn, seconds: RESTS });
      if (splash) {
        taken.add(match);
        light.position.copy(splash.position).addScaledVector(splash.normal, ABOVE);
        light.color.copy(splash.color).multiply(splash.isFloor ? this.floor : this.wall);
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

import * as THREE from "three";
import type { Grip } from "../../src/play/hands.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { RideId } from "../../src/together/rides.ts";
import { line as rail } from "../../src/world/line.ts";
import { Picture } from "./eye.ts";
import { type Moment, type Recorder, recordRide } from "./recording.ts";
import { PICTURE, SCREENS, type World } from "./world.ts";

/** Shares of an upright picture while the wagon rolls: at most the wagon, and at least what is nearer than so many metres. */
export const ROOM = { wagon: 0.27, near: 0.5, metres: 9 };
/** Halves of the picture outside of which something can hardly be reached. Whatever is small there is caught from as far away as a finger is wide: see NEAR_ENOUGH_PIXELS in src/play/hands.ts. */
export const REACHED = 0.95;
/** Degrees a second that the picture may go up or down by itself. */
export const NODS = 5;
const LINES = 120;
/** Seconds after which the eyes have come to the work, wherever they were. */
const SETTLES = 1;
/** The sine of half an angle of three degrees: that far the eyes are still on the way ahead. */
const AHEAD = 0.026;
const FACE = /^gm9 (above|below|pupils)$/;

export interface PhoneRide {
  ride: string;
  /** Means over the ride. */
  wagon: number;
  near: number;
  /** The fastest that the view went up or down by itself, and that it moved under a finger. */
  nods: number;
  nodsUnderFinger: number;
  /** What was to be used and was out of reach, and what of GM-9 wasn't in the picture. */
  cutOff: string[];
}
interface Inside {
  isStanding: boolean;
  view: { look: { pitch: number }; looksDown: number; touch: { does: string }; head: { isDragged: boolean } };
}
const under = (object: THREE.Object3D, root: THREE.Object3D): boolean => object === root || (object.parent !== null && under(object.parent, root));
const corner = new THREE.Vector3();
/** Where the eight corners of a thing are in the picture. */
function* cornersOf(object: THREE.Object3D, camera: THREE.Camera): Generator<THREE.Vector3> {
  const box = new THREE.Box3().setFromObject(object);
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) yield rail.toWorld(corner.set(x, y, z), new THREE.Vector3()).project(camera);
}
function cutOffOf(now: Moment): string[] {
  const { world, ride } = now;
  const { hands, isStanding } = ride as unknown as Inside & Ride;
  const { gm9 } = ride.cart.wagon;
  const { camera } = world.services.gfx;
  const outside = (at: THREE.Vector3) => Math.abs(at.x) > REACHED || Math.abs(at.y) > REACHED;
  const found: string[] = [];
  // Whoever turns to the side doesn't look at him.
  if (Math.abs(rail.at(ride.z).turn.clone().invert().multiply(camera.quaternion).y) < AHEAD && !hands.leaningTo && ride.speed > 0) gm9.group.traverse((part) => {
    if (FACE.test(part.name) && [...cornersOf(part, camera)].some((at) => Math.abs(at.x) > 1 || Math.abs(at.y) > 1)) found.push(`${part.name} is cut off`);
  });
  if (!isStanding || ride.quests.stoodFor < SETTLES) return found;
  for (const grip of hands.breathing as readonly Grip[]) {
    const at = rail.toWorld(hands.pointOf(grip)).project(camera);
    if (outside(at)) found.push(`${grip.id} is at ${at.x.toFixed(2)}, ${at.y.toFixed(2)}`);
  }
  return found;
}

/** Rides along with a phone held upright, and looks once a second. */
export async function byPhone(world: World, recorder: Omit<Recorder, "screen" | "player">): Promise<PhoneRide> {
  const looks: { wagon: number; near: number }[] = [];
  const cutOff = new Set<string>();
  let [nods, nodsUnderFinger, lookedAt] = [0, 0, -Infinity];
  let was: { pitch: number; looksDown: number; isDown: boolean } | null = null;
  await recordRide(world, {
    ...recorder, player: "does it", screen: "phone",
    each: (now) => {
      const { ride, second } = now;
      const { view, isStanding } = ride as unknown as Inside;
      const { input, cueCard, gfx } = world.services;
      const { hands } = ride;
      const isDown = input.held.has("press");
      const isFree = !isDown && !hands.held && !hands.leaningTo && !view.head.isDragged && !isStanding && !ride.arrived;
      if (was && isFree && !was.isDown) nods = Math.max(nods, THREE.MathUtils.radToDeg(Math.abs(view.look.pitch - was.pitch)) / PICTURE);
      if (was && isDown && was.isDown) nodsUnderFinger = Math.max(nodsUnderFinger, THREE.MathUtils.radToDeg(Math.abs(view.looksDown - was.looksDown)) / PICTURE);
      was = { pitch: view.look.pitch, looksDown: view.looksDown, isDown };
      if (second - lookedAt < 1 - 1e-6) return;
      lookedAt = second;
      for (const what of cutOffOf(now)) cutOff.add(what);
      if (ride.speed <= 0) return;
      const picture = new Picture(ride.scene, gfx.camera, { height: LINES });
      let [wagon, near] = [0, 0];
      for (const { seen } of picture.pixels()) {
        if (!seen || under(seen.mesh, cueCard.group)) continue;
        if (under(seen.mesh, ride.cart.group)) wagon++;
        else if (seen.metres < ROOM.metres) near++;
      }
      const all = picture.width * picture.height;
      looks.push({ wagon: wagon / all, near: near / all });
    },
  });
  const mean = (what: "wagon" | "near") => looks.reduce((sum, look) => sum + look[what], 0) / looks.length;
  return { ride: recorder.ride, wagon: mean("wagon"), near: mean("near"), nods, nodsUnderFinger, cutOff: [...cutOff] };
}
export const wrongOnPhone = ({ ride, wagon, near, nods, nodsUnderFinger, cutOff }: PhoneRide): string[] => [
  ...(wagon > ROOM.wagon ? [`${ride}: the wagon takes ${wagon.toFixed(3)} of the picture`] : []),
  ...(near < ROOM.near ? [`${ride}: what is near takes only ${near.toFixed(3)} of the picture`] : []),
  ...(nods > NODS * 1.01 ? [`${ride}: the view goes up or down by ${nods.toFixed(1)} degrees a second`] : []),
  ...(nodsUnderFinger > 0 ? [`${ride}: the view moves under a finger by ${nodsUnderFinger.toFixed(1)} degrees a second`] : []),
  ...cutOff.map((what) => `${ride}: ${what}`),
];

/** Degrees that the view may still go in two seconds after a finger has let go of it, on top of what the head comes back towards the way ahead, and how soon that counts. */
const LEFT_ALONE = { degrees: 2, from: 0.5, until: 2.5 };
/** Radians that the view has been led to what is told of, by which it is. */
const IS_LED = 0.1;
/** On this ride, whether the view stays where a thumb has turned it while something is told of, to either side. */
export async function keepsWhereTurned(world: World, id: RideId): Promise<Record<string, boolean>> {
  const went: Record<string, boolean> = {};
  for (const way of [1, -1]) {
    world.startAgain({ size: SCREENS.phone, seed: 3 });
    const ride = await world.ride(id);
    const { view } = ride as unknown as { view: { look: { yaw: number }; head: { yaw: number }; towardsTold: number } };
    world.point(0, 0.9, "pointerdown");
    await world.step(ride, PICTURE);
    world.point(0, 0.9, "pointerup");
    for (let waited = 0; waited < 60 && (Math.abs(view.towardsTold) < IS_LED || ride.speed < 0.5); waited += PICTURE) await world.step(ride, PICTURE);
    const side = Math.sign(view.towardsTold) * way;
    const isLed = Math.abs(view.towardsTold) >= IS_LED;
    world.point(-0.45 * side, 0.75, "pointerdown");
    await world.step(ride, PICTURE);
    for (let i = 1; i <= 9; i++) {
      world.point(-0.45 * side + 0.1 * i * side, 0.75);
      await world.step(ride, PICTURE);
    }
    world.point(0.45 * side, 0.75, "pointerup");
    await world.step(ride, LEFT_ALONE.from);
    const { look: { yaw }, head: { yaw: turned } } = view;
    let most = 0;
    await world.step(ride, LEFT_ALONE.until - LEFT_ALONE.from, () => (most = Math.max(most, Math.abs(view.look.yaw - yaw - (view.head.yaw - turned)))));
    ride.dispose();
    went[way === 1 ? "towards it" : "away from it"] = isLed && THREE.MathUtils.radToDeg(most) <= LEFT_ALONE.degrees;
  }
  return went;
}

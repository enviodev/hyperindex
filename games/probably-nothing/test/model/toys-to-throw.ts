import * as THREE from "three";
import type { Grip } from "../../src/play/hands.ts";
import type { LooseToy } from "../../src/play/loose.ts";
import type { Ride } from "../../src/ride/ride.ts";
import type { Caught } from "../../src/save.ts";
import { STORY, MORNING } from "../../src/story/script.ts";
import { line as rail } from "../../src/world/line.ts";
import { play, tap } from "./play.ts";
import { PICTURE, type World } from "./world.ts";

/** What the checks have to get at, and the game keeps to itself. */
interface Inside {
  toss(toy: LooseToy): void;
}
/** Throws a toy at GM-9 as a second tap does, from somewhere before the wagon. */
export function throwAtHim(ride: Ride, toy: LooseToy, from = new THREE.Vector3(-1.1, 0.4, -3)): void {
  const { looseToys } = ride;
  if (toy.keeper) return;
  if (toy.loose) ride.physics.remove(toy.loose);
  toy.loose = null;
  toy.object.position.copy(from).setZ(from.z + ride.z);
  toy.object.visible = true;
  (looseToys as unknown as Inside).toss(toy);
}

export interface Told {
  seconds: number | null;
  /** Who says what, and the picture in which it begins. */
  lines: string[];
  hits: number;
  answers: number;
  /** Nobody can see or reach them any more, though the ride is still where they are. */
  lost: string[];
}
/** The whole of a ride, for somebody who does what is asked, with a toy thrown at GM-9 every so many seconds or with none. */
export async function rideOf(world: World, id: string, every: number | null): Promise<Told> {
  world.startAgain({ seed: 5 });
  const ride = await world.ride(id);
  const { gm9 } = ride.cart.wagon;
  const { knock } = gm9;
  // A duck that is hit has a word of its own to say, and always had.
  ride.ducks.touch = () => {};
  let hits = 0;
  gm9.knock = (from) => (hits++, knock.call(gm9, from));
  const lost: string[] = [];
  let picture = 0;
  const { seconds } = await play(world, ride, "does it", {
    each: () => {
      picture++;
      const { toys } = ride.looseToys;
      if (every && picture % Math.round(every / PICTURE) === 0) throwAtHim(ride, toys[Math.round(picture / Math.round(every / PICTURE)) % toys.length]!);
      for (const { object, loose, keeper, leftAt, grip } of toys) {
        const { x, y } = object.getWorldPosition(new THREE.Vector3());
        if (![x, y, object.position.z].every(Number.isFinite) || (loose && Math.abs(object.position.x) > 3.2) || (leftAt === null && !keeper && object.position.y < -0.1)) lost.push(`${grip.id} at ${object.position.toArray()}`);
      }
    },
  });
  const answers = Object.keys(world.services.save.data.caught).length;
  ride.dispose();
  return { seconds, lines: world.spoken.map(({ line, second }) => `${Math.round(second / PICTURE)} ${line.slice(0, 2).join(": ")}`), hits, answers, lost: lost.slice(0, 5) };
}

/** Metres a second at which the wagon is on its way, and a press on is a second one. */
const PRESSES_AT = 1;
/** Seconds from one tap to the next, for somebody who has just seen what the last one did. */
const LOOKS_AFTER_IT = 1.6;
/** The toys that a finger or a mouse gets to where they are now. */
function toysInReach({ hands, looseToys }: Ride): LooseToy[] {
  const { reachOf } = hands as unknown as { reachOf(grip: Grip): number };
  return looseToys.toys.filter(({ grip, keeper }) => {
    const at = rail.toWorld(hands.pointOf(grip));
    const isNear = at.distanceTo(hands.camera.position) < reachOf.call(hands, grip);
    const { x, y, z } = at.project(hands.camera);
    return grip.enabled && !keeper && isNear && Math.abs(x) < 0.95 && Math.abs(y) < 0.95 && z < 1;
  });
}
export interface Tapped {
  /** What is told by itself, in this order. */
  story: string[];
  squeaks: number;
  hits: number;
  /** What GM-9 has done about it by the end, on this ride and before it. */
  answers: Caught[];
}
export interface Playful {
  /** The loose toys that come into reach, all the time, each only once, or none. */
  taps: "always" | "once" | "never";
  /** Presses on again while the wagon is on its way. */
  isInAHurry?: boolean;
}
/** The whole of a ride, for somebody who does what is asked, and more. Nothing of the game is left out. */
export async function tapsThrough(world: World, id: string, { taps, isInAHurry = false }: Playful): Promise<Tapped> {
  const ride = await world.ride(id);
  const { gm9 } = ride.cart.wagon;
  const { knock } = gm9;
  const { touch } = ride.ducks;
  let [hits, squeaks, sinceTap] = [0, 0, 0];
  gm9.knock = (from) => (hits++, knock.call(gm9, from));
  ride.ducks.touch = (i) => (squeaks++, touch.call(ride.ducks, i));
  const before = world.spoken.length;
  const tapped = new Set<LooseToy>();
  await play(world, ride, "does it", {
    each: () => {
      if (isInAHurry && !ride.fast && ride.speed > PRESSES_AT && ride.quests.current === null) tap(world, "go");
      sinceTap += PICTURE;
      if (taps === "never" || sinceTap < LOOKS_AFTER_IT || ride.hands.isWorking) return;
      const toy = toysInReach(ride).find((one) => taps === "always" || !tapped.has(one));
      if (toy?.grip.verb !== "carry") return;
      tapped.add(toy);
      toy.grip.onDrop(null, new THREE.Vector3());
      sinceTap = 0;
    },
  });
  ride.dispose();
  const told = (id === "morning" ? MORNING.ride : STORY[id as keyof typeof STORY].ride).filter(({ about }) => about === undefined || about === "scene" || Array.isArray(about)).flatMap(({ lines }) => lines.map(([, text]) => text));
  return { story: world.spoken.slice(before).map(({ line }) => line[1]).filter((text) => told.includes(text)), squeaks, hits, answers: Object.keys(world.services.save.data.caught) as Caught[] };
}

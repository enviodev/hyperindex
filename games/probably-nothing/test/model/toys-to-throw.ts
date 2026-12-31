import * as THREE from "three";
import type { LooseToy } from "../../src/play/loose.ts";
import type { Ride } from "../../src/ride/ride.ts";
import { play } from "./play.ts";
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
  const answers = ride.caught?.times ?? 0;
  ride.dispose();
  return { seconds, lines: world.spoken.map(({ line, second }) => `${Math.round(second / PICTURE)} ${line.slice(0, 2).join(": ")}`), hits, answers, lost: lost.slice(0, 5) };
}

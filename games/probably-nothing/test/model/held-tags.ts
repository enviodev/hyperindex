import * as THREE from "three";
import type { Ride } from "../../src/ride/ride.ts";
import type { ThingRecord } from "../../src/world/tunnel.ts";
import { line } from "../../src/world/line.ts";
import { hasTwoFaces, tagOf } from "../../src/world/tag-label.ts";
import { isInPicture, readsFor } from "../../src/world/tag-swing.ts";
import { passengerOf, plateAtTheEnd } from "./play.ts";
import { PICTURE, SCREENS, type World } from "./world.ts";

/** Metres from which a finger goes to a tag, halves of the picture that a thumb gets to, and seconds that it stays. */
const WITHIN = 6.5;
const REACHED = 0.85;
const HOLDS = 8;
/** Pixels of a page that letters are high at least that anybody can read. */
const READ_FROM = 9;

/** Whether the punchline of a tag is up, with all of it in the picture, and large enough for anybody. */
export function isPunchlineRead({ services: { gfx, input } }: World, { tunnel }: Ride, record: ThingRecord): boolean {
  if (record.face === 0 || !isInPicture(record.tag, gfx.camera)) return false;
  const letters = tunnel.lettersOf(record, 1) * record.tag.getMaxScaleOnAxis(), away = -line.toWorld(new THREE.Vector3().setFromMatrixPosition(record.tag)).applyMatrix4(gfx.camera.matrixWorldInverse).z;
  return (letters * gfx.camera.projectionMatrix.elements[5]! * input.size.height) / 2 / away >= READ_FROM;
}
/** Holds a finger on every tag that comes near and still shows its title, on a phone, and tells which of them it never could read to the end: the punchline, all in the picture and large enough, for as long as it takes. */
export async function holdEveryTag(world: World, id: string, most = Infinity): Promise<{ held: number; wrong: string[] }> {
  world.startAgain({ size: SCREENS.phone, seed: 2 });
  const ride = await world.ride(id), { gfx, input } = world.services;
  const passenger = passengerOf(world), known = new Set<ThingRecord>(), wrong: string[] = [];
  let isOver = false;
  ride.onDone = () => (isOver = true);
  const at = (record: ThingRecord) => line.toWorld(new THREE.Vector3().setFromMatrixPosition(record.tag));
  for (let s = 0; !isOver && s < 400 && known.size < most; s += PICTURE) {
    const isFree = !ride.quests.current && !ride.isPaused && ride.remaining > WITHIN && !plateAtTheEnd(ride) && !world.services.input.held.has("press") && !ride.hands.held;
    const record = isFree ? [...ride.byLamp.targets()].find((one) => {
      const ahead = ride.z - one.position.z;
      if (known.has(one) || !hasTwoFaces(one.data) || one.face === 1 || ride.tagSwings.out === one || ahead < 1.5 || ahead > WITHIN) return false;
      const { x, y } = at(one).project(gfx.camera);
      return Math.abs(x) < REACHED && Math.abs(y) < REACHED && isInPicture(one.tag, gfx.camera) && ride.byLamp.seesTag(one.tag);
    }) : undefined;
    if (!record) {
      passenger(ride, PICTURE);
      await world.step(ride, PICTURE);
      continue;
    }
    known.add(record);
    const { x, y } = at(record).project(gfx.camera);
    world.point(x, y);
    input.press("press");
    let read = 0;
    for (let held = 0; held < HOLDS; held += PICTURE) {
      await world.step(ride, PICTURE);
      if (isPunchlineRead(world, ride, record)) read += PICTURE;
    }
    input.release("press");
    const { title, under } = tagOf(record.data)!;
    if (read < readsFor(under)) wrong.push(`${id}, hall ${record.hall}, "${title}": "${under}" is there for ${read.toFixed(1)} s of ${readsFor(under).toFixed(1)}`);
    await world.step(ride, 0.5);
  }
  ride.dispose();
  return { held: known.size, wrong };
}

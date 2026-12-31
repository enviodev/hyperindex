// Whether the shade that passes the sun can be seen where src/ride/hall-book.ts has planned it. It takes a minute, and nothing on a ride waits for it yet.
import * as THREE from "three";
import { expect, test } from "vitest";
import { NEW_THINGS, type NewThing } from "../../src/ride/hall-book.ts";
import type { RideId } from "../../src/together/rides.ts";
import { HALL_LENGTH } from "../../src/world/hall-light.ts";
import { Picture } from "./eye.ts";
import { play } from "./play.ts";
import { openWorld, SCREENS } from "./world.ts";

const THIRD_SCREEN = { width: 844, height: 390, isTouched: true };
/** How long the shade takes, how long it has been quiet by then, and what of its opening is in the picture at least. */
const SHADE = { seconds: 4, quiet: 0.5, share: 0.2 };
/** Beside whichever hole of its hall is seen best. A hole that is further off than this is a dot. */
const SEEN_WITHIN = 26;
const EVERY = 4;
/** One look at a hole on the way. */
interface Look {
  second: number;
  /** In halls from the start. */
  wagon: number;
  isSeen: boolean;
  isQuiet: boolean;
  hasJob: boolean;
}
/** Where the wagon is when the shade can begin: from there on the hole is in the picture until it is over, nobody has just spoken, and there is nothing to do. */
function canBegin(looks: readonly Look[]): number[] {
  return looks.flatMap(({ second, wagon }, i) => {
    const before = looks.slice(0, i + 1).filter((look) => look.second > second - SHADE.quiet);
    const during = looks.slice(i).filter((look) => look.second <= second + SHADE.seconds);
    const isWhole = looks.at(-1)!.second >= second + SHADE.seconds && looks[0]!.second <= second - SHADE.quiet;
    return isWhole && before.every(({ isQuiet }) => isQuiet) && during.every(({ isSeen, hasJob }) => isSeen && !hasJob) ? [wagon] : [];
  });
}
/** Plays as far as the hall and looks at each of its holes on the way. */
async function looksAt(id: RideId, hall: number, size: (typeof SCREENS)["phone"] | typeof THIRD_SCREEN | (typeof SCREENS)["computer"]): Promise<Look[][]> {
  const here = await openWorld({ size });
  const ride = await here.ride(id);
  const holes = ride.tunnel.openings.filter((hole) => hole.hall === hall && hole.side !== 0);
  const looks: Look[][] = holes.map(() => []);
  let pictures = 0;
  let isOver = false;
  await play(here, ride, "does it", { seconds: 60, each: () => {
    if (isOver || pictures++ % EVERY || -ride.z < (hall - 2) * HALL_LENGTH) return;
    if (-ride.z > (hall + 1) * HALL_LENGTH) return void ((isOver = true), ride.onDone?.({} as never));
    const picture = new Picture(ride.scene, here.services.gfx.camera, { height: 108 });
    for (const [i, { x, y, z, width, height }] of holes.entries()) {
      let seen = 0;
      for (const up of [-0.44, -0.22, 0, 0.22, 0.44]) for (const along of [-0.44, -0.22, 0, 0.22, 0.44]) if (picture.sees(new THREE.Vector3(x, y + up * height, z + along * width), 0.5)) seen++;
      looks[i]!.push({ second: here.second, wagon: -ride.z / HALL_LENGTH, isSeen: seen / 25 >= SHADE.share && ride.z - z < SEEN_WITHIN, isQuiet: !here.services.talk.busy, hasJob: Boolean(ride.quests.current) });
    }
  } });
  ride.dispose();
  return looks;
}
const SHADE_SCREENS = { ...SCREENS, "on its side": THIRD_SCREEN };
const shade = NEW_THINGS.merge.find(({ begins }) => begins) as NewThing & { begins: readonly [number, number] };

test("the shade that passes the sun can be seen whole on every screen from where the book says, and not on jpegs", async () => {
  const isWhole: Record<string, boolean> = {};
  for (const [name, size] of Object.entries(SHADE_SCREENS)) isWhole[name] = (await looksAt("merge", shade.hall, size)).some((looks) => canBegin(looks).some((at) => at >= shade.begins[0] && at <= shade.begins[1]));
  expect({ jpegs: (await looksAt("jpegs", 4, SCREENS.computer)).flatMap(canBegin), isWhole }).toEqual({ jpegs: [], isWhole: { computer: true, phone: true, "on its side": true } });
}, 600_000);
test("a hole that is seen for too short a time is noticed, and one that is seen for long enough is let through", () => {
  /** A hole that is seen for so long in a quiet hall. */
  const seenFor = (seconds: number): number => canBegin(Array.from({ length: 80 }, (_, i): Look => ({ second: i / 4, wagon: i / 40, isSeen: i / 4 >= 5 && i / 4 <= 5 + seconds, isQuiet: true, hasJob: false }))).length;
  expect({ hardlySeen: seenFor(1), justTooShort: seenFor(SHADE.seconds / 1.2), longEnough: seenFor(SHADE.seconds * 1.25) > 0 }).toEqual({ hardlySeen: 0, justTooShort: 0, longEnough: true });
});

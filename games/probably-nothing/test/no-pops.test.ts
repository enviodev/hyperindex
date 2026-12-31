// Nothing in a scene beside the line jumps, not even where it begins again, and whatever comes comes from somewhere. Rain and snow, which are many pieces in one, are left out.
import { expect, test, vi } from "vitest";
import type { Laps } from "../src/ride/sights/laps.ts";
import type { RideId } from "../src/together/rides.ts";
import { eachScene } from "./every-scene.ts";
import { fromNowhere, isCovered, jumpsOf, momentOf, movedBetween, poseAt } from "./scene-motion.ts";
import { nameOf, type Shown } from "./scenes-at-moments.ts";

/** Every table of laps that a scene has asked for. */
const asked = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../src/ride/sights/laps.ts", async (original) => {
  const laps = await original<typeof import("../src/ride/sights/laps.ts")>();
  return { ...laps, lapAt: (time: number, which: Laps) => (asked.set(`${which.seed} ${which.every}`, which), laps.lapAt(time, which)) };
});

/** Seconds that somebody may stand before one: longer than any of them takes to come round twice. */
const WATCHED = 24;
/** Metres that anything may be apart just before a lap ends and just after. */
const APART = 0.01;
/** What is still to be repaired, in files that others own. Whatever is repaired has to go from here: a test says so. */
const OWED: Record<"jumps" | "comes from nowhere", readonly string[]> = {
  jumps: ["head 10 left", "locks 2 left", "morning 1 right", "envelope halt 7 left"],
  "comes from nowhere": ["jpegs 7 left", "letters 6 right", "locks 2 left", "morning 1 right"],
};
/** What is there and then isn't, on purpose, by scene and thing. */
const ON_PURPOSE: Readonly<Record<string, string>> = {
  "dao 6 left: drawing": "it is rubbed out",
  "dao 6 left: line": "it is written", "dao 6 left: end": "it is written", "dao 6 right: line": "it is written", "genesis 3 right: line": "it is written",
};

function withoutOwed(what: keyof typeof OWED, found: ReadonlyMap<string, readonly string[]>): string[] {
  const wrong = [...found].flatMap(([scene, says]) => (OWED[what].includes(scene) ? [] : says.map((one) => `${scene}: ${one}`)));
  return [...wrong, ...OWED[what].filter((scene) => !found.get(scene)?.length).map((scene) => `${scene} is repaired: take it out of \`OWED\``)];
}
async function inEach(tell: (scene: Shown, ride: RideId) => readonly string[]): Promise<Map<string, readonly string[]>> {
  const found = new Map<string, readonly string[]>();
  await eachScene((scene, ride) => {
    // Until it has come into sight there is nothing of it.
    scene.goTo(0);
    found.set(nameOf(scene), tell(scene, ride));
  });
  return found;
}

test("nothing goes further than 10 cm in 1/240 of a second, unless something is before it", { timeout: 100_000 }, async () => {
  const jumps = await inEach((scene) => jumpsOf(scene, WATCHED).map(({ of, at, metres }) => `${of} jumps ${metres.toFixed(2)} m at ${at.toFixed(2)} s`));
  expect(withoutOwed("jumps", jumps)).toEqual([]);
});

test("everything comes from somewhere, and goes somewhere", { timeout: 100_000 }, async () => {
  const found = await inEach((scene) => fromNowhere(scene, WATCHED).filter(({ of }) => !(`${nameOf(scene)}: ${of}` in ON_PURPOSE)).map(({ of, at }) => `${of} at ${at.toFixed(2)} s`));
  expect(withoutOwed("comes from nowhere", found)).toEqual([]);
});

test("one round ends where the next begins, to a centimetre, whatever has nearly gone wrong in it", { timeout: 60_000 }, async () => {
  const { lapNumber } = await vi.importActual<typeof import("../src/ride/sights/laps.ts")>("../src/ride/sights/laps.ts");
  let many = 0;
  const wrong = await inEach((scene) => {
    momentOf(scene, 0);
    asked.clear();
    for (let time = 0; time < 1; time += 0.1) poseAt(scene, time);
    const says: string[] = [];
    for (const laps of asked.values() as Iterable<Laps>)
      for (let nth = 1; nth <= 8; nth++) {
        const { begins } = lapNumber(nth, laps);
        const [before, after] = [momentOf(scene, begins - 1e-3), momentOf(scene, begins + 1e-3)];
        const apart = [...movedBetween(before, after)].filter(([of, metres]) => metres > APART && !isCovered(scene, of, begins - 1e-3, begins + 1e-3));
        many++;
        says.push(...apart.map(([of, metres]) => `${of} is ${(metres * 100).toFixed(1)} cm apart after round ${nth}`));
      }
    return says;
  });
  expect({ wrong: [...wrong].flatMap(([scene, says]) => says.map((one) => `${scene}: ${one}`)), many: many > 200 }).toEqual({ wrong: [], many: true });
});

test("a moment is always the same picture, whichever one was looked at before", { timeout: 60_000 }, async () => {
  const moments = Array.from({ length: 24 }, (_, i) => i * 0.618);
  const wrong = await inEach((scene) => {
    const forwards = moments.map((time) => momentOf(scene, time));
    const says = new Set<string>();
    for (const [i, time] of [...moments.entries()].toSorted(([one], [other]) => ((one * 7) % 24) - ((other * 7) % 24))) {
      const again = momentOf(scene, time);
      if (again.size !== forwards[i]!.size) says.add(`something is there or gone at ${time.toFixed(1)} s`);
      for (const [of, metres] of movedBetween(forwards[i]!, again)) if (metres > 1e-6) says.add(`${of} is somewhere else at ${time.toFixed(1)} s`);
    }
    return [...says];
  });
  expect([...wrong].flatMap(([scene, says]) => says.map((one) => `${scene}: ${one}`))).toEqual([]);
});

import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import { LOUDNESS } from "../src/life/chains.ts";
import { KINDS, type Beat, type Kind } from "../src/life/kinds.ts";
import { decide, mayCross, Toy, type Doing, type Seen } from "../src/life/moves.ts";
import { chainIn, crew, LIFE } from "../src/life/postings.ts";
import type { StyleId } from "../src/world/looks.ts";
import { STORY } from "../src/story/script.ts";

const DT = 1 / 30;
const HALLS = 44;
const LOOK_OF = { genesis: "nursery", dao: "courthouse", kitties: "wool", defi: "market", jpegs: "theatre", peg: "towers", merge: "winter", halt: "makeBelieve", weekend: "bank", letters: "cutouts", head: "unfinished", locks: "lightsOn" } as const satisfies Record<string, StyleId>;
const looks = Object.keys(LIFE) as StyleId[];
const halls = Array.from({ length: HALLS }, (_, hall) => hall);
const nowhere = () => false;
const EYES = { x: 0, y: 1.7, z: 0 };

const crewOf = (look: StyleId, hall: number, { fullness = 1, isClaimed = nowhere }: { fullness?: number; isClaimed?: (hall: number) => boolean } = {}) => crew({ look, hall, hash: `0x${hall}${look}`, fullness, isClaimed, doors: [{ side: 1, into: 6 }] });

/** How near the middle of the line a toy gets while the wagon is within four metres of it, whenever the wagon comes. */
function nearest(kind: Kind, loop: readonly Beat[], speed: number): number {
  let out = Infinity;
  for (let late = 0; late < 12; late += 0.7) {
    const toy = new Toy({ data: KINDS[kind], loop, side: 1, z: -40, behindDoor: 3.6 });
    let wagonZ = speed * late;
    while (wagonZ > -60) {
      wagonZ -= speed * DT;
      toy.step(DT, { wagonZ, speed, light: 0, whistled: false, hit: false, calm: 0 }, EYES);
      if (Math.abs(wagonZ - toy.z) < 4 && !toy.isGone) out = Math.min(out, Math.abs(toy.x));
    }
  }
  return out;
}

test("nobody is in the way of the wagon, whatever they are doing and however fast it comes", () => {
  const toAndFro: readonly Beat[] = [{ do: "cross" }, { do: "work", as: "stand", seconds: 0.4 }];
  const tooNear = (Object.keys(KINDS) as Kind[]).flatMap((kind) => {
    const loops = [KINDS[kind].loop, toAndFro, ...looks.flatMap((look) => LIFE[look].postings.filter((posting) => posting.kind === kind).flatMap(({ loop }) => (loop ? [loop] : [])))];
    return loops.flatMap((loop) => [1.5, 6.4, 13].map((speed) => ({ kind, loop, speed, out: nearest(kind, loop, speed) })).filter(({ out }) => out < 1.2));
  });
  expect(tooNear).toEqual([]);
});

test("the line is crossed only with time to spare", () => {
  expect([[40, 6.4], [15, 6.4], [13, 6.4], [30, 13], [27, 13], [9, 0], [8, 0], [2, 0], [-3, 6.4], [-5, 6.4]].map(([ahead, speed]) => mayCross(ahead!, speed!))).toEqual([true, true, false, true, false, true, false, false, false, true]);
});

const quiet: Seen = { ahead: 30, speed: 6.4, out: 2, lit: 0, whistled: false, hit: false, calm: 0 };
test("whatever happens to somebody, they are back at work in four seconds", () => {
  const secondsUntilDuty = (what: Partial<Seen>, fearsLamp?: true) => {
    let doing = decide("duty", 0, { ...quiet, ...what }, { fearsLamp });
    const first = doing;
    let [since, seconds] = [0, 0];
    while (doing !== "duty" && seconds < 10) {
      const next = decide(doing, since, quiet, { fearsLamp });
      since = next === doing ? since + DT : 0;
      doing = next;
      seconds += DT;
    }
    return { first, isSoon: seconds <= 4 };
  };
  expect({ hit: secondsUntilDuty({ hit: true }), lit: secondsUntilDuty({ lit: 1 }), whistled: secondsUntilDuty({ whistled: true }), passed: secondsUntilDuty({ ahead: 5, out: 1.4 }), watched: secondsUntilDuty({ calm: 1 }), caught: secondsUntilDuty({ lit: 1 }, true) }).toEqual({
    hit: { first: "fall", isSoon: true },
    lit: { first: "look", isSoon: true },
    whistled: { first: "look", isSoon: true },
    passed: { first: "aside", isSoon: true },
    watched: { first: "watch", isSoon: true },
    caught: { first: "aside", isSoon: true },
  });
});

test("while there is a job everybody watches it, and only a knock interrupts that", () => {
  const random = new Random("watching");
  const seen = Array.from({ length: 400 }, (): Doing => decide(random.pick(["duty", "watch", "look", "aside"] as const), random.range(0, 5), { ahead: random.range(-10, 40), speed: random.range(0, 13), out: random.range(0, 3), lit: random.range(0, 2), whistled: random.chance(0.5), hit: false, calm: random.range(0.51, 1) }, random.chance(0.5) ? { fearsLamp: true } : {}));
  expect([[...new Set(seen)], decide("watch", 1, { ...quiet, calm: 1, hit: true }, {})]).toEqual([["watch"], "fall"]);
});

test("the halls of a job are left alone, and nothing falls over beside them", () => {
  const trespassing = looks.flatMap((look) => halls.filter((claimed) => crewOf(look, claimed, { isClaimed: (hall) => hall === claimed }).length > 0 || [claimed - 1, claimed, claimed + 1].some((hall) => chainIn(look, hall, (other) => other === claimed) !== null)));
  expect(trespassing).toEqual([]);
});

test("nothing loud happens while a story is told, and nothing at all once it is sad", () => {
  const talkedOver = Object.entries(LOOK_OF).flatMap(([chapter, look]) => {
    const told = new Set(STORY[chapter as keyof typeof LOOK_OF].ride.flatMap(({ hall }) => [hall, hall + 1]));
    return halls.filter((hall) => LOUDNESS[chainIn(look, hall, nowhere) ?? "ladder"] === 3 && told.has(hall)).map((hall) => `${chapter} ${hall}`);
  });
  const chainsFrom = (look: StyleId, from: number) => halls.filter((hall) => hall >= from && chainIn(look, hall, nowhere) !== null);
  expect({ talkedOver, letters: chainsFrom("cutouts", 0), peg: chainsFrom("towers", 0), halt: chainsFrom("makeBelieve", 25), weekend: chainsFrom("bank", 25), leftInLetters: halls.filter((hall) => hall >= 20 && crewOf("cutouts", hall).length > 0) }).toEqual({ talkedOver: [], letters: [], peg: [], halt: [], weekend: [], leftInLetters: [] });
});

test("there is always room to see everybody", () => {
  const crowded = looks.flatMap((look) => {
    const here = halls.map((hall) => crewOf(look, hall).length + (chainIn(look, hall, nowhere) ? 1 : 0));
    return halls.filter((hall) => here[hall]! > 8 || here[hall]! + (here[hall + 1] ?? 0) > 14).map((hall) => `${look} ${hall}: ${here[hall]} and ${here[hall + 1]}`);
  });
  expect(crowded).toEqual([]);
});

test("the same block is always the same crowd", () => {
  const everybody = () => looks.flatMap((look) => halls.map((hall) => crewOf(look, hall, { fullness: 0.7 })));
  expect(everybody()).toEqual(everybody());
});

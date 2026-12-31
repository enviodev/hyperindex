import { expect, test } from "vitest";
import { Random } from "../src/engine/math.ts";
import { KINDS, type Beat, type Kind } from "../src/life/kinds.ts";
import { decide, Toy, type Doing, type Seen } from "../src/life/moves.ts";
import { crew, POSTINGS } from "../src/life/postings.ts";
import type { StyleId } from "../src/world/looks.ts";
import { CRUISE } from "../src/world/pace.ts";

const DT = 1 / 30;
const HALLS = 11;
const looks = Object.keys(POSTINGS) as StyleId[];
const halls = Array.from({ length: HALLS }, (_, hall) => hall);
const nowhere = () => false;
const EYES = { x: 0, y: 1.7, z: 0 };

const crewOf = (look: StyleId, hall: number, { fullness = 1, isClaimed = nowhere }: { fullness?: number; isClaimed?: (hall: number) => boolean } = {}) => crew({ look, hall, hash: `0x${hall}${look}`, fullness, isClaimed });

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
  const tooNear = (Object.keys(KINDS) as Kind[]).flatMap((kind) => {
    const loops = [KINDS[kind].loop, ...looks.flatMap((look) => POSTINGS[look]!.filter((posting) => posting.kind === kind).flatMap(({ loop }) => (loop ? [loop] : [])))];
    return loops.flatMap((loop) => [1.5, CRUISE, 13].map((speed) => ({ kind, loop, speed, out: nearest(kind, loop, speed) })).filter(({ out }) => out < 1.2));
  });
  expect(tooNear).toEqual([]);
});

const quiet: Seen = { ahead: 30, speed: CRUISE, out: 2, lit: 0, whistled: false, hit: false, calm: 0 };
test("whatever happens to somebody, they are back at work in four seconds", () => {
  const secondsUntilDuty = (what: Partial<Seen>) => {
    let doing = decide("duty", 0, { ...quiet, ...what });
    const first = doing;
    let [since, seconds] = [0, 0];
    while (doing !== "duty" && seconds < 10) {
      const next = decide(doing, since, quiet);
      since = next === doing ? since + DT : 0;
      doing = next;
      seconds += DT;
    }
    return { first, isSoon: seconds <= 4 };
  };
  expect({ hit: secondsUntilDuty({ hit: true }), lit: secondsUntilDuty({ lit: 1 }), whistled: secondsUntilDuty({ whistled: true }), passed: secondsUntilDuty({ ahead: 5, out: 1.4 }), watched: secondsUntilDuty({ calm: 1 }) }).toEqual({
    hit: { first: "fall", isSoon: true },
    lit: { first: "look", isSoon: true },
    whistled: { first: "look", isSoon: true },
    passed: { first: "aside", isSoon: true },
    watched: { first: "watch", isSoon: true },
  });
});

test("while there is a job everybody watches it, and only a knock interrupts that", () => {
  const random = new Random("watching");
  const seen = Array.from({ length: 400 }, (): Doing => decide(random.pick(["duty", "watch", "look", "aside"] as const), random.range(0, 5), { ahead: random.range(-10, 40), speed: random.range(0, 13), out: random.range(0, 3), lit: random.range(0, 2), whistled: random.chance(0.5), hit: false, calm: random.range(0.51, 1) }));
  expect([[...new Set(seen)], decide("watch", 1, { ...quiet, calm: 1, hit: true })]).toEqual([["watch"], "fall"]);
});

test("the halls of a job are left alone", () => {
  const trespassing = looks.flatMap((look) => halls.filter((claimed) => crewOf(look, claimed, { isClaimed: (hall) => hall === claimed }).length > 0));
  expect(trespassing).toEqual([]);
});

test("nobody stands in a hall without a reason", () => {
  const most = Object.fromEntries(looks.map((look) => [look, [Math.max(...halls.map((hall) => crewOf(look, hall).length)), halls.filter((hall) => crewOf(look, hall).length > 0).length]]));
  expect(most).toEqual({ market: [2, 2], makeBelieve: [7, 8], cutouts: [1, 6], lightsOn: [4, 3] });
});

test("the same block is always the same crowd", () => {
  const everybody = () => looks.flatMap((look) => halls.map((hall) => crewOf(look, hall, { fullness: 0.7 })));
  expect(everybody()).toEqual(everybody());
});

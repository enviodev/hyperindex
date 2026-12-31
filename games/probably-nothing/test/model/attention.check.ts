import { expect, test } from "vitest";
import { type Attended, type AttentionJudgeId, couldStandIn, LIMITS, type Look, missedBy, QUIET_ON_PURPOSE, type Run, type Surprise, wrongWith } from "./attention.ts";

// On rides they are tried in judges-on-a-ride.late.ts, and whole rides are judged in attention.late.ts.
const surprise = (second: number, more: Partial<Surprise> = {}): Surprise => ({ id: `thing ${second}`, kind: `kind ${second}` as Surprise["kind"], second, ends: second + 0.5, hall: 1, side: 1, moves: 0.01, ...more });
const attended = (more: Partial<Attended>): Attended => ({ ride: "genesis", surprises: [], lines: [], busy: [], looks: [], onsets: [], ...more });
/** So many seconds of nothing, with something new before and after them. */
const still = (seconds: number): Look[] => Array.from({ length: seconds * 2 + 4 }, (_, i) => ({ second: i / 2, hall: 1, moving: 0, fresh: i > 1 && i < seconds * 2 + 2 ? 0 : 0.2, isSaid: false, isHeard: false, isWorking: false }));
const line = { kind: "story" as const, text: "Two pizzas.", from: 20, seconds: 2, stoppedAt: null };
const [FIFTH_OVER, FIFTH_INSIDE] = [1.2, 0.8];

/** Of each judge: something that is wrong by far, something that is wrong by a fifth, and something that isn't wrong by a fifth. */
const TRIALS: Record<AttentionJudgeId, readonly [Attended, Attended, Attended]> = {
  apart: [1.5, LIMITS.apart / FIFTH_OVER, LIMITS.apart / FIFTH_INSIDE].map((after) => attended({ surprises: [surprise(30, { ends: 30.1 }), surprise(30 + after)] })) as [Attended, Attended, Attended],
  "after its end": [-2, LIMITS.afterItsEnd / FIFTH_OVER, LIMITS.afterItsEnd / FIFTH_INSIDE].map((after) => attended({ surprises: [surprise(30, { ends: 40 }), surprise(40 + after)] })) as [Attended, Attended, Attended],
  "beside the story": [-1, LIMITS.aroundStory / FIFTH_OVER, LIMITS.aroundStory / FIFTH_INSIDE].map((before) => attended({ lines: [line], surprises: [surprise(line.from - before)] })) as [Attended, Attended, Attended],
  "for free eyes": [5, 0.2, -0.2].map((into) => attended({ busy: [{ from: 20, to: 40, because: "a job" }], surprises: [surprise(20 + into)] })) as [Attended, Attended, Attended],
  "not where it is sad": [attended({ ride: "peg", surprises: [surprise(30, { hall: 6 })] }), attended({ ride: "letters", surprises: [surprise(30, { hall: 4 })] }), attended({ ride: "letters", surprises: [surprise(30, { hall: 3 })] })],
  "something else each time": [["bird", "bird", "bird"], ["snail", "bird", "bird"], ["bird", "snail", "bird"]].map((kinds) => attended({ surprises: kinds.map((kind, i) => surprise(30 + i * 10, { kind: kind as Surprise["kind"] })) })) as [Attended, Attended, Attended],
  "only once": [["a", "a", "a"], ["a", "b", "a"], ["a", "b", "c"]].map((ids) => attended({ surprises: ids.map((id, i) => surprise(30 + i * 10, { id })) })) as [Attended, Attended, Attended],
  "not too many": [12, Math.round(LIMITS.aRide * FIFTH_OVER), Math.round(LIMITS.aRide * FIFTH_INSIDE)].map((times) => attended({ surprises: Array.from({ length: times }, (_, i) => surprise(i * 10)) })) as [Attended, Attended, Attended],
  small: [0.3, LIMITS.moves * FIFTH_OVER, LIMITS.moves * FIFTH_INSIDE].map((moves) => attended({ surprises: [surprise(30, { moves }), surprise(60, { id: "the giant", moves: 0.9 })] })) as [Attended, Attended, Attended],
  "asked first": [0.1, 0.004 * FIFTH_OVER, 0.004 * FIFTH_INSIDE].map((share) => attended({ surprises: [surprise(10)], onsets: [{ thing: "a box", second: 30, hall: 1, share }, { thing: "thing 10", second: 10.2, hall: 1, share: 0.03 }] })) as [Attended, Attended, Attended],
  "never dead": [12, LIMITS.dead * FIFTH_OVER, LIMITS.dead * FIFTH_INSIDE].map((seconds) => attended({ looks: still(seconds) })) as [Attended, Attended, Attended],
};
test("each judge of attention finds a fault that is large and one that is a fifth past its limit, no other judge does, and what is a fifth inside is let through", () => {
  const found = Object.fromEntries(Object.entries(TRIALS).map(([id, trials]) => [id, trials.map((one) => Object.entries(wrongWith(one)).flatMap(([by, faults]) => (faults.length > 0 ? [by] : [])))]));
  expect(found).toEqual(Object.fromEntries(Object.keys(TRIALS).map((id) => [id, [[id], [id], []]])));
});
test("a stretch that is empty on purpose is let through, with a reason, and any other is told with what could stand there", () => {
  const looks = still(9).map((look) => ({ ...look, hall: 6 }));
  const reasons = Object.values(QUIET_ON_PURPOSE).flatMap((halls) => Object.values(halls ?? {}));
  expect({ meant: wrongWith(attended({ ride: "jpegs", looks })), not: wrongWith(attended({ ride: "genesis", looks }))["never dead"]?.map(({ thing, number }) => [thing, number]), shortReasons: reasons.filter((reason) => reason!.split(" ").length < 5) }).toEqual({ meant: {}, not: [[couldStandIn("genesis", 6), 9]], shortReasons: [] });
});
test("two short stretches with something between them aren't a long one", () => {
  const [one, other] = [still(4), still(4)];
  expect(wrongWith(attended({ looks: [...one, ...other.map((look) => ({ ...look, second: look.second + one.length / 2 }))] }))).toEqual({});
});
test("something that comes only once has to be met in four of five runs, and what the dust shows in half of them", () => {
  const runs = (share: number, seen = 1): Run[] => Array.from({ length: 30 }, (_, seed) => ({ who: "somebody", seed, began: seed < share * 30 ? 10 : null, seen }));
  const faults = (what: string, needed: number) => [runs(0.1), runs(needed / FIFTH_OVER), runs(needed / FIFTH_INSIDE)].map((all) => missedBy({ what }, all) !== null);
  expect({ usual: faults("the snail", 0.8), dust: faults("an egg in the dust", 0.5), hardlySeen: [0.1, 0.7 / FIFTH_OVER, 0.7 / FIFTH_INSIDE].map((seen) => missedBy({ what: "the snail" }, runs(1, seen)) !== null) }).toEqual({ usual: [true, true, false], dust: [true, true, false], hardlySeen: [true, true, false] });
});

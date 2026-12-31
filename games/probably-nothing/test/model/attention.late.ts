// Whole rides under the judges of attention, and whether whatever comes only once is met. About a minute for each ride and player.
import { expect, test } from "vitest";
import { type RideId, RIDES } from "../../src/together/rides.ts";
import { attend, type AttentionJudgeId, meet, missedBy, PLAYERS, type Run, thingsToMeet, toldOf, wrongWith } from "./attention.ts";
import { openWorld } from "./world.ts";

const opening = openWorld();
/** Each of the eight comes so many times. The plan asks for `SEEDS=20`, which is a night's work once much is built: before a wave is merged, and not for every change. */
const SEEDS = Number(process.env["SEEDS"] ?? 3);

/** What moves on a ride without having asked, and who can mend it. */
const HASNT_ASKED: readonly { ride: RideId; says: RegExp; file: string; because: string }[] = [
  { ride: "head", says: /hall 1, .*: Street\.group .* never asked/, file: "src/ride/street.ts", because: "The shops show their goods as the wagon comes, at 0.4 to 0.6% of the picture. Each of them would have to ask." },
];
/** Who goes on every ride: whoever only looks waits the longest, and without motion things jump. */
const WATCHED = ["does it with a mouse", "does it with a finger", "does it with keys and less motion", "only looks, on a phone"] as const;
test.each(RIDES.flatMap((ride) => WATCHED.map((who) => ({ ride, who }))))("on the ride $ride, for whoever $who, one thing asks for attention at a time, and something always does", async ({ ride, who }) => {
  const { attended, recording: { isOver } } = await attend(await opening, { ...PLAYERS[who]!, ride });
  const wrong = Object.entries(wrongWith(attended)).flatMap(([id, faults]) => faults.map((fault) => toldOf(id as AttentionJudgeId, fault)));
  expect({ isOver, wrong: wrong.filter((told) => !HASNT_ASKED.some((known) => known.ride === ride && known.says.test(told))) }).toEqual({ isOver: true, wrong: [] });
});

const things = thingsToMeet();
test.skipIf(things.length === 0).each(things.length > 0 ? things : [{ ride: "genesis" as const, thing: { what: "nothing that comes only once" } as (typeof things)[number]["thing"] }])("$thing.what is met on the ride $ride", async ({ ride, thing }) => {
  const world = await opening;
  const runs: Run[] = [];
  for (const who of Object.keys(PLAYERS)) for (let seed = 1; seed <= SEEDS; seed++) runs.push(await meet(world, ride, thing, who, seed));
  expect(missedBy(thing, runs)).toBeNull();
});

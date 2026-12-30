import { expect, test } from "vitest";
import { flawless, type Trial, TRIALS, TRIED_AT } from "./faults.ts";
import { type Fault, JUDGE_IDS, JUDGES } from "./judges.ts";
import { type Recording, recordRide } from "./recording.ts";
import { openWorld, type World } from "./world.ts";

const opening = openWorld();
const recorded = new Map<string, Recording>();
/** The same short piece without anything put in. */
async function untouched(world: World, at: object): Promise<Recording> {
  const key = JSON.stringify(at);
  // The first of all keeps things for good, and isn't the one to compare with.
  if (recorded.size === 0) await recordRide(world, TRIED_AT);
  if (!recorded.has(key)) recorded.set(key, await recordRide(world, { ...TRIED_AT, ...at }));
  return recorded.get(key)!;
}
const told = ({ thing, number }: Fault) => `${thing} ${number}`;

/** A judge that is red for nothing is no better than one that is never red. */
test.each(JUDGE_IDS)("the judge %s catches both of its faults and lets the harmless one through", async (id) => {
  const world = await opening;
  const judge = JUDGES[id];
  const found = async (trial: Trial): Promise<boolean> => {
    if ("change" in trial) return judge.judge(trial.change(flawless())).length > 0;
    const before = judge.judge(await untouched(world, trial.at ?? {})).map(told);
    const after = await recordRide(world, { ...TRIED_AT, ...trial.at, put: trial.put });
    return judge.judge(after).some((fault) => !before.includes(told(fault)));
  };
  const { gross, justOver, harmless } = TRIALS[id];
  expect({ flawless: judge.judge(flawless()), [gross.name]: await found(gross), [justOver.name]: await found(justOver), [harmless.name]: await found(harmless) }).toEqual({ flawless: [], [gross.name]: true, [justOver.name]: true, [harmless.name]: false });
});

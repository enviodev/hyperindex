import type { Ride } from "../../ride/ride.ts";
import { loadCats } from "./cats.ts";
import { loadDoorman } from "./doorman.ts";
import { loadRobot } from "./robot.ts";
import { loadNewEngine, loadSnooze } from "./soon.ts";
import type { Temptation } from "./temptation.ts";
import { loadTwins } from "./twins.ts";
import { loadYams } from "./yams.ts";

const TEMPTATIONS: Partial<Record<string, (ride: Ride) => Promise<Temptation>>> = { kitties: loadCats, defi: loadYams, merge: loadTwins, letters: loadDoorman, head: loadRobot, locks: loadSnooze };

/** What there is in a chapter that is better left alone, beside its job. `look` is a chapter's. */
export const loadTemptation = async (look: string, ride: Ride): Promise<Temptation | null> => (await (await TEMPTATIONS[look]?.(ride))?.prepare()) ?? null;
/** The same, with what only looks like it. */
export const loadTemptations = async (look: string, ride: Ride): Promise<Temptation[]> =>
  (await Promise.all([look === "merge" ? loadNewEngine(ride) : null, loadTemptation(look, ride)])).filter((one) => one !== null);

import { RIDES } from "../../src/together/rides.ts";

/** With `MODEL=late` all of them. */
export const areAll = process.env["MODEL"] === "late";
/** For what has to be true of every ride, but takes long to ask: a plain one, the one with the most cloth, and the one with the most paper. */
export const SOME_RIDES: readonly (typeof RIDES)[number][] = areAll ? RIDES : ["genesis", "jpegs", "letters"];

import type { Line } from "./script.ts";

/** What is on the slip of a job. `what` is at most 8 words, and is also read out; the joke under it never is. What is said once it is done is `so` in `pages.ts`. */
interface JobWords {
  slip: { what: string; joke: string };
}

export const JOB_LINES = {
  "genesis-blocks": {
    slip: { what: "Put the three blocks in the gap.", joke: "They're fussy about neighbours." },
  },
} satisfies Record<string, JobWords>;

/** The first thing anybody picks up. */
export const DUCK_LANDS: Line = ["gm9", "Pick her up, would you? Press, and don't let go."];

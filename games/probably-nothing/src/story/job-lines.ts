import type { Line } from "./script.ts";

/** What is on the slip of a job. `what` is at most 8 words, and is also read out; the joke under it never is. What is said once it is done is `so` in `pages.ts`. */
export interface JobWords {
  slip: { what: string; joke: string };
  /** Said while everybody looks at what came of it, or to somebody who is stuck. */
  said?: Line;
}

export const JOB_LINES = {
  "genesis-blocks": {
    slip: { what: "Put the three blocks in the gap.", joke: "They're fussy about neighbours." },
  },
  "dao-bell": {
    slip: { what: "Press the bell three times.", joke: "It owes you one marble. It writes things down later." },
  },
  "kitties-envelope": {
    slip: { what: "Give the brown envelope two buttons.", joke: "The cats paid more. They would." },
  },
  "defi-yams": {
    slip: { what: "Put the three yams on the pan.", joke: "The first one's a bargain. Enjoy it." },
  },
  "jpegs-copies": {
    slip: { what: "Press the button. Make three copies.", joke: "Go on. Everybody does." },
  },
  "peg-cupboard": {
    slip: { what: "Pull the little cupboard open.", joke: "You're allowed to look." },
    said: ["gm9", "It was like that before you looked. And believing a promise isn't doing anything wrong."],
  },
  "merge-plug": {
    slip: { what: "Pull out the big plug.", joke: "Two hamsters would like a lie-down." },
    said: ["nonce", "Pull the big plug, kid. I can't. It was mine."],
  },
} satisfies Record<string, JobWords>;

/** The first thing anybody picks up. */
export const DUCK_LANDS: Line = ["gm9", "Pick her up, would you? Press, and don't let go."];
/** Once in a lifetime each: the first time there is a handle to pull, and the first time a hand is full. */
export const FIRST_TIMES = {
  pull: ["gm9", "Take hold of the handle and drag it."],
  carry: ["gm9", "I'll hold the light. You've only the two hands."],
} satisfies Record<string, Line>;
/** At the end of the line, to somebody who hasn't seen the brass plate. */
export const LIGHT_THE_PLATE: Line = ["gm9", "There's a word on that. Light it."];

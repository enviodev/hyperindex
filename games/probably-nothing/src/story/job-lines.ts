import type { CertificateWords, SlipWords } from "../play/slip.ts";
import type { Line } from "./script.ts";

/** What is on the slip of a job. `what` is at most 12 words, and is also read out; the joke under it never is. What is said once it is done is `so` in `pages.ts`. */
export interface JobWords {
  slip: SlipWords;
  /** Numbered along the line. The quiet rides and the morning have none. */
  certificate?: CertificateWords;
  /** Said while everybody looks at what came of it, or to somebody who is stuck. */
  said?: Line;
}

export const JOB_LINES = {
  "genesis-blocks": {
    slip: { what: "Put the square block in the square hole.", joke: "The rat is watching." },
    certificate: { number: 1, can: "put a square in a square." },
  },
  "dao-bell": {
    slip: { what: "Drop the ball in at the top.", joke: "It might ring." },
    certificate: { number: 2, can: "let go of a ball." },
    said: ["gm9", "It has paid twice. It's still writing down the first one."],
  },
  "kitties-envelope": {
    slip: { what: "Put two buttons beside the envelope.", joke: "The cat has paid two." },
    certificate: { number: 3, can: "count to two." },
  },
  "defi-yams": {
    slip: { what: "Hit the yam.", joke: "Lemons will come out." },
    certificate: { number: 4, can: "hit a yam." },
  },
  "jpegs-stamp": {
    slip: { what: "Press the stamp on three things.", joke: "Anything will do." },
    certificate: { number: 5, can: "use a stamp." },
  },
  "peg-coin": {
    slip: { what: "Lift the big coin by its knob.", joke: "You're allowed to look." },
    said: ["gm9", "It was like that before you looked. You did nothing wrong."],
  },
  "merge-engine": {
    slip: { what: "Push the battery against the lamp.", joke: "The hamsters would like a nap." },
    certificate: { number: 6, can: "push." },
    said: ["rig", "You push it. I can't look."],
  },
  "head-jack": {
    slip: { what: "Turn the handle until something happens.", joke: "Something always does." },
    certificate: { number: 11, can: "turn a handle." },
    said: ["limiter", "...Next?"],
  },
  "letters-bead": {
    slip: { what: "Push the letter along the wire.", joke: "Everybody can see it go." },
    certificate: { number: 10, can: "push one bead." },
  },
  "halt-duck": {
    slip: { what: "Pull the duck's string.", joke: "The elephant is waiting." },
  },
  "weekend-dollar": {
    slip: { what: "Stand the coin up, please.", joke: "The bank is shut today." },
  },
  "locks-whistle": {
    slip: { what: "It takes six people to open this. Pull the whistle.", joke: "Your new wheel is in the shed.", isClearOfWhistle: true },
    certificate: { number: 12, can: "ask for help." },
    said: ["rig", "Behind you! It's me!"],
  },
  "morning-box": {
    slip: { what: "Put one thing in the square hole.", joke: "It stays in there for ever." },
  },
} satisfies Record<string, JobWords>;

/** They come at the second whistle, one from each of the rides before. */
export const YOU_HAVE_MET: Line = ["gm9", "Look who came! You know them all."];
/** Somebody brings back the wheel that the wagon had two rides before. */
export const BUN_IS_BACK: Line = ["rig", "Here's your wheel."];
/** The first thing anybody picks up. */
export const DUCK_LANDS: Line = ["gm9", "The duck fell down. Press on her, and hold."];
/** Once in a lifetime each: the first time there is a handle to pull, and the first time a hand is full. */
export const FIRST_TIMES = {
  pull: ["gm9", "Take hold of the handle and drag it."],
  carry: ["gm9", "I'll hold the light. You need both hands."],
} satisfies Record<string, Line>;
/** At the end of the line, to somebody who hasn't seen the brass plate. */
export const LIGHT_THE_PLATE: Line = ["gm9", "There's a word on that plate. Light it."];

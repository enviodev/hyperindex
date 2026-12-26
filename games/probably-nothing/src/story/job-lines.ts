import type { SlipWords } from "../play/slip.ts";
import type { Line } from "./script.ts";

/** What it meant is said once it is done, and is `so` in `pages.ts`. */
export interface JobWords {
  /** Said before anybody touches anything: who wants what, and why. At most 18 words. */
  why: string;
  /** At most 12 words, and also read out. */
  slip: SlipWords;
  /** Its number on the paper that is held up for it, along the line. The quiet rides and the morning hold up none. */
  evidence?: number;
  /** Said while everybody looks at what came of it, or to somebody who is stuck. */
  said?: Line;
}

export const JOB_LINES = {
  "genesis-blocks": {
    why: "In this new notebook, what's put in a box stays there. They say. Let's try it.",
    slip: { what: "Put the square block in the square hole." },
    evidence: 1,
  },
  "dao-bell": {
    why: "The club's machine pays first, and writes it down later. Somebody noticed that.",
    slip: { what: "Try the same trick. Drop the ball in." },
    evidence: 2,
    said: ["gm9", "It has paid twice. It's still writing down the first one."],
  },
  "kitties-envelope": {
    why: "One place is left. The cat paid two buttons, your envelope one. Whoever pays most gets in.",
    slip: { what: "Put two buttons beside the envelope." },
    evidence: 3,
  },
  "defi-yams": {
    why: "Nobody works in this shop. A machine sets the price. Find out how.",
    slip: { what: "Hit the yam, and look at the lemons." },
    evidence: 4,
  },
  "jpegs-stamp": {
    why: "People paid a fortune for a picture. But can't anybody copy it?",
    slip: { what: "Press the stamp on three things." },
    evidence: 5,
  },
  "peg-coin": {
    why: "People put their savings in this coin. It promised to be worth a dollar. What holds it up?",
    slip: { what: "Lift the big coin by its knob." },
    said: ["gm9", "It was like that before you looked. You did nothing wrong."],
  },
  "merge-engine": {
    why: "Hungry wheels keep the notebook running. A battery needs far less. But the light mustn't go out!",
    slip: { what: "Push the battery against the lamp." },
    evidence: 7,
    said: ["gm9", "You push it. I can't look."],
  },
  "head-jack": {
    why: "The notebook is very long. This machine reads all of it, so that you don't have to.",
    slip: { what: "Turn the handle until something happens." },
    evidence: 11,
    said: ["gm9", "Nobody was waiting. It says please wait all the same."],
  },
  "letters-bead": {
    why: "Everybody can see who pays whom. This letter is sealed. Will anybody find out whose it is?",
    slip: { what: "Push the letter along the wire." },
    evidence: 10,
  },
  "halt-duck": {
    why: "Here the ducks are people's coins, and the shop kept them. One is yours. You want it back.",
    slip: { what: "Pull the duck's string." },
  },
  "weekend-dollar": {
    why: "Some of this coin's dollars are in the shut bank. Nobody can look until Monday.",
    slip: { what: "Stand the coin up, please." },
  },
  "locks-whistle": {
    why: "Our wheel came off, and nobody is in charge here. It takes six people to open the shed.",
    slip: { what: "Pull the whistle, and ask for help.", isClearOfWhistle: true },
    evidence: 12,
    said: ["gm9", "Behind you! Somebody heard it. Pull it again!"],
  },
  "morning-box": {
    why: "This is the next box, and it's still empty. Anybody in the world may use it.",
    slip: { what: "Put one thing in the square hole." },
  },
} satisfies Record<string, JobWords>;

/** They come at the second whistle, one from each of the rides before. */
export const YOU_HAVE_MET: Line = ["gm9", "Look who came! You know them all."];
/** Somebody brings back the wheel that the wagon had two rides before. */
export const BUN_IS_BACK: Line = ["gm9", "They've brought your wheel back!"];
/** The first thing anybody picks up. */
export const DUCK_LANDS: Line = ["gm9", "The duck fell down. Press on her!"];
/** The first piece on the shelf that asks whether it was nothing. */
export const FIRST_EVIDENCE: Line = ["gm9", "That's our first piece of evidence. We'll see if it was nothing."];
/** Once in a lifetime each: the first time there is a handle to pull, and the first time a hand is full. */
export const FIRST_TIMES = {
  pull: ["gm9", "Press the handle, or pull it."],
  carry: ["gm9", "I'll hold the light. You need both hands."],
} satisfies Record<string, Line>;

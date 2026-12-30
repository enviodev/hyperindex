import type { RideId } from "../together/rides.ts";
import type { Line } from "./script.ts";

export interface OddWords {
  /** In the exercise book: at most 12 words. */
  riddle: string;
  /** Once it has been found. */
  said: Line;
}

/** One thing on each ride that has a riddle: the tags themselves are in `hidden-gems.ts`. */
export const ODD_LINES: Record<RideId, OddWords> = {
  genesis: {
    riddle: "One chocolate coin has a joke from 2015 on its tag.",
    said: ["gm9", "They could write one line that stays for ever. They wrote that."],
  },
  dao: {
    riddle: "One member of the club is a potato.",
    said: ["gm9", "That's a potato. He never misses a meeting."],
  },
  kitties: {
    riddle: "One kitten has a number that's the same from both ends.",
    said: ["gm9", "It's the same from both ends. Which end do you feed?"],
  },
  defi: {
    riddle: "One of the vegetables is an elephant.",
    said: ["gm9", "That's no vegetable. I'm nearly sure."],
  },
  jpegs: {
    riddle: "Somebody here sent money to themselves.",
    said: ["gm9", "They sent money to themselves. I hope they said thank you."],
  },
  peg: {
    riddle: "Somebody left something to eat for whoever can't sleep.",
    said: ["gm9", "Somebody thought of whoever can't sleep. That's nice."],
  },
  merge: {
    riddle: "It's cold in here. One thing thinks it's summer.",
    said: ["gm9", "Somebody has brought a sunshade to the snow. I like them."],
  },
  halt: {
    riddle: "One thing in this shop is still all there.",
    said: ["gm9", "Every cookie is there. They should have sold cookies."],
  },
  weekend: {
    riddle: "One of them came to the bank for a party.",
    said: ["gm9", "The bank broke on somebody's birthday. Happy birthday."],
  },
  letters: {
    riddle: "One envelope has nothing in it.",
    said: ["gm9", "It's empty. That's still the nicest letter in here."],
  },
  head: {
    riddle: "Somebody sent less than a tenth of a cent. Find it.",
    said: ["gm9", "That's less than a tenth of a cent. The stamp cost more."],
  },
  locks: {
    riddle: "Somebody sent the smallest bit of money there is.",
    said: ["gm9", "You can't send less than that. Somebody was only trying."],
  },
  morning: {
    riddle: "One thing at breakfast is still asleep.",
    said: ["gm9", "Let it sleep. It was always too early."],
  },
};
/** Over the riddle. */
export const ODD_TITLE = "ODD ONE OUT";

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
    riddle: "One box was signed by a fish. In Chinese.",
    said: ["gm9", "It says \"seven-coloured fish\". I can't see a fish."],
  },
  kitties: {
    riddle: "One kitten has a number that's the same from both ends.",
    said: ["gm9", "It's the same from both ends. Which end do you feed?"],
  },
  defi: {
    riddle: "One of the boxes says hello.",
    said: ["gm9", "It says hello. Hello, box."],
  },
  jpegs: {
    riddle: "Somebody here sent money to themselves.",
    said: ["gm9", "They sent money to themselves. I hope they said thank you."],
  },
  peg: {
    riddle: "One box says that Dubai is in America.",
    said: ["gm9", "It says Dubai is in America. Somebody dropped the map."],
  },
  merge: {
    riddle: "Somebody bought the name \"we survived\". Find it.",
    said: ["gm9", "They bought it two minutes after the big switch. I think they'd held their breath."],
  },
  halt: {
    riddle: "Somebody signs their boxes. Two letters are missing.",
    said: ["gm9", "The name was too long for the label. So they left two letters out."],
  },
  weekend: {
    riddle: "One box looks as if a cat signed it.",
    said: ["gm9", "I think a cat walked over the keys."],
  },
  letters: {
    riddle: "One envelope says ten, ten, ten.",
    said: ["gm9", "Ten, ten, ten! That's pure luck."],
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
    riddle: "One tag has stars on both sides.",
    said: ["gm9", "Stars on both sides! Somebody was proud of that box."],
  },
};
/** Over the riddle. */
export const ODD_TITLE = "ODD ONE OUT";

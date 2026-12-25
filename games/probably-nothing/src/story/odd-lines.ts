import type { RideId } from "../together/lamp-list.ts";
import type { Line } from "./script.ts";

export interface OddWords {
  /** On the scrap in the wagon and in the exercise book: at most 12 words. */
  riddle: string;
  /** Where to look for it, under the riddle on the scrap. */
  where: keyof typeof ODD_WHERE;
  /** Once it has been found. */
  said: Line;
}

/** One thing on each ride that doesn't match the rest. Where it is and what makes it true stands in `src/ride/odd-one.ts`. */
export const ODD_LINES: Record<RideId, OddWords> = {
  genesis: {
    riddle: "One gnome has a joke on its ticket. Which one?",
    where: "tags",
    said: ["gm9", "He could write one line that stays for ever. He wrote that."],
  },
  dao: {
    riddle: "One box was signed by a fish. In Chinese.",
    where: "arches",
    said: ["gm9", "It says \"seven-coloured fish\". I can't see a fish."],
  },
  kitties: {
    riddle: "One kitten has a number that's the same from both ends.",
    where: "tags",
    said: ["gm9", "It's the same from both ends. Which end do you feed?"],
  },
  defi: {
    riddle: "One of the boxes says hello.",
    where: "arches",
    said: ["gm9", "It says hello. Hello, box."],
  },
  jpegs: {
    riddle: "Somebody here paid themselves.",
    where: "tags",
    said: ["gm9", "They sent money to themselves. I hope they said thank you."],
  },
  peg: {
    riddle: "One box says that Dubai is in America.",
    where: "arches",
    said: ["gm9", "It says Dubai is in America. Somebody dropped the map."],
  },
  merge: {
    riddle: "Somebody bought the name \"we survived\". Find it.",
    where: "tags",
    said: ["gm9", "They bought it two minutes after the new engine started. I think they'd held their breath."],
  },
  halt: {
    riddle: "Somebody signs their boxes. Two letters are missing.",
    where: "arches",
    said: ["gm9", "The name was too long for the label. So they left two letters out."],
  },
  weekend: {
    riddle: "One box looks as if a cat signed it.",
    where: "arches",
    said: ["gm9", "I think a cat walked over the keys."],
  },
  letters: {
    riddle: "One envelope says ten, ten, ten.",
    where: "tags",
    said: ["gm9", "Ten, ten, ten! That's pure luck."],
  },
  head: {
    riddle: "Somebody sent less than a tenth of a cent. Find it.",
    where: "tags",
    said: ["gm9", "That's less than a tenth of a cent. The stamp cost more."],
  },
  locks: {
    riddle: "Somebody sent the smallest bit of money there is.",
    where: "tags",
    said: ["gm9", "You can't send less than that. Somebody was only trying."],
  },
  morning: {
    riddle: "One of the last boxes has stars on its name.",
    where: "arches",
    said: ["gm9", "Stars on both sides! Somebody was proud of that box."],
  },
};
/** On the first ride, to somebody who has never found one. */
export const ODD_HELLO: Line = ["gm9", "There's a riddle on the wagon, if you like looking for things."];
/** Over the riddle, and under it. Whoever makes a box signs it on the card by its arch. */
export const ODD_TITLE = "ODD ONE OUT";
export const ODD_WHERE = { arches: "(by the arches)", tags: "(on the tags)" } as const;

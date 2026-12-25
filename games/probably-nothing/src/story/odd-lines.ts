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
    riddle: "One of the wages has a joke in it. Which?",
    where: "tags",
    said: ["gm9", "You could write one line, and it would stay for ever. And that's what they went with."],
  },
  dao: {
    riddle: "One box was signed by a fish. In Chinese.",
    where: "arches",
    said: ["gm9", "It says seven-coloured fish. It doesn't say which one."],
  },
  kitties: {
    riddle: "One kitten has a number that's the same from both ends.",
    where: "tags",
    said: ["gm9", "Eighty-eight thousand, six hundred and eighty-eight. The same from both ends. You'd never know which one to feed."],
  },
  defi: {
    riddle: "One of the boxes says hello.",
    where: "arches",
    said: ["gm9", "It says hello, on the box. Nobody asked it to. Hello."],
  },
  jpegs: {
    riddle: "Somebody here paid themselves.",
    where: "tags",
    said: ["gm9", "From themselves, to themselves. It's how you say \"never mind\" down here."],
  },
  peg: {
    riddle: "One box says that Dubai is in America.",
    where: "arches",
    said: ["gm9", "U.S. East. Dubai. I expect they did the labels in the dark."],
  },
  merge: {
    riddle: "Somebody buys a very relieved name, once the lights are off.",
    where: "tags",
    said: ["gm9", "\"We survived the merge.\" Two minutes after it. They'd been holding their breath."],
  },
  halt: {
    riddle: "Somebody signs their boxes. Two letters are missing.",
    where: "arches",
    said: ["gm9", "A label holds thirty-two letters. Theirs was one too long. So they dropped two, to be safe."],
  },
  weekend: {
    riddle: "One box looks as if a cat signed it.",
    where: "arches",
    said: ["gm9", "Either that's a secret code, or somebody's cat sat down."],
  },
  letters: {
    riddle: "One seal goes ten, ten, ten.",
    where: "tags",
    said: ["gm9", "Ten, ten, ten. Nobody picks what's on a seal. That's only luck."],
  },
  head: {
    riddle: "Somebody sent less than a tenth of a cent. Find it.",
    where: "tags",
    said: ["gm9", "Not even a tenth of one cent. I expect the stamp cost more."],
  },
  locks: {
    riddle: "Somebody sent the smallest bit of money there is.",
    where: "tags",
    said: ["gm9", "You can't send less than that. I expect somebody wanted to check."],
  },
  morning: {
    riddle: "One of the last boxes has stars on its name.",
    where: "arches",
    said: ["gm9", "Stars. On both sides. Somebody was proud of that one."],
  },
};
/** On the first ride, to somebody who has never found one. */
export const ODD_HELLO: Line = ["gm9", "There's a riddle taped to the wagon. No hurry. It's only if you like looking."];
/** Over the riddle, and under it. Whoever makes a box signs it on the card by its arch. */
export const ODD_TITLE = "ODD ONE OUT";
export const ODD_WHERE = { arches: "(by the arches)", tags: "(on the tags)" } as const;

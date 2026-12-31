import type { Booked } from "../booked.ts";

const [HANGS, CARD, MENDED] = ["the walls: one print where it was written for, or none where there were some that nobody could see", "a card from Grandad", "a crack and two enormous plasters at the entrance, once it has been brought down"];
const WALL = "Each hall has at most three things to read, and every print is in plain sight. A bay that is kept for one moves the shelves of its hall.";
const RUNNING_GAG = "He writes back, on every second ride or so.";
const FELL = "The player did that. Without the card of it, the hall is as it was.";

export default {
  looks: [
    { ride: "genesis", hall: 3, what: HANGS, why: WALL },
    { ride: "genesis", hall: 6, what: CARD, why: RUNNING_GAG },
    { ride: "genesis", hall: 7, what: HANGS, why: WALL },
    { ride: "dao", hall: 0, what: HANGS, why: WALL },
    { ride: "dao", hall: 5, what: CARD, why: RUNNING_GAG },
    { ride: "dao", hall: 7, what: HANGS, why: WALL },
    { ride: "kitties", hall: 5, what: MENDED, why: FELL },
    { ride: "kitties", hall: 6, what: HANGS, why: WALL },
    { ride: "defi", hall: 1, what: CARD, why: RUNNING_GAG },
    { ride: "defi", hall: 7, what: MENDED, why: FELL },
    { ride: "jpegs", hall: 2, what: CARD, why: RUNNING_GAG },
    { ride: "jpegs", hall: 3, what: HANGS, why: "The card about the pigeon hangs where the pigeon is, in hall 8." },
    { ride: "jpegs", hall: 8, what: HANGS, why: WALL },
    { ride: "peg", hall: 0, what: HANGS, why: WALL },
    { ride: "peg", hall: 1, what: HANGS, why: WALL },
    { ride: "merge", hall: 3, what: MENDED, why: FELL },
    { ride: "halt", hall: 2, what: CARD, why: RUNNING_GAG },
    { ride: "weekend", hall: 8, what: HANGS, why: WALL },
    { ride: "letters", hall: 2, what: CARD, why: RUNNING_GAG },
    { ride: "letters", hall: 3, what: `${HANGS}, and ${MENDED}`, why: `${WALL} ${FELL}` },
    { ride: "letters", hall: 7, what: HANGS, why: WALL },
    { ride: "head", hall: 0, what: CARD, why: RUNNING_GAG },
    { ride: "head", hall: 3, what: HANGS, why: WALL },
    { ride: "head", hall: 6, what: `${HANGS}, and ${MENDED}`, why: `${WALL} ${FELL}` },
    { ride: "locks", hall: 1, what: MENDED, why: FELL },
    { ride: "locks", hall: 8, what: HANGS, why: WALL },
    { ride: "morning", hall: 4, what: HANGS, why: WALL },
    { ride: "morning", hall: 5, what: HANGS, why: WALL },
    { ride: "morning", hall: 6, what: CARD, why: RUNNING_GAG },
  ],
} satisfies Booked;

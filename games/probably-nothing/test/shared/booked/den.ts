import type { Booked } from "../booked.ts";

/** The end of the game asks the player what it was, and is over a little sooner than before. */
export default {
  seconds: [
    { where: "ride morning", adds: 3.2, why: "whoever plays hangs up what it was: a label is carried, and GM-9 says one line" },
    { where: "ride morning", adds: -4.4, why: "the board stays 4.3 s and not 6, the row and the question are one piece, and the waits between beats are gone", isWaiting: true },
  ],
  costs: [{ ride: "morning", draws: 5 }],
  looks: [
    { ride: "morning", hall: 7, what: "three of the player's own things stand on the stool, each with a card on a stick over it", why: "the box gets something that the player brought home" },
    { ride: "morning", hall: 7, what: "other things stand in the row of boxes, and the card stands on the box of the player", why: "nothing is in the row twice, and what was put in can be told from far away" },
    { ride: "morning", hall: 7, what: "two labels hang at the shelf at the question, and one of them on the box after that", why: "the player answers the question of the whole game" },
    { ride: "morning", hall: 7, what: "the view leans in to the stool and to the labels, and turns slowly everywhere else", why: "small writing is read, and nobody gets sick" },
  ],
} satisfies Booked;

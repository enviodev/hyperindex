import type { Booked } from "../booked.ts";

/** Ducks breathe within ten metres of the wagon, so more of them moves from one picture to the next. Nothing new is drawn by itself. */
export default {
  costs: [
    { ride: "halt", movingThings: 1 },
    { ride: "letters", movingThings: 1 },
    { ride: "locks", movingThings: 8 },
    { ride: "morning", movingThings: 13 },
  ],
  looks: [
    { ride: "genesis", hall: 3, what: "the pencil lies in the tray of its book before and after its line, and the tray is deeper", why: "it hung in the air" },
    { ride: "dao", hall: 5, what: "the pencil gets up from the tray, points at the first line and at the robbery, and lies down again", why: "it hung in the air" },
    { ride: "dao", hall: 6, what: "pencils and the rubber lie in the trays", why: "they hung in the air" },
    { ride: "jpegs", hall: 8, what: "the wing of the pigeon is on its pen", why: "the pen stood on nothing" },
    { ride: "peg", hall: 1, what: "the coin falls from the wing into the jar", why: "it jumped there" },
    { ride: "letters", hall: 6, what: "the binoculars have handles, a wing on each, and the sweet lands on a wing", why: "no wing gets up to the eyes" },
    { ride: "letters", hall: 7, what: "the stand of the binoculars has a neck", why: "they hung over it" },
    { ride: "locks", hall: 2, what: "the makers stretch on tiptoe and stay on the floor", why: "they floated" },
    { ride: "locks", hall: 6, what: "coin, lock and lamp are on wings", why: "they hung before the chests" },
    { ride: "morning", hall: 1, what: "both pairs of wings are on the jar with the flame, and it is a little smaller", why: "it hung before them" },
    { ride: "morning", hall: 4, what: "a wing on the ladle, two on the bowl, and the envelope stands on the sill", why: "all three hung in the air" },
  ],
} satisfies Booked;

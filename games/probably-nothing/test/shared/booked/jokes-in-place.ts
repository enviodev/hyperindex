import type { Booked } from "../booked.ts";

// What stands on the shelves of a ride, before and after: triangles in the four halls next to each other that have most of them, one draw for each kind of thing.
export default {
  costs: [
    { ride: "genesis", triangles: 634, draws: 1, geometryKb: 117 },
    { ride: "dao", triangles: -880, geometryKb: -381 },
    { ride: "kitties", geometryKb: 222 },
    { ride: "defi", triangles: -1614, geometryKb: -348 },
    { ride: "jpegs", triangles: -3850, geometryKb: -13 },
    { ride: "peg", triangles: -966, geometryKb: -371 },
    { ride: "merge", triangles: -288, draws: 1, geometryKb: -220 },
    { ride: "halt", triangles: -708, draws: 1, geometryKb: 8 },
    { ride: "weekend", triangles: -4116, geometryKb: -175 },
    { ride: "letters", triangles: -1530, draws: -1, geometryKb: -166 },
    { ride: "head", triangles: -388, draws: -1, geometryKb: -294 },
    { ride: "locks", triangles: 532 },
    { ride: "morning", triangles: -2172, geometryKb: -124 },
  ],
  looks: [
    { ride: "genesis", hall: 2, what: "socks from an alpaca", why: "One of the first things that could be bought with the new coins." },
    { ride: "dao", hall: 0, what: "a crown", why: "The machine that forgot to pay its king." },
    { ride: "dao", hall: 3, what: "a potato with a tag", why: "The odd one out can be seen, and needs no second alphabet." },
    { ride: "defi", hall: 4, what: "an elephant among the vegetables", why: "The odd one out." },
    { ride: "jpegs", hall: 3, what: "a hamster's wheel", why: "He picked coins with it." },
    { ride: "peg", hall: 4, what: "a croissant", why: "The odd one out." },
    { ride: "merge", hall: 1, what: "a newspaper", why: "The police sought plants and found computers." },
    { ride: "merge", hall: 4, what: "a sunshade in the snow", why: "The odd one out." },
    { ride: "halt", hall: 5, what: "a full cookie jar", why: "The odd one out." },
    { ride: "weekend", hall: 4, what: "a party hat", why: "The odd one out." },
    { ride: "head", hall: 4, what: "a yellow notepad", why: "It was held up on television." },
    { ride: "morning", hall: 6, what: "an alarm clock that nods off", why: "The odd one out." },
  ],
} satisfies Booked;

// Scenes that stand in the wall take blocks out of it, and one board closes the hole. Triangles are those of the hall with the most of them.
export default {
  costs: [
    { ride: "genesis", triangles: -1224 },
    { ride: "merge", triangles: -344, draws: 1 },
    { ride: "weekend", triangles: -2340 },
    { ride: "head", triangles: -1584 },
    { ride: "locks", triangles: -1008 },
    { ride: "peg", triangles: -612 },
    { ride: "morning", triangles: -92 },
  ],
  looks: [
    { ride: "halt", hall: 7, what: "three coins given out by the hatch", why: "Whoever still has a ticket gets what a duck cost on the day the shop shut, and no duck." },
    { ride: "morning", hall: 0, what: "a giant with a neck, a round head and one bare branch", why: "It is the same somebody over the wall of the den as far off in the wood." },
  ],
};

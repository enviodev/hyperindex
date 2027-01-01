import type { Booked } from "../booked.ts";

const RIDES_WITH_PAPERS = ["dao", "defi", "peg", "merge", "halt", "weekend", "head", "locks"] as const;
/** Scenes last as long as before. Three sheets of paper lie in each hall that has no scene. All of them are drawn at once, and those of two halls may be on the move. */
export default { costs: RIDES_WITH_PAPERS.map((ride) => ({ ride, draws: 1, triangles: 500, movingThings: 6, geometryKb: 8 })) } satisfies Booked;

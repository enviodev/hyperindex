import type { Booked } from "../booked.ts";

const RIDES_WITH_PAPERS = ["dao", "defi", "peg", "merge", "halt", "weekend", "head", "locks"] as const;
/** Scenes last as long as before. One sheet of paper lies in each hall that has no scene, and all of them are drawn at once. */
export default { costs: RIDES_WITH_PAPERS.map((ride) => ({ ride, draws: 1, triangles: 500, geometryKb: 8 })) } satisfies Booked;

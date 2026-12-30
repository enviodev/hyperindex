import { describe } from "vitest";
import { everyRideEnds } from "./every-ride-ends.ts";
import { openWorld, SCREENS } from "./world.ts";

describe("by touch", () => everyRideEnds(openWorld({ size: SCREENS.phone }), { isForAll: true }));

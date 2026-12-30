import { describe } from "vitest";
import { everyRideEnds } from "./every-ride-ends.ts";
import { openWorld, SCREENS } from "./world.ts";

describe("by mouse", () => everyRideEnds(openWorld({ size: SCREENS.computer }), { isForAll: true }));

import { RIDES } from "../../src/together/rides.ts";
import { judgeRides } from "./rides-judged.ts";
import { openWorld } from "./world.ts";

// A third of them, so that three can work at it: the others are in rides-judged-second and rides-judged-third.
judgeRides(openWorld(), RIDES.filter((_, i) => i % 3 === 0));

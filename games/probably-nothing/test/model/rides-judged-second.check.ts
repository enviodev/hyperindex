import { RIDES } from "../../src/together/rides.ts";
import { judgeRides } from "./rides-judged.ts";
import { openWorld } from "./world.ts";

judgeRides(openWorld(), RIDES.filter((_, i) => i % 3 === 1));

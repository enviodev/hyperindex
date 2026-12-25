import type { Person } from "../rooms/people.ts";
import { smoothstep } from "../../engine/math.ts";
import { cord, put, turned, Workbench } from "../../world/workshop.ts";
import { shine } from "./glow.ts";
import { computer } from "./home-computer.ts";
import { BROWN_WOOD, COATS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { comesRound } from "./sight.ts";
import { yellowDoor } from "./yellow-door.ts";

const EVERY = 3.6;
/** Rig oils a machine as large as he is. It takes a gulp from the same cord as the house behind it, whose lamp goes dim. */
export const oilRound = scene({
  still: 2.4,
  looksAt: 1.1,
  make: async (side) => {
    const can = new Workbench("oil can").add("gloss", put(turned(0.05, 0.13, 0.19, 20, 0.02), 0, 0, 0), "#e2604e").add("gloss", put(turned(0.011, 0.028, 0.34, 10, 0.004), 0, 0.12, 0.17, { tilt: 1.05 }), "#e2604e").add("gloss", ball(0.045, 0, 0.12, 0), "#ffc83d");
    const wire = new Workbench("one cord for two").add("gloss", cord([[side * 0.5, 0.95, -0.85], [side * 0.05, 1.05, -0.62], [-side * 0.1, 0.5, -0.35], [-side * 0.32, 0.3, -0.1]], 0.03), "#4a3a6a");
    const [{ front, door, window }, { body, fan }, oil, cable, drop] = await Promise.all([yellowDoor(), computer(false), can.glue(), wire.glue(), new Workbench("drop of oil").add("gloss", ball(0.028, 0, 0, 0, [0.8, 1.3, 0.8], 10), "#4a3a6a").glue()]);
    front.add(door, window);
    body.add(fan);
    return { front, window, body, fan, oil, cable, drop };
  },
  pose: (stage, { front, window, body, fan, oil, cable, drop }, time) => {
    const { side } = stage;
    const part = time % EVERY;
    const pours = smoothstep(0.4, 0.9, part) * (1 - smoothstep(1.8, 2.1, part));
    const gulps = smoothstep(1.5, 1.8, part) * (1 - smoothstep(3, 3.5, part));
    lay(front, [side > 0 ? 0 : -1, 0, -1.15]);
    shine(window, 1.1 - gulps * 1.02 + Math.sin(time * 37) * 0.05 * gulps);
    const shakes = Math.sin(time * 41) * (0.006 + gulps * 0.014);
    lay(body, [-side * 0.52 + shakes, 0, 0], { turn: side * 0.15, lean: shakes }, 1 + gulps * 0.03);
    fan.rotation.z = -time * 7;
    lay(cable, [0, 0, 0]);
    const rig: Person = { x: side * 0.76, z: 0.22, size: 1.45, turn: -side * 1.2, looks: side * 0.3, tilt: pours * 0.07, nods: 0.08, color: COATS.yellow, wood: BROWN_WOOD, arms: [{ fore: 1.5, out: side > 0 ? 0.1 : -0.3 }, { fore: 1.5, out: side > 0 ? -0.3 : 0.1 }] };
    stage.person(rig);
    stage.pin(oil, rig, [0, 0.45, 0.36], { tilt: pours * 0.55, size: 0.95 });
    const falls = (part * 2.2) % 1;
    lay(drop, [-side * 0.12, 0.74 - falls ** 2 * 0.2, 0.12], {}, pours > 0.9 ? 1.2 : 0);
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, 1, EVERY)) audio.squeak(1);
  },
});

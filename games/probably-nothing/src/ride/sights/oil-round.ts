import type { Person } from "../rooms/people.ts";
import { clamp, smoothstep } from "../../engine/math.ts";
import { cord, put, turned, Workbench } from "../../world/workshop.ts";
import { shine } from "./glow.ts";
import { computer } from "./home-computer.ts";
import { type Lap, passes } from "./laps.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball } from "./shapes.ts";
import { yellowDoor } from "./yellow-door.ts";

const EVERY = 3.6;
/** The end of the spout, on the can itself. */
const SPOUT = [0, 0.2, 0.31] as const;
/** Where he has it, and where his wings are on it: for a duck a metre tall. */
const HAS = { y: 0.42, z: 0.32, size: 0.95, aside: 0.16, behind: 0.11 };
/** Seconds between two drops, and how many there are. */
const DROPS = { from: 1, every: 0.42, many: 2, falls: 0.3 };
/** Now and then nothing comes out, and he has to look into the can first. Then all that follows is so much later. */
const EMPTY = { from: 0.3, looks: [0.85, 1.1, 1.35], later: 0.75 } as const;
const laterBy = ({ isFumble }: Pick<Lap, "isFumble">): number => (isFumble ? EMPTY.later : 0);
/** Somebody oils a machine as large as he is. It takes a gulp from the same cord as the house behind it, whose lamp goes dim. */
export const oilRound = scene({
  still: 2.4,
  looksAt: 1.1,
  size: 1.18,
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
    const { part: clock, isFumble } = stage.lap(time, EVERY);
    const part = clock - laterBy({ isFumble });
    const [up, sees, down] = EMPTY.looks;
    const looksIn = isFumble ? smoothstep(up - 0.2, sees, clock) * (1 - smoothstep(down, down + 0.3, clock)) : 0;
    const tries = isFumble ? smoothstep(EMPTY.from, EMPTY.from + 0.3, clock) * (1 - smoothstep(up - 0.2, up, clock)) : 0;
    const pours = tries + smoothstep(0.4, 0.9, part) * (1 - smoothstep(1.8, 2.1, part));
    const gulps = smoothstep(1.5, 1.8, part) * (1 - smoothstep(isFumble ? 2.4 : 3, isFumble ? 2.8 : 3.5, part));
    lay(front, [side > 0 ? 0 : -1, 0, -1.15]);
    shine(window, 1.1 - gulps * 1.02);
    const shakes = Math.sin(time * 41) * (0.006 + gulps * 0.014);
    lay(body, [-side * 0.52 + shakes, 0, 0], { turn: side * 0.15, lean: shakes }, 1 + gulps * 0.03);
    fan.rotation.z = -time * 7;
    lay(cable, [0, 0, 0]);
    const tilt = pours * 0.55 - looksIn * 1.1;
    const wings = [HAS.y + looksIn * 0.05, HAS.z] as const;
    const rig: Person = { x: side * 0.68, z: 0.2, size: 1.45, turn: -side * 1.2, looks: side * 0.3 * (1 - looksIn), tilt: pours * 0.07, nods: 0.08 + looksIn * 0.25, color: DUCKS.dog, arms: [{ to: [-HAS.aside, ...wings] }, { to: [HAS.aside, ...wings] }] };
    stage.person(rig);
    stage.pin(oil, rig, [0, wings[0], wings[1] + HAS.behind], { tilt, size: HAS.size });
    // Out of the spout, and into the machine.
    const nth = Math.floor((part - DROPS.from) / DROPS.every);
    const age = part - DROPS.from - nth * DROPS.every;
    const falls = clamp((age - DROPS.every + DROPS.falls) / DROPS.falls, 0, 1);
    const from = oil.position.clone().add(oil.position.clone().set(...SPOUT).multiplyScalar(oil.scale.x).applyQuaternion(oil.quaternion));
    lay(drop, [from.x - side * falls * 0.06, from.y - falls ** 2 * 0.24, from.z], {}, 1.2 * clamp(age / 0.1, 0, 1));
    drop.visible = nth >= 0 && nth < DROPS.many;
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, (lap) => (lap.isFumble ? EMPTY.from + 0.3 : 1), { every: EVERY, seed })) audio.squeak(1);
  },
});

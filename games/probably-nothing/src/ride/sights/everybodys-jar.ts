import { clamp, smoothstep } from "../../engine/math.ts";
import { board, put, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coinJar, JAR, littleCoin } from "./jar.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const oneCoin = (size: number) => new Workbench("one coin").add("gloss", put(littleCoin().scale(size, size, size), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue();

const DROPS = { every: 2.6, lets: 1.1, lands: 1.6 };
/** A jar as tall as whoever puts something in it. There are two of them, and nobody else. */
export const everybodysJar = scene({
  still: 0.9,
  make: async () => {
    const steps = new Workbench("steps to a jar").add("wood", put(board(0.62, 0.32, 0.6, 0.03), -0.64, 0.16, 0.42)).add("wood", put(board(0.6, 0.62, 0.56, 0.03), -0.64, 0.31, 0.02));
    const [{ glass, coins }, stairs, one, next] = await Promise.all([coinJar("EVERYBODY'S JAR"), steps.glue(), oneCoin(1.25), oneCoin(1.25)]);
    return { glass, coins, stairs, one, next };
  },
  pose(stage, { glass, coins, one, next }, time) {
    for (const part of [glass, coins]) lay(part, [0.19, 0, 0], {}, 0.74);
    const part = time % DROPS.every;
    const lifts = smoothstep(0.1, 0.8, part) * (1 - smoothstep(1.5, 2.1, part));
    const falls = clamp((part - DROPS.lets) / (DROPS.lands - DROPS.lets), 0, 1);
    const giver: Person = { x: -0.7, y: 0.62, z: 0.05, size: 1.2, turn: 1.15, lean: -lifts * 0.05, tilt: lifts * 0.1, nods: 0.3, arms: [{ out: 0.2, fore: 0.5 + lifts * 1.35 }, { out: 0.1, fore: 0.5 + lifts * 1.35 }], color: DUCKS.bull };
    stage.person(giver);
    if (falls <= 0) stage.hold(one, giver, 0, { turn: 1.2 }, [-0.03, 0, 0.16]);
    else lay(one, [0.02, 1.42 - falls ** 2 * 0.46, 0.08], { tilt: falls * 3 }, 1);
    one.visible = part < DROPS.lands;
    const waiting: Person = { x: -0.45, z: 1.05, size: 1.05, turn: 1.9, lean: Math.sin(time * 2.4) * 0.04, nods: -0.25, arms: [{ out: 0.1, fore: 1.1 }, { out: 0.1, fore: 1.1 }], color: DUCKS.hodler };
    stage.person(waiting);
    stage.hold(next, waiting, 0, { turn: -0.6 }, [0, 0, 0.1]);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, DROPS.lands, DROPS.every)) audio.pop(1.7, 0.5);
  },
});

const TAKES = { every: 2.4, there: 0.6, holds: 0.9, away: 1.6 };
const HOLE = { turn: 0.55, y: 0.55 };
const LEAKS_FOR = 16;
/** The same jar from behind. It has a hole, and a duck with a sack has noticed. */
export const holeInTheJar = scene({
  still: 1.05,
  looksAt: 0.8,
  make: async () => {
    const bag = new Workbench("sack for coins").add("felt", ball(0.27, 0, 0.22, 0, [1, 0.95, 0.9], 20), "#8b6bc4").add("felt", cutTorus(0.13, 0.05, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.47, 0), "#a98be0").add("gloss", put(littleCoin(), 0, 0, 0, { tilt: 1.1, turn: 0.4 }).translate(0.03, 0.5, 0.03), "#ffc83d");
    const [{ glass, coins }, sack, one] = await Promise.all([coinJar("", HOLE), bag.glue(), oneCoin(1.3)]);
    return { glass, coins, sack, one };
  },
  pose(stage, { glass, coins, sack, one }, time) {
    const [x, size] = [-0.2, 0.92];
    for (const part of [glass, coins]) lay(part, [x, 0, 0], {}, size);
    // What has gone is missing at the top.
    coins.scale.y = size - 0.57 * clamp((time + 2) / LEAKS_FOR, 0, 1);
    const part = time % TAKES.every;
    const near = smoothstep(0, TAKES.there, part) * (1 - smoothstep(TAKES.holds, TAKES.away, part));
    const thief: Person = { x: 0.76 - near * 0.1, z: 0.42, size: 1.25, turn: -1.25 + (1 - near) * 1.1, tilt: near * 0.12, looks: (1 - near) * 0.35, nods: 0.15, arms: [{ fore: 1 + near * 0.5, out: -0.1 }, { fore: 0.6, out: 0.1 }], color: DUCKS.shill };
    stage.person(thief);
    lay(sack, [0.94, 0, 0.98], { turn: 0.3 });
    one.visible = part > TAKES.there && part < TAKES.every - 0.2;
    const hole = [x + Math.sin(HOLE.turn) * (JAR.radius + 0.08) * size, HOLE.y * size + 0.03, Math.cos(HOLE.turn) * (JAR.radius + 0.17) * size] as const;
    const goes = smoothstep(TAKES.holds, TAKES.away + 0.2, part);
    lay(one, [hole[0] + (0.94 - hole[0]) * goes, hole[1] + Math.sin(goes * Math.PI) * 0.35, hole[2] + (0.98 - hole[2]) * goes], { turn: 0.4, tilt: -0.3 });
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, TAKES.there, TAKES.every)) audio.pop(1.3, 0.55);
  },
});

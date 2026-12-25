import { clamp, smoothstep } from "../../engine/math.ts";
import { board, put, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coinJar, JAR, littleCoin } from "./jar.ts";
import { longArm } from "./long-arm.ts";
import { BROWN_WOOD, COATS, HONEY_WOOD, lay, scene } from "./scene.ts";
import { comesRound } from "./sight.ts";

const oneCoin = (size: number) => new Workbench("one coin").add("gloss", put(littleCoin().scale(size, size, size), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue();

const DROPS = { every: 2.6, lets: 1.1, lands: 1.6 };
/** A jar as tall as whoever puts something in it. There are two of them, and nobody else. */
export const everybodysJar = scene({
  still: 0.9,
  make: async () => {
    const steps = new Workbench("steps to a jar").add("wood", put(board(0.62, 0.32, 0.6, 0.03), -0.72, 0.16, 0.42)).add("wood", put(board(0.6, 0.62, 0.56, 0.03), -0.72, 0.31, 0.02));
    const [{ glass, coins }, stairs, one, next] = await Promise.all([coinJar("EVERYBODY'S JAR"), steps.glue(), oneCoin(1.25), oneCoin(1.25)]);
    return { glass, coins, stairs, one, next };
  },
  pose(stage, { glass, coins, one, next }, time) {
    lay(glass, [0.25, 0, 0]);
    lay(coins, [0.25, 0, 0]);
    const part = time % DROPS.every;
    const lifts = smoothstep(0.1, 0.8, part) * (1 - smoothstep(1.5, 2.1, part));
    const falls = clamp((part - DROPS.lets) / (DROPS.lands - DROPS.lets), 0, 1);
    const giver: Person = { x: -0.66, y: 0.62, z: 0.05, size: 1.2, turn: 1.15, lean: -lifts * 0.05, tilt: lifts * 0.1, nods: 0.3, arms: [{ out: 0.2, fore: 0.5 + lifts * 1.35 }, { out: 0.1, fore: 0.5 + lifts * 1.35 }], color: COATS.red, wood: HONEY_WOOD };
    stage.person(giver);
    if (falls <= 0) stage.hold(one, giver, 0, { turn: 1.2 }, [0.1, 0, 0.1]);
    else lay(one, [0.02, 1.5 - falls ** 2 * 0.42, 0.1], { tilt: falls * 3 }, 1);
    one.visible = part < DROPS.lands;
    const waiting: Person = { x: -0.62, z: 1.05, size: 1.05, turn: 1.9, lean: Math.sin(time * 2.4) * 0.04, nods: -0.25, arms: [{ out: 0.1, fore: 1.1 }, { out: 0.1, fore: 1.1 }], color: COATS.teal, wood: BROWN_WOOD };
    stage.person(waiting);
    stage.hold(next, waiting, 1, { turn: -0.6 }, [-0.17, 0.05, 0.1]);
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, DROPS.lands, DROPS.every)) audio.pop(1.7, 0.5);
  },
});

const TAKES = { every: 2.1, there: 0.55, holds: 0.85, away: 1.5 };
const HOLE = { turn: 0.85, y: 0.5 };
const LEAKS_FOR = 16;
/** The same jar from behind. It has a hole, and a hand that has noticed. */
export const holeInTheJar = scene({
  still: 1.05,
  looksAt: 0.8,
  make: async () => {
    const [{ glass, coins }, arm, one] = await Promise.all([coinJar("", HOLE), longArm("#584a72", "#8b6bc4"), oneCoin(1.3)]);
    return { glass, coins, arm, one };
  },
  pose(_stage, { glass, coins, arm, one }, time) {
    const x = -0.32;
    lay(glass, [x, 0, 0]);
    lay(coins, [x, 0, 0]);
    // What has gone is missing at the top.
    coins.scale.y = 1 - 0.62 * clamp((time + 2) / LEAKS_FOR, 0, 1);
    const part = time % TAKES.every;
    const near = smoothstep(0, TAKES.there, part) * (1 - smoothstep(TAKES.holds, TAKES.away, part));
    const turn = -1.75;
    const from = [x + Math.sin(HOLE.turn) * (JAR.radius + 0.08), HOLE.y - 0.03, Math.cos(HOLE.turn) * (JAR.radius + 0.1)] as const;
    const away = (1 - near) * 0.95;
    const at = [from[0] - Math.sin(turn) * away, from[1] + away * 0.12, from[2] - Math.cos(turn) * away] as const;
    lay(arm, [at[0], at[1], at[2]], { turn });
    one.visible = part > TAKES.there && part < TAKES.every - 0.15;
    lay(one, [at[0], at[1] + 0.12, at[2]], { turn: 0.4, tilt: -0.3 });
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, TAKES.there, TAKES.every)) audio.pop(1.3, 0.55);
  },
});

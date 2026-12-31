import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import { board, put, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { coinJar, JAR, littleCoin } from "./jar.ts";
import { type Lap, passes } from "./laps.ts";
import { DUCKS, flies, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";

const oneCoin = (size: number) => new Workbench("one coin").add("gloss", put(littleCoin().scale(size, size, size), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue();

/** Metres that the coin goes up on its way over the rim, and in between the others until it is one of them. */
const [TOSS, SUNK] = [0.42, 0.24];
const IN_THE_HAND = [-0.03, 0, 0.13] as const;
const DROPS = { every: 2.6, lets: 1, lands: 1.5, sinks: 0.14, next: 2.05 };
/** Once in a while it slips off the wing, and the other one just gets hold of it. Then everything after that is so much later. */
const SLIPS = { from: 0.62, caught: 0.86, safe: 1.15, back: 1.5, later: 0.55 };
const landsAt = ({ isFumble }: Pick<Lap, "isFumble">): number => DROPS.lands + (isFumble ? SLIPS.later : 0);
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
    const { part, isFumble } = stage.lap(time, DROPS.every);
    const lands = landsAt({ isFumble });
    const lifts = smoothstep(0.1, 0.8, part) * (1 - smoothstep(lands - 0.1, Math.min(lands + 0.5, DROPS.every - 0.05), part));
    const falls = clamp((part - lands) / (DROPS.lands - DROPS.lets) + 1, 0, 1);
    const slips = isFumble ? clamp((part - SLIPS.from) / (SLIPS.caught - SLIPS.from), 0, 1) : 0;
    const isLow = isFumble ? smoothstep(SLIPS.from - 0.15, SLIPS.caught, part) * (1 - smoothstep(SLIPS.safe, SLIPS.back, part)) : 0;
    const giver: Person = { x: -0.7, y: 0.62, z: 0.05, size: 1.2, turn: 1.15, lean: -lifts * 0.05, tilt: lifts * 0.1, nods: 0.3, arms: [{ out: 0.2, fore: 0.5 + lifts * 1.35 }, { out: 0.1, fore: 0.5 + lifts * 1.35 - isLow * 0.75 }], color: DUCKS.bull };
    stage.person(giver);
    const again = Math.max(DROPS.next, lands + DROPS.sinks);
    const isAway = falls > 0 || part > again || (slips > 0 && slips < 1);
    stage[isAway ? "wasIn" : "hold"](one, giver, slips < 1 || part > again ? 0 : 1, { turn: 1.2 }, IN_THE_HAND);
    if (slips > 0 && slips < 1) {
      const { x, y, z } = one.position;
      stage.wasIn(one, giver, 1, { turn: 1.2 }, IN_THE_HAND);
      one.position.set(lerp(x, one.position.x, slips), lerp(y, one.position.y, slips ** 2), lerp(z, one.position.z, slips));
    }
    one.visible = true;
    if (part > again) stage.fromBehind(one, giver, (part - again) / (DROPS.every - again));
    else if (falls > 0) {
      const sinks = clamp((part - lands) / DROPS.sinks, 0, 1);
      flies(one, falls, [0.12, 0.92, 0.06], { tilt: 1.4 }, TOSS);
      one.position.y -= sinks * SUNK;
      one.visible = sinks < 1;
    }
    const waiting: Person = { x: -0.45, z: 1.05, size: 1.05, turn: 1.9, lean: Math.sin(time * 2.4) * 0.04, nods: -0.25, arms: [{ out: 0.1, fore: 1.1 }, { out: 0.1, fore: 1.1 }], color: DUCKS.hodler };
    stage.person(waiting);
    stage.hold(next, waiting, 0, { turn: -0.6 }, [0, 0, 0.05]);
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, landsAt, { every: DROPS.every, seed })) audio.pop(1.7, 0.5);
  },
});

const TAKES = { every: 2.4, comes: 0.4, there: 0.6, holds: 0.9, away: 1.6, sinks: 0.2 };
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
    const { part } = stage.lap(time, TAKES.every);
    const near = smoothstep(0, TAKES.there, part) * (1 - smoothstep(TAKES.holds, TAKES.away, part));
    const thief: Person = { x: 0.76 - near * 0.1, z: 0.42, size: 1.25, turn: -1.25 + (1 - near) * 1.1, tilt: near * 0.12, looks: (1 - near) * 0.35, nods: 0.15, arms: [{ fore: 1 + near * 0.5, out: -0.1 }, { fore: 0.6, out: 0.1 }], color: DUCKS.shill };
    stage.person(thief);
    lay(sack, [0.94, 0, 0.98], { turn: 0.3 });
    // Out from behind the hole, and in between the others in the sack.
    const comes = smoothstep(TAKES.comes, TAKES.there, part);
    const goes = smoothstep(TAKES.holds, TAKES.away + 0.2, part);
    const sinks = clamp((part - TAKES.away - 0.2) / TAKES.sinks, 0, 1);
    const out = (JAR.radius - 0.08 + comes * 0.25) * size;
    const hole = [x + Math.sin(HOLE.turn) * out, HOLE.y * size + 0.03, Math.cos(HOLE.turn) * out] as const;
    one.visible = comes > 0 && sinks < 1;
    lay(one, [hole[0] + (0.94 - hole[0]) * goes, hole[1] + Math.sin(goes * Math.PI) * 0.35 - sinks * 0.36, hole[2] + (0.98 - hole[2]) * goes + Math.sin(goes * Math.PI) * 0.07], { turn: 0.4, tilt: -0.3 });
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, TAKES.there, { every: TAKES.every, seed })) audio.pop(1.3, 0.55);
  },
});

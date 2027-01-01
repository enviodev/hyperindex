import type * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { board, cutOut, PAINT, put, roundedShape, turned, Workbench } from "../../world/workshop.ts";
import { counter, HATCH } from "./counter.ts";
import type { Person } from "../rooms/people.ts";
import { type Lap, passes } from "./laps.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { cutTorus, sittingCat } from "./shapes.ts";
import { sway } from "./sight.ts";

const CAT = 1.45;
const POST = { wall: "#8fd0bd", trim: "#e2604e", sign: "SEND MONEY" } as const;
/** Everything that whoever came on business has with them. */
function briefcase(): Promise<THREE.Group> {
  const bench = new Workbench("briefcase").add("gloss", put(board(0.13, 0.27, 0.38, 0.03), 0, -0.17, 0), "#a86f45").add("gloss", put(board(0.14, 0.05, 0.39, 0.012), 0, -0.13, 0), "#8a5636");
  return bench.add("gloss", cutTorus(0.06, 0.016, Math.PI).rotateY(Math.PI / 2).translate(0, -0.03, 0), "#8a5636").add("gloss", put(board(0.15, 0.05, 0.05, 0.01), 0, -0.13, 0), "#ffc83d").glue();
}
const watch = (): Promise<THREE.Group> => new Workbench("watch").add("gloss", put(turned(0.075, 0.075, 0.03, 20, 0.008), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffffff").add("gloss", cutTorus(0.075, 0.018, Math.PI * 2), "#ffc83d").add("gloss", put(board(0.012, 0.05, 0.01, 0.003), 0, 0.02, 0.02), "#4a3a6a").add("gloss", put(board(0.04, 0.012, 0.01, 0.003), 0.015, 0, 0.02), "#4a3a6a").glue();
/** A coat of a colour that no cat has. */
const SERIOUS = { size: 1.42, color: DUCKS.coldStorage };

/** The one behind looks up at whoever it waits for. Now and then it looks at the wrong one first, and both of them wait. */
const LOOKS_UP = { every: 3, from: 0.4, to: 1.9, wrong: [0.35, 1.05] } as const;
function looksUp({ part, isFumble }: Lap): number {
  const { from, to, wrong } = LOOKS_UP;
  const usually = 0.6 * smoothstep(from, from + 0.4, part) * (1 - smoothstep(to, to + 0.4, part));
  const at = isFumble ? smoothstep(wrong[0], wrong[0] + 0.25, part) * (1 - smoothstep(wrong[1], wrong[1] + 0.2, part)) : 0;
  return usually * (1 - at) - 0.9 * at;
}
const LOOKS_AT = { every: 3.6, up: 0.5, down: 2.4 };
/** Whoever sells stamps serves a cat. Then comes a cat, then somebody who has to send some money, and then a cat. */
export const queueOfCats = scene({
  still: 1.4,
  make: async () => {
    const cats = () => sittingCat();
    const [post, first, firstHead, last, lastHead, bag, clock] = await Promise.all([counter(POST), cats().body, cats().head, cats().body, cats().head, briefcase(), watch()]);
    return { post, first, firstHead, last, lastHead, bag, clock };
  },
  pose(stage, { post, first, firstHead, last, lastHead, bag, clock }, time) {
    lay(post, [-0.1, 0, -1.15]);
    const cat = (body: THREE.Object3D, head: THREE.Object3D, x: number, y: number, z: number, turn: number, looks: number) => {
      const breath = sway(time + x * 3, 2.8);
      lay(body, [x, y, z], { turn }, CAT);
      body.scale.y = CAT * (1 + breath * 0.04);
      lay(head, [x, y + (0.31 + breath * 0.012) * CAT, z], { turn: turn + looks, lean: Math.sin(time * 0.9 + x) * 0.08 }, CAT);
    };
    // One sits in the hatch, and is being served.
    cat(first, firstHead, 0.01, HATCH.hole.bottom + 0.01, -0.85, -0.3, 0.35 * Math.sin(time * 0.8));
    cat(last, lastHead, 0.42, 0, 0.62, -0.5, looksUp(stage.lap(time, LOOKS_UP.every)));
    const { part } = stage.lap(time, LOOKS_AT.every);
    const up = smoothstep(0, LOOKS_AT.up, part) * (1 - smoothstep(LOOKS_AT.down, LOOKS_AT.down + 0.5, part));
    const sender: Person = { ...SERIOUS, x: -0.38, z: 0.1, turn: 0.3, looks: -0.3 * up, nods: up * 0.42, arms: [{ out: 0.35 - 0.7 * up, fore: 1.5 * up }, { out: 0.12, fore: 0 }] };
    stage.person(sender);
    stage.hold(bag, sender, 1, {}, [0.03, 0, 0]);
    stage.hold(clock, sender, 0, { tilt: -0.7 }, [-0.05 + up * 0.05, 0, 0.035 + up * 0.045]);
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, 0.6, { every: LOOKS_AT.every, seed })) audio.tock(2);
  },
});

/** Later. There is a cat, but no queue, and whoever was cross about it has got to like it, and has a cap to say so. Somebody has drawn a second window on the wall. */
export const secondWindow = scene({
  still: 1,
  make: async () => {
    const chalk = new Workbench("a window in chalk");
    const line = (width: number, high: number, x: number, y: number) => chalk.add("matt", cutOut(ring(width, high), 0.012, 0.002).translate(x, y, 0), "#fffdf4");
    chalk.add("felt", put(board(1.25, 1.95, 0.08, 0.04), 0, 0.98, -0.05), "#4d6f66").add("wood", put(board(1.33, 0.07, 0.12, 0.02), 0, 0.03, -0.04));
    line(0.86, 0.6, 0, 1.18);
    line(1.02, 0.1, 0, 0.8);
    for (let i = 0; i < 5; i++) line(0.17, 0.3, -0.38 + i * 0.19, 1.67);
    const [post, wall, body, head, bag] = await Promise.all([counter(POST), chalk.glue(), sittingCat().body, sittingCat().head, briefcase()]);
    return { post, wall, body, head, bag };
  },
  pose(stage, { post, wall, body, head, bag }, time) {
    lay(post, [0.09, 0, -0.5]);
    lay(wall, [-0.6, 0, -1.7], { turn: 0.15 });
    const strokes = Math.sin(time * 2.2);
    const breath = sway(time, 3);
    lay(body, [0.28, HATCH.hole.bottom + 0.01, -0.05], { turn: -0.5 }, CAT * 0.92);
    lay(head, [0.28, HATCH.hole.bottom + (0.29 + breath * 0.012) * CAT * 0.92, -0.05], { turn: -0.55, lean: 0.16 + strokes * 0.05, tilt: 0.12 }, CAT * 0.92);
    const sender: Person = { ...SERIOUS, x: -0.38, z: 0.4, turn: 1.1, looks: -0.25, nods: -0.08, arms: [{ out: 0.05, fore: 1.95 + strokes * 0.14 }, { out: 0.1, fore: 0 }] };
    stage.person(sender);
    lay(bag, [-0.2, 0.4, 1.15], { turn: 0.5 }, 1.3);
  },
});
/** An outline, as wide as chalk. */
function ring(width: number, high: number): THREE.Shape {
  const shape = roundedShape(width, high, 0.03);
  shape.holes.push(roundedShape(width - 0.05, high - 0.05, 0.02) as THREE.Path);
  return shape;
}

const SMILES = 3.2;
/** When there were two of them. */
export const twoCats = scene({
  still: 0.8,
  looksAt: 0.7,
  make: async () => {
    const basket = new Workbench("basket").add("wood", put(turned(0.62, 0.5, 0.26, 32, 0.04), 0, 0.45, 0)).add("felt", put(turned(0.56, 0.56, 0.05, 32, 0.02), 0, 0.57, 0), "#ffd3dc").add("wood", cutTorus(0.6, 0.05, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.58, 0));
    basket.add("felt", put(turned(0.5, 0.56, 0.32, 30, 0.05), 0, 0.16, 0), PAINT.teal);
    const cats = () => sittingCat();
    const [bed, one, oneHead, two, twoHead] = await Promise.all([basket.glue(), cats().body, cats().head, cats().body, cats().head]);
    return { bed, one, oneHead, two, twoHead };
  },
  pose(stage, { bed, one, oneHead, two, twoHead }, time) {
    lay(bed, [0.38, 0, 0.36], {}, 0.9);
    const tilt = Math.sin((time / SMILES) * Math.PI * 2);
    for (const [body, head, x, turn, way] of [[one, oneHead, 0.16, 0.2, 1], [two, twoHead, 0.65, -0.35, -1]] as const) {
      lay(body, [x, 0.54, 0.36], { turn }, 1.12);
      // They put their heads together.
      lay(head, [x + way * 0.02 * tilt, 0.54 + 0.31 * 1.12, 0.36], { turn, lean: -way * (0.1 + 0.1 * tilt) }, 1.12);
    }
    const glad = Math.abs(Math.sin(time * 2)) * 0.03;
    stage.person({ x: -0.52, y: glad, z: 0, size: 1.4, turn: 0.75, tilt: 0.1, nods: 0.15, lean: -tilt * 0.04, arms: [{ out: 0.25, fore: 1.2 }, { out: 0.25, fore: 1.2 }], color: DUCKS.whale });
  },
});

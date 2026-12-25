import { clamp, smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { littleCoin } from "./jar.ts";
import { BROWN_WOOD, COATS, CREAM_WOOD, HONEY_WOOD, lay, scene } from "./scene.ts";
import { cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";

const BOX = { wide: 1.25, high: 1.55, deep: 0.5, shelves: [0.08, 0.58, 1.06] };
/** Open at the front, with a board on top that says what it is for. `rows` of coins are in it. */
async function cupboard(rows: number) {
  const bench = new Workbench(`cupboard ${rows}`).add("gloss", put(board(BOX.wide, BOX.high, 0.05, 0.02), 0, BOX.high / 2, -BOX.deep / 2), "#3f7f96");
  for (const side of [-1, 1]) {
    bench.add("gloss", put(board(0.07, BOX.high, BOX.deep, 0.02), (side * BOX.wide) / 2, BOX.high / 2, 0), "#5fa3b8");
    // Its doors stand open, so that everybody can see in.
    bench.add("gloss", put(board(0.5, BOX.high - 0.1, 0.05, 0.02), side * 0.25, 0, 0).rotateY(-side * 1.15).translate((side * BOX.wide) / 2, BOX.high / 2, BOX.deep / 2), "#7cbccd");
  }
  for (const y of [...BOX.shelves, BOX.high]) bench.add("gloss", put(board(BOX.wide, 0.06, BOX.deep, 0.02), 0, y - 0.03, 0), "#5fa3b8");
  for (let row = 0; row < rows; row++) {
    const y = BOX.shelves[row]!;
    for (let pile = 0; pile < 4; pile++) for (let i = 0; i < 6 - ((pile + row) % 3); i++) bench.add("gloss", put(littleCoin(), -0.42 + pile * 0.28 + Math.sin(i * 3) * 0.01, y + 0.025 + i * 0.046, 0.06), i % 2 ? "#ffdc74" : "#ffc83d");
  }
  const group = await bench.glue();
  const sign = new Label([{ text: "TO GIVE BACK", size: 150 }], BOX.wide + 0.1, 0.3, { background: "#fff6df", ink: "#2f6f87", border: "#5fa3b8" }, 0.25).mesh;
  sign.position.set(0, BOX.high + 0.2, 0.05);
  return group.add(sign);
}
const oneCoin = () => new Workbench("coin to give back").add("gloss", put(littleCoin(), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue();

const WALKS = { every: 5, there: 1.9, tips: 2.4, tipped: 3.2 };
/** Strangers got the rest out before the robber did. She carries it to where it can be fetched. */
export const forSafekeeping = scene({
  still: 1.2,
  make: async () => {
    const pail = new Workbench("bucket of coins").add("gloss", put(turned(0.2, 0.15, 0.28, 24, 0.02), 0, 0, 0), "#dfe6ee").add("gloss", cutTorus(0.2, 0.02, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.14, 0), "#ffffff").add("gloss", cutTorus(0.19, 0.014, Math.PI).translate(0, 0.14, 0), "#4a3a6a");
    for (let i = 0; i < 7; i++) pail.add("gloss", put(littleCoin(), 0, 0, 0, { tilt: Math.sin(i) * 0.5, lean: Math.cos(i * 2) * 0.5 }).translate(Math.sin(i * 2.4) * 0.09, 0.17 + (i % 3) * 0.02, Math.cos(i * 2.4) * 0.09), "#ffc83d");
    const [box, bucket] = await Promise.all([cupboard(2), pail.glue()]);
    return { box, bucket };
  },
  pose(stage, { box, bucket }, time) {
    lay(box, [0.36, 0, -0.35], { turn: -0.1 });
    const part = time % WALKS.every;
    const walks = clamp(part / WALKS.there, 0, 1);
    const goes = part < WALKS.there ? Math.abs(Math.sin(part * 8)) : 0;
    const tips = smoothstep(WALKS.there, WALKS.tips, part) * (1 - smoothstep(WALKS.tipped, WALKS.tipped + 0.5, part));
    const away = smoothstep(4.4, 5, part);
    const she: Person = { x: -0.62 + walks * 0.5 - away * 0.5, y: goes * 0.05, z: 1.05 - walks * 0.35 + away * 0.35, size: 1.3, turn: 2.2 - away * 0.4, lean: part < WALKS.there ? Math.sin(part * 8) * 0.06 : 0, arms: [{ out: 0.1, fore: 1 + tips * 0.5 }, { out: 0.1, fore: 1 + tips * 0.5 }], color: COATS.pink, wood: CREAM_WOOD };
    stage.person(she);
    stage.pin(bucket, she, [0, 0.4 + tips * 0.12, 0.34], { tilt: tips * 0.9 });
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, WALKS.tips, WALKS.every)) audio.plate();
  },
});

const GIVES = { every: 3.6, out: 0.9, there: 1.5 };
/** The same cupboard, nearly empty. Everybody holds up a plate, and gets something on it. */
export const givenBack = scene({
  still: 1.8,
  make: async () => {
    const plate = () => new Workbench("plate for coins").add("gloss", put(turned(0.17, 0.1, 0.035, 24, 0.012), 0, 0, 0), "#ffffff").glue();
    const [box, first, second, one] = await Promise.all([cupboard(1), plate(), plate(), oneCoin()]);
    return { box, first, second, one };
  },
  pose(stage, { box, first, second, one }, time) {
    lay(box, [0.36, 0, -0.45], { turn: -0.1 });
    const part = time % GIVES.every;
    const gives = smoothstep(0.2, GIVES.out, part) * (1 - smoothstep(1.9, 2.5, part));
    stage.person({ x: 0.52, z: 0.12, size: 1.25, turn: -0.65, tilt: gives * 0.08, nods: 0.15, arms: [{ out: 0.1, fore: 0.4 + gives * 1 }, { out: 0.1, fore: 0.4 }], color: COATS.pink, wood: CREAM_WOOD });
    for (const [plate, x, z, color, wood, i] of [[first, -0.48, 0.62, COATS.red, HONEY_WOOD, 0], [second, 0.42, 1.12, COATS.teal, BROWN_WOOD, 1]] as const) {
      const glad = i ? 0 : Math.abs(Math.sin(clamp(part - GIVES.there, 0, 1.2) * Math.PI * 2.5)) * 0.06;
      const one_: Person = { x, y: glad, z, size: 1.08, turn: i ? 2.7 : 1.75, nods: -0.15, arms: [{ out: -0.1, fore: 1.25 }, { out: -0.1, fore: 1.25 }], color, wood };
      stage.person(one_);
      stage.pin(plate, one_, [0, 0.46, 0.33]);
    }
    const flies = smoothstep(GIVES.out, GIVES.there, part);
    one.visible = part > 0.3;
    lay(one, [0.32 - flies * 0.46, 0.62 + Math.sin(flies * Math.PI) * 0.22 - flies * 0.03, 0.5 + flies * 0.06], { turn: 0.3, tilt: -flies * 1.5 }, 0.9 * smoothstep(0.3, 0.5, part) * (1 - smoothstep(3.3, 3.6, part)));
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, GIVES.there, GIVES.every)) audio.pop(1.6, 0.45);
  },
});

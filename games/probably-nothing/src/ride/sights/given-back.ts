import { clamp, smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { littleCoin } from "./jar.ts";
import { passes } from "./laps.ts";
import { DUCKS, flies, lay, scene } from "./scene.ts";
import { cutTorus } from "./shapes.ts";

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
  const sign = new Label([{ text: "TO GIVE", size: 215 }, { text: "BACK", size: 215 }], 1.02, 0.48, { background: "#fff6df", ink: "#2f6f87", border: "#5fa3b8" }, 0.25).mesh;
  sign.position.set(0, BOX.high + 0.28, 0.05);
  return group.add(sign);
}
const oneCoin = () => new Workbench("coin to give back").add("gloss", put(littleCoin(), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue();

const WALKS = { every: 5, there: 1.9, tips: 2.4, tipped: 3.2, back: 3.75 };
/** Where the bucket is hugged, on its own sides and a little behind its middle. */
const HUGGED = { aside: 0.165, behind: 0.158, over: 0.06 };
/** Strangers got the rest out before the robber did. The white duck carries it to where it can be fetched. */
export const forSafekeeping = scene({
  still: 1.2,
  make: async () => {
    const pail = new Workbench("bucket of coins").add("gloss", put(turned(0.2, 0.15, 0.28, 24, 0.02), 0, 0, 0), "#dfe6ee").add("gloss", cutTorus(0.2, 0.02, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.14, 0), "#ffffff").add("gloss", cutTorus(0.19, 0.014, Math.PI).translate(0, 0.14, 0), "#4a3a6a");
    for (let i = 0; i < 7; i++) pail.add("gloss", put(littleCoin(), 0, 0, 0, { tilt: Math.sin(i) * 0.5, lean: Math.cos(i * 2) * 0.5 }).translate(Math.sin(i * 2.4) * 0.09, 0.17 + (i % 3) * 0.02, Math.cos(i * 2.4) * 0.09), "#ffc83d");
    const [box, bucket] = await Promise.all([cupboard(2), pail.glue()]);
    return { box, bucket };
  },
  pose(stage, { box, bucket }, time) {
    lay(box, [0.18, 0, -0.35], { turn: -0.1 });
    const { part } = stage.lap(time, WALKS.every);
    const isBack = clamp((part - WALKS.back) / (WALKS.every - WALKS.back), 0, 1);
    const walks = clamp(part / WALKS.there, 0, 1) - isBack;
    // The last of its steps ends where it stands still.
    const paces = part < WALKS.there ? (part / WALKS.there) * 5 : isBack * 3;
    const tips = smoothstep(WALKS.there, WALKS.tips, part) * (1 - smoothstep(WALKS.tipped, WALKS.tipped + 0.5, part));
    const tilt = tips * 0.6;
    const wings = [0.42 + tips * 0.02, 0.332] as const;
    const at = [0, wings[0] - HUGGED.over, wings[1] + HUGGED.behind + tips * 0.02] as const;
    const rescuer: Person = { x: -0.39 + walks * 0.34, y: Math.max(0, Math.abs(Math.sin(paces * Math.PI)) - 0.5) * 0.08, z: 0.85 - walks * 0.15, size: 1.3, turn: 2.2, lean: Math.sin(paces * Math.PI) * 0.06, arms: [{ to: [-HUGGED.aside, ...wings] }, { to: [HUGGED.aside, ...wings] }], color: DUCKS.dog };
    stage.person(rescuer);
    stage.pin(bucket, rescuer, at, { tilt });
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, WALKS.tips, { every: WALKS.every, seed })) audio.plate();
  },
});

const GIVES = { every: 3.6, takes: 0.25, has: 0.7, out: 0.9, there: 1.5, keeps: 3.1 };
const ON_THE_PLATE = [0, 0.422, 0.47] as const;
/** The same cupboard, nearly empty, and the same white duck. Whoever holds up a plate gets something on it. */
export const givenBack = scene({
  still: 1.8,
  make: async () => {
    const [box, plate, one] = await Promise.all([cupboard(1), new Workbench("plate for coins").add("gloss", put(turned(0.17, 0.1, 0.035, 24, 0.012), 0, 0, 0), "#ffffff").glue(), oneCoin()]);
    return { box, plate, one };
  },
  pose(stage, { box, plate, one }, time) {
    lay(box, [0.12, 0, -0.62], { turn: -0.1 });
    const { part } = stage.lap(time, GIVES.every);
    const gives = smoothstep(0.2, GIVES.out, part) * (1 - smoothstep(1.9, 2.5, part));
    const giver: Person = { x: 0.44, z: 0.2, size: 1.25, turn: -0.65, tilt: gives * 0.08, nods: 0.15, arms: [{ out: 0.1, fore: 0.4 + gives * 1 }, { out: 0.1, fore: 0.4 }], color: DUCKS.dog };
    stage.person(giver);
    const glad = Math.max(0, Math.abs(Math.sin(clamp(part - GIVES.there, 0, 1.2) * Math.PI * 2.5)) - 0.5) * 0.1;
    const they: Person = { x: -0.48, y: glad, z: 0.62, size: 1.08, turn: 1.75, nods: -0.15, arms: [{ out: -0.1, fore: 1.25 }, { out: -0.1, fore: 1.25 }], color: DUCKS.hodler };
    stage.person(they);
    stage.pin(plate, they, [0, 0.4, 0.47]);
    if (part < GIVES.there) {
      stage.pin(one, they, ON_THE_PLATE, { tilt: -1.5 });
      const [there, lies] = [one.position.toArray(), one.quaternion.clone()];
      stage.wasIn(one, giver, 0, { tilt: 0.3 }, [0, -0.01, 0.045]);
      one.visible = true;
      if (part < GIVES.has) stage.fromBehind(one, giver, (part - GIVES.takes) / (GIVES.has - GIVES.takes));
      else flies(one, smoothstep(GIVES.out, GIVES.there, part), there, lies, 0.22);
    } else {
      stage.pin(one, they, ON_THE_PLATE, { tilt: -1.5 });
      stage.fromBehind(one, they, 1 - (part - GIVES.keeps) / (GIVES.every - GIVES.keeps));
    }
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, GIVES.there, { every: GIVES.every, seed })) audio.pop(1.6, 0.45);
  },
});

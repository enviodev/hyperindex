import * as THREE from "three";
import { clamp, smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person } from "../rooms/people.ts";
import { glowing, shine } from "./glow.ts";
import { COATS, CREAM_WOOD, lay, PALE_WOOD, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound, sway } from "./sight.ts";

const TABLE = 0.56;
/** Behind the yellow door: a corner with a table, a window and one lamp. Her savings stand on the table. */
async function kitchen() {
  const room = new Workbench("kitchen behind the yellow door");
  room.add("felt", put(board(2, 2.1, 0.08, 0.03), 0, 1.05, -0.62), "#8fb8cf").add("gloss", put(board(2.04, 0.1, 0.12, 0.03), 0, 0.05, -0.6), "#fff6e8");
  // The way in, ajar.
  room.add("gloss", put(board(0.56, 1.36, 0.06, 0.025), -0.68, 0.7, -0.55), "#ffc62e").add("gloss", put(board(0.4, 0.44, 0.03, 0.015), -0.68, 0.98, -0.52), "#ffdb70").add("gloss", put(board(0.4, 0.44, 0.03, 0.015), -0.68, 0.42, -0.52), "#ffdb70").add("gloss", ball(0.035, -0.47, 0.7, -0.5), "#a86f45");
  const window = { x: 0.42, y: 1.42, wide: 0.62, high: 0.52 };
  for (const side of [-1, 1]) room.add("gloss", put(board(0.06, window.high + 0.1, 0.07, 0.02), window.x + side * window.wide * 0.52, window.y, -0.56), "#fff6e8").add("gloss", put(board(window.wide + 0.1, 0.06, 0.07, 0.02), window.x, window.y + side * window.high * 0.52, -0.56), "#fff6e8");
  room.add("gloss", put(board(0.04, window.high, 0.05, 0.01), window.x, window.y, -0.555), "#fff6e8");
  room.add("wood", put(board(1.35, 0.06, 0.66, 0.025), 0.12, TABLE - 0.03, 0.25));
  for (const x of [-0.45, 0.69]) for (const z of [0, 0.5]) room.add("wood", put(turned(0.04, 0.032, TABLE - 0.06, 12, 0.01), x, (TABLE - 0.06) / 2, z));
  const jar = new Workbench("jar for a roof");
  for (let i = 0; i < 7; i++) jar.add("gloss", put(turned(0.085, 0.085, 0.03, 16, 0.008), 0, 0.03 + i * 0.033, 0, { lean: Math.sin(i * 2) * 0.12 }), i % 2 ? "#dfe6ee" : "#ffc83d");
  jar.add("gloss", cutTorus(0.13, 0.02, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.38, 0), "#e8fbff").add("gloss", cutTorus(0.14, 0.014, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.02, 0), "#e8fbff");
  for (const turn of [-0.9, 2.2]) jar.add("gloss", put(turned(0.012, 0.012, 0.3, 8, 0.004), Math.sin(turn) * 0.145, 0.2, Math.cos(turn) * 0.145), "#ffffff");
  const lamp = new Workbench("kitchen lamp").add("gloss", put(turned(0.012, 0.012, 0.6, 8, 0.003), 0, 0.4, 0), "#4a3a6a").add("gloss", put(turned(0.07, 0.24, 0.17, 24, 0.015), 0, 0.06, 0), "#e2604e");
  // Two sheets that lean on each other, and what is said to stay a dollar stands on them.
  const dollar = new Workbench("paper dollar").add("paper", put(board(0.68, 0.36, 0.02, 0.008), 0, 0.18, 0), "#a9d6a0");
  const stand = (side: number) => new Workbench(`paper stand ${side}`).add("paper", put(board(0.3, 0.3, 0.014, 0.005), 0, 0.15, 0), "#fffaf0").glue();
  const note = new Label([{ text: "1 DOLLAR", size: 128 }], 0.62, 0.3, { background: "#c4e6b9", ink: "#2f6b45", border: "#4f9a68" }, 0.2).mesh;
  note.position.set(0, 0.18, 0.012);
  const label = new Label([{ text: "ROOF", size: 74 }], 0.2, 0.1, { background: "#fff6df", ink: "#4a3a6a", border: "#d9793f" }, 0.2).mesh;
  label.position.set(0, 0.17, 0.15);
  const [walls, pot, shade, front, back, paper] = await Promise.all([room.glue(), jar.glue(), lamp.glue(), stand(1), stand(-1), dollar.glue()]);
  pot.add(label);
  paper.add(note);
  return { walls, pot, shade, front, back, paper, sky: glowing(new THREE.PlaneGeometry(window.wide, window.high).translate(window.x, window.y, -0.575), "#ffffff"), bulb: glowing(ball(0.075, 0, -0.02, 0), "#ffe7a8") };
}
type Kitchen = Awaited<ReturnType<typeof kitchen>>;
/** `folds` is how much has become of what the dollar stands on, 0 to 1. */
function layKitchen({ walls, pot, shade, front, back, paper, bulb }: Kitchen, folds: number): void {
  lay(walls, [0, 0, 0]);
  lay(pot, [-0.36, TABLE, 0.36], {}, 1.05);
  for (const part of [shade, bulb]) lay(part, [0.1, 1.78, 0.15]);
  const spread = 0.42 + folds * 1.05;
  const top = 0.3 * Math.cos(spread);
  // Its top edge sinks, and the feet of both sheets slide apart.
  lay(front, [0.42, TABLE + 0.01, 0.17 + 0.3 * Math.sin(spread)], { tilt: -spread });
  lay(back, [0.42, TABLE + 0.01, 0.17 - 0.3 * Math.sin(spread)], { tilt: spread });
  lay(paper, [0.42 - folds * 0.04, TABLE + top + 0.02, 0.17 + folds * 0.3], { tilt: folds * 1.42, lean: folds * 0.1 });
}
const HER = { size: 1.4, color: COATS.teal, wood: CREAM_WOOD };
const SAVES = { every: 3, lets: 1.3, lands: 1.65 };
/** A coin for the roof, and a dollar that is said to stay one. */
export const forTheRoof = scene({
  still: 1,
  make: async () => ({ ...(await kitchen()), coin: await new Workbench("a coin for the roof").add("gloss", put(turned(0.09, 0.09, 0.03, 18, 0.008), 0, 0, 0, { tilt: Math.PI / 2 }), "#ffc83d").glue() }),
  pose(stage, parts, time) {
    layKitchen(parts, 0);
    parts.sky.material.color.set("#a8dcf5");
    parts.sky.material.emissive.set("#a8dcf5");
    shine(parts.sky, 0.6);
    shine(parts.bulb, 0.5);
    const part = time % SAVES.every;
    const over = smoothstep(0.3, 1, part) * (1 - smoothstep(1.8, 2.4, part));
    const falls = clamp((part - SAVES.lets) / (SAVES.lands - SAVES.lets), 0, 1);
    const she: Person = { ...HER, x: -0.05, z: -0.25, turn: -0.1, nods: 0.2, looks: -0.35 * over, arms: [{ out: 0.35 + over * 0.55, fore: 0.7 + over * 0.7 }, { out: 0.1, fore: 0.8 }] };
    stage.person(she);
    if (falls <= 0) stage.hold(parts.coin, she, 0, {}, [-0.02, -0.03, 0.05]);
    else lay(parts.coin, [-0.36, TABLE + 0.55 - falls ** 2 * 0.24, 0.36], { tilt: falls * 2 }, 1.2);
    parts.coin.visible = part < SAVES.lands;
  },
  sounds(audio, before, time) {
    if (comesRound(before, time, SAVES.lands, SAVES.every)) audio.pop(1.6, 0.35);
  },
});

const FOLDS = { from: 1.6, to: 7 };
/** The same kitchen at night. The paper folds, slowly, and she sits there. */
export const theFold = scene({
  still: 5,
  pace: 0.38,
  make: async () => {
    const screen = new Workbench("a screen at night").add("gloss", put(board(0.5, 0.36, 0.05, 0.03), 0, 0.3, 0), "#5a5480").add("gloss", put(turned(0.1, 0.13, 0.1, 16, 0.03), 0, 0.06, -0.02), "#5a5480");
    return { ...(await kitchen()), screen: await screen.glue(), light: glowing(new THREE.PlaneGeometry(0.43, 0.29).rotateY(Math.PI).translate(0, 0.3, -0.03), "#bcdcff") };
  },
  pose(stage, parts, time) {
    layKitchen(parts, smoothstep(FOLDS.from, FOLDS.to, time));
    parts.sky.material.color.set("#39406e");
    parts.sky.material.emissive.set("#39406e");
    shine(parts.sky, 0.5);
    shine(parts.bulb, 1.5);
    for (const part of [parts.screen, parts.light]) lay(part, [-0.02, TABLE, 0.36], { turn: 0.55 }, 0.9);
    shine(parts.light, 1.4);
    // She breathes. That is all.
    stage.person({ ...HER, x: -0.08, z: -0.25, turn: 0.1, nods: 0.26, y: sway(time, 4) * 0.012, tilt: 0.05, arms: [{ out: -0.15, fore: 0.55 }, { out: -0.15, fore: 0.55 }] });
  },
});

const WINDOW = { wide: 0.76, high: 0.78, y: 1.16, x: 0.5 };
const ASKS = { every: 5.2 };
/** Two windows, late. One holds up a cup, and so does the other. */
export const twoWindows = scene({
  still: 2.6,
  looksAt: 1.1,
  make: async () => {
    const wall = new Workbench("a wall with two windows");
    const front = new THREE.Shape().moveTo(-1.02, 0).lineTo(1.02, 0).lineTo(1.02, 2.1).lineTo(-1.02, 2.1).closePath() as THREE.Shape;
    for (const side of [-1, 1]) {
      const [x, y] = [side * WINDOW.x, WINDOW.y];
      const [w, h] = [WINDOW.wide / 2, WINDOW.high / 2];
      front.holes.push(new THREE.Path().moveTo(x - w, y - h).lineTo(x - w, y + h).lineTo(x + w, y + h).lineTo(x + w, y - h).closePath() as THREE.Path);
      wall.add("gloss", put(board(WINDOW.wide + 0.16, 0.07, 0.2, 0.02), x, y - h - 0.02, 0.06), "#fff6e8").add("gloss", put(board(WINDOW.wide + 0.1, 0.06, 0.09, 0.02), x, y + h, 0.03), "#fff6e8");
      for (const edge of [-1, 1]) wall.add("gloss", put(board(0.06, WINDOW.high, 0.09, 0.02), x + edge * w, y, 0.03), "#fff6e8").add("felt", put(board(0.16, WINDOW.high - 0.04, 0.05, 0.02), x + edge * (w - 0.08), y, -0.03), side < 0 ? "#f2a9a0" : "#ffd98a");
    }
    wall.add("felt", new THREE.ExtrudeGeometry(front, { depth: 0.1, bevelEnabled: false }).translate(0, 0, -0.1), "#6675ad").add("felt", put(board(2.16, 0.12, 0.3, 0.04), 0, 2.14, 0), "#e2705c");
    const cup = (color: string) => new Workbench(`cup ${color}`).add("gloss", put(turned(0.085, 0.07, 0.15, 18, 0.02), 0, 0, 0), color).add("gloss", cutTorus(0.05, 0.016, Math.PI * 2).translate(0.1, 0, 0), color).glue();
    const [house, left, right] = await Promise.all([wall.glue(), cup("#e2604e"), cup("#ffc62e")]);
    return { house, left, right, rooms: glowing(new THREE.PlaneGeometry(1.95, 0.9).translate(0, WINDOW.y, -0.75), "#ffcf87") };
  },
  pose(stage, { house, left, right, rooms }, time) {
    lay(house, [0, 0, 0]);
    lay(rooms, [0, 0, 0]);
    shine(rooms, 0.85);
    const part = time % ASKS.every;
    for (const [cup, side, from, color, wood] of [[left, -1, 0.4, COATS.teal, CREAM_WOOD], [right, 1, 1.6, COATS.lilac, PALE_WOOD]] as const) {
      const up = smoothstep(from, from + 0.7, part) * (1 - smoothstep(3.9, 4.6, part));
      const hand = side < 0 ? 1 : 0;
      const raised = { out: 0.15 + up * 0.25, fore: 0.9 + up * 1.35 };
      const one: Person = { x: side * WINDOW.x, y: 0.42, z: -0.3, size: 1.1, turn: -side * 0.3 * up, looks: -side * 0.45 * up, nods: 0.3 * (1 - up), arms: hand ? [{ out: 0.1, fore: 0.7 }, raised] : [raised, { out: 0.1, fore: 0.7 }], color, wood };
      stage.person(one);
      stage.hold(cup, one, hand, {}, [0, 0.06, 0.05]);
    }
  },
});

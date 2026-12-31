import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { type Person } from "../rooms/people.ts";
import { glowing, shine } from "./glow.ts";
import { passes } from "./laps.ts";
import { type At, DUCKS, flies, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { sway } from "./sight.ts";

const TABLE = 0.56;
/** Behind whoever sits there, with room for a tail. */
const WALL = -1.1;
/** Of the lamp, up to the roof of the hall. */
const CORD = 1.45;
/** Behind the yellow door: a corner with a table, a window and one lamp. The savings stand on the table. */
async function kitchen() {
  const room = new Workbench("kitchen behind the yellow door");
  room.add("felt", put(board(2, 2.1, 0.08, 0.03), 0, 1.05, WALL), "#8fb8cf").add("gloss", put(board(2.04, 0.1, 0.12, 0.03), 0, 0.05, WALL + 0.02), "#fff6e8");
  // The way in, ajar.
  room.add("gloss", put(board(0.56, 1.36, 0.06, 0.025), -0.68, 0.7, WALL + 0.07), "#ffc62e").add("gloss", put(board(0.4, 0.44, 0.03, 0.015), -0.68, 0.98, WALL + 0.1), "#ffdb70").add("gloss", put(board(0.4, 0.44, 0.03, 0.015), -0.68, 0.42, WALL + 0.1), "#ffdb70").add("gloss", ball(0.035, -0.47, 0.7, WALL + 0.12), "#a86f45");
  const window = { x: 0.42, y: 1.42, wide: 0.62, high: 0.52 };
  for (const side of [-1, 1]) room.add("gloss", put(board(0.06, window.high + 0.1, 0.07, 0.02), window.x + side * window.wide * 0.52, window.y, WALL + 0.06), "#fff6e8").add("gloss", put(board(window.wide + 0.1, 0.06, 0.07, 0.02), window.x, window.y + side * window.high * 0.52, WALL + 0.06), "#fff6e8");
  room.add("gloss", put(board(0.04, window.high, 0.05, 0.01), window.x, window.y, WALL + 0.065), "#fff6e8");
  room.add("wood", put(board(1.35, 0.06, 0.52, 0.025), 0.12, TABLE - 0.03, 0.4));
  for (const x of [-0.45, 0.69]) for (const z of [0.22, 0.58]) room.add("wood", put(turned(0.04, 0.032, TABLE - 0.06, 12, 0.01), x, (TABLE - 0.06) / 2, z));
  const jar = new Workbench("jar for a roof");
  for (let i = 0; i < 7; i++) jar.add("gloss", put(turned(0.085, 0.085, 0.03, 16, 0.008), 0, 0.03 + i * 0.033, 0, { lean: Math.sin(i * 2) * 0.12 }), i % 2 ? "#dfe6ee" : "#ffc83d");
  jar.add("gloss", cutTorus(0.13, 0.02, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.38, 0), "#e8fbff").add("gloss", cutTorus(0.14, 0.014, Math.PI * 2).rotateX(Math.PI / 2).translate(0, 0.02, 0), "#e8fbff");
  for (const turn of [-0.9, 2.2]) jar.add("gloss", put(turned(0.012, 0.012, 0.3, 8, 0.004), Math.sin(turn) * 0.145, 0.2, Math.cos(turn) * 0.145), "#ffffff");
  const lamp = new Workbench("kitchen lamp").add("gloss", put(turned(0.012, 0.012, CORD, 8, 0.003), 0, 0.1 + CORD / 2, 0), "#4a3a6a").add("gloss", put(turned(0.07, 0.24, 0.17, 24, 0.015), 0, 0.06, 0), "#e2604e");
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
  return { walls, pot, shade, front, back, paper, sky: glowing(new THREE.PlaneGeometry(window.wide, window.high).translate(window.x, window.y, WALL + 0.045), "#ffffff"), bulb: glowing(ball(0.075, 0, -0.02, 0), "#ffe7a8") };
}
type Kitchen = Awaited<ReturnType<typeof kitchen>>;
/** `folds` is how much has become of what the dollar stands on, 0 to 1. */
function layKitchen({ walls, pot, shade, front, back, paper, bulb }: Kitchen, folds: number): void {
  lay(walls, [0, 0, 0]);
  lay(pot, [-0.46, TABLE, 0.42], {}, 1.05);
  for (const part of [shade, bulb]) lay(part, [0.1, 1.78, 0.25]);
  const spread = 0.42 + folds * 1.05;
  const top = 0.3 * Math.cos(spread);
  // Its top edge sinks, and the feet of both sheets slide apart.
  lay(front, [0.5, TABLE + 0.01, 0.38 + 0.3 * Math.sin(spread)], { tilt: -spread });
  lay(back, [0.5, TABLE + 0.01, 0.38 - 0.3 * Math.sin(spread)], { tilt: spread });
  // It goes down one of them on its lower edge.
  const down = folds * 0.26;
  lay(paper, [0.5 - folds * 0.02, TABLE + 0.018 + top * (1 - down / (0.3 * Math.sin(spread))), 0.38 + down], { tilt: folds * 1.42, lean: folds * 0.1 });
}
const SAVER = { size: 1.4, color: DUCKS.hodler };
/** Of a wing. */
const AT_ITS_TIP: At = [-0.05, 0, 0.02];
const SAVES = { every: 3, lets: 1.3, lands: 1.65, sinks: 0.12, next: 2.45 };
/** The coin in the jar is one of those that were there, and as large as they are. */
const IN_THE_JAR = { x: -0.46, y: TABLE + 0.255, z: 0.42, size: 0.95 };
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
    const { part } = stage.lap(time, SAVES.every);
    const over = smoothstep(0.3, 1, part) * (1 - smoothstep(1.8, 2.4, part));
    const falls = clamp((part - SAVES.lets) / (SAVES.lands - SAVES.lets), 0, 1);
    const saver: Person = { ...SAVER, x: 0, z: -0.4, turn: -0.1, nods: 0.2, looks: -0.35 * over, arms: [{ out: 0.35 + over * 0.55, fore: 0.7 + over * 0.7 }, { out: 0.1, fore: 0.8 }] };
    stage.person(saver);
    stage[falls > 0 ? "wasIn" : "hold"](parts.coin, saver, 0, {}, AT_ITS_TIP);
    if (part > SAVES.next) stage.fromBehind(parts.coin, saver, (part - SAVES.next) / (SAVES.every - 0.05 - SAVES.next));
    else {
      const { x, y, z, size } = IN_THE_JAR;
      const { y: from } = parts.coin.position;
      flies(parts.coin, falls, [x, y, z], { tilt: Math.PI / 2 });
      parts.coin.position.y = from + (y - from) * falls ** 2 - clamp((part - SAVES.lands) / SAVES.sinks, 0, 1) * 0.06;
      parts.coin.scale.multiplyScalar(lerp(1, size / SAVER.size, falls ** 3));
      parts.coin.visible = part < SAVES.lands + SAVES.sinks;
    }
  },
  sounds(audio, before, time, seed) {
    if (passes(before, time, SAVES.lands, { every: SAVES.every, seed })) audio.pop(1.6, 0.35);
  },
});

const FOLDS = { from: 1.6, to: 7 };
/** The same kitchen at night. The paper folds, slowly, and somebody sits there. */
export const theFold = scene({
  still: 5,
  breathes: true,
  make: kitchen,
  pose(stage, parts, time) {
    layKitchen(parts, smoothstep(FOLDS.from, FOLDS.to, time));
    parts.sky.material.color.set("#39406e");
    parts.sky.material.emissive.set("#39406e");
    shine(parts.sky, 0.5);
    shine(parts.bulb, 1.5);
    // Breathing is all that happens.
    stage.person({ ...SAVER, x: 0, z: -0.4, turn: 0.1, nods: 0.26, y: sway(time, 4) * 0.012, tilt: 0.05, arms: [{ out: -0.15, fore: 0.55 }, { out: -0.15, fore: 0.55 }] });
  },
});

const WINDOW = { wide: 0.76, high: 0.78, y: 1.16, x: 0.5 };
const ASKS = { every: 5.2 };
/** Two windows, late. One holds up a cup, and so does the other. */
export const twoWindows = scene({
  still: 2.6,
  looksAt: 1.1,
  floats: { people: "they stand on the floor behind the wall, and nobody sees it", rooms: "the light behind them" },
  make: async () => {
    const wall = new Workbench("a wall with two windows");
    const front = new THREE.Shape().moveTo(-1.02, 0).lineTo(1.02, 0).lineTo(1.02, 2.1).lineTo(-1.02, 2.1).closePath() as THREE.Shape;
    for (const side of [-1, 1]) {
      const [x, y] = [side * WINDOW.x, WINDOW.y];
      const [w, h] = [WINDOW.wide / 2, WINDOW.high / 2];
      front.holes.push(new THREE.Path().moveTo(x - w, y - h).lineTo(x - w, y + h).lineTo(x + w, y + h).lineTo(x + w, y - h).closePath() as THREE.Path);
      wall.add("gloss", put(board(WINDOW.wide + 0.16, 0.07, 0.2, 0.02), x, y - h - 0.02, 0.06), "#fff6e8").add("gloss", put(board(WINDOW.wide + 0.1, 0.06, 0.09, 0.02), x, y + h, 0.03), "#fff6e8");
      for (const edge of [-1, 1]) wall.add("gloss", put(board(0.06, WINDOW.high, 0.09, 0.02), x + edge * w, y, 0.03), "#fff6e8");
      // One curtain each, and none where the cup is held up.
      wall.add("felt", put(board(0.11, WINDOW.high - 0.04, 0.05, 0.02), x + side * (w - 0.055), y, -0.03), side < 0 ? "#f2a9a0" : "#ffd98a");
    }
    wall.add("felt", new THREE.ExtrudeGeometry(front, { depth: 0.1, bevelEnabled: false }).translate(0, 0, -0.1), "#6675ad").add("felt", put(board(2.16, 0.12, 0.3, 0.04), 0, 2.14, 0), "#e2705c");
    const cup = (color: string) => new Workbench(`cup ${color}`).add("gloss", put(turned(0.085, 0.07, 0.15, 18, 0.02), 0, 0, 0), color).add("gloss", cutTorus(0.05, 0.016, Math.PI * 2).translate(0.1, 0, 0), color).glue();
    const [house, left, right] = await Promise.all([wall.glue(), cup("#e2604e"), cup("#ffc62e")]);
    // From the wagon one looks in at a slant, and a little down, past the end of the wall behind them.
    const besideThem = new THREE.PlaneGeometry(1, 1.3).rotateY(-Math.PI / 2).translate(0.975, WINDOW.y - 0.2, -0.62);
    return { house, left, right, rooms: glowing(mergeGeometries([new THREE.PlaneGeometry(1.95, 1.3).translate(0, WINDOW.y - 0.2, -1.12), besideThem]), "#ffcf87") };
  },
  pose(stage, { house, left, right, rooms }, time) {
    lay(house, [0, 0, 0]);
    lay(rooms, [0, 0, 0]);
    shine(rooms, 0.85);
    const { part } = stage.lap(time, ASKS.every);
    for (const [cup, side, from, color] of [[left, -1, 0.4, DUCKS.hodler], [right, 1, 1.6, DUCKS.moon]] as const) {
      const up = smoothstep(from, from + 0.7, part) * (1 - smoothstep(3.9, 4.6, part));
      const hand = side < 0 ? 1 : 0;
      const raised = { out: 0.1, fore: 0.3 + up * 1.75 };
      const one: Person = { x: side * (WINDOW.x + 0.11), y: 0.42, z: -0.56, size: 1.1, turn: -side * 0.3 * up, looks: -side * 0.45 * up, nods: 0.3 * (1 - up), arms: hand ? [{ out: 0.1 }, raised] : [raised, { out: 0.1 }], color };
      stage.person(one);
      // Further out while the wing hangs down, for there the belly is round.
      const off = 0.07 + (1 - up) * 0.03;
      stage.hold(cup, one, hand, { size: 1.3 }, [-side * off, -0.03, off]);
    }
  },
});

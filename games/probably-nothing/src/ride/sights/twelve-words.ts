import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import type { Person } from "../rooms/people.ts";
import { board, Label, put, turned, Workbench } from "../../world/workshop.ts";
import { shine } from "./glow.ts";
import { pigeon, PIGEON_NECK } from "./pigeon.ts";
import { COATS, CREAM_WOOD, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";
import { comesRound } from "./sight.ts";
import { HOUSE, yellowDoor } from "./yellow-door.ts";

const ASKS = 5;
const SHUTS = 2.5;
const PIGEON = 1.05;
/** A friendly pigeon sells a new lock, and only needs twelve words for it. She shuts the door. */
export const twelveWords = scene({
  still: 1.6,
  looksAt: 1.1,
  make: async () => {
    const bun = new Workbench("hair and glasses of a grandmother").add("felt", ball(0.13, 0, 0.42, -0.1), "#e9e4f2").add("felt", ball(0.235, 0, 0.22, -0.06, [1.03, 0.98, 0.9]), "#e9e4f2");
    for (const side of [-1, 1]) bun.add("gloss", cutTorus(0.062, 0.012, Math.PI * 2).translate(side * 0.085, 0.2, 0.215), "#5a3f63");
    const card = new Workbench("sign of a pigeon").add("wood", put(turned(0.025, 0.025, 0.9, 10, 0.008), 0, 0.2, 0)).add("card", put(board(0.72, 0.44, 0.03, 0.01), 0, 0.8, 0.02));
    // A padlock with a bow, as if it were a present.
    const lock = new Workbench("new lock").add("gloss", put(board(0.3, 0.24, 0.12, 0.04), 0, 0.12, 0), "#ffc83d").add("gloss", cutTorus(0.095, 0.028, Math.PI).translate(0, 0.24, 0), "#c9d3df").add("gloss", ball(0.035, 0, 0.13, 0.06), "#4a3a6a").add("gloss", put(board(0.05, 0.25, 0.135, 0.02), -0.09, 0.12, 0), "#e2604e");
    const [house, bird, hair, sign, gift] = await Promise.all([yellowDoor(), pigeon(), bun.glue(), card.glue(), lock.glue()]);
    const { mesh } = new Label([{ text: "NEW LOCK!", size: 150, font: FONTS.hand, weight: 400 }, { text: "12 WORDS?", size: 150, font: FONTS.hand, weight: 400 }], 0.68, 0.4, { background: "#fff6df", ink: "#4a3a6a", border: "#e2604e" }, 0.2);
    mesh.position.set(0, 0.8, 0.038);
    sign.add(mesh);
    house.front.add(house.door, house.window);
    bird.body.add(bird.head, bird.wing);
    return { front: house.front, window: house.window, door: house.door, bird: bird.body, head: bird.head, wing: bird.wing, hair, sign, gift };
  },
  pose: (stage, { front, window, door, bird, head, wing, hair, sign, gift }, time) => {
    const { side } = stage;
    lay(front, [side * 0.1, 0, -0.95]);
    shine(window, 1);
    const part = time % ASKS;
    const shut = smoothstep(SHUTS, SHUTS + 0.25, part) * (1 - smoothstep(4.2, 4.8, part));
    door.rotation.y = -1.75 * (1 - shut);
    const doorX = side * 0.1 + HOUSE.door.x;
    const says = part < SHUTS ? Math.sin((part / SHUTS) * Math.PI * 6) : 0;
    const granny: Person = { x: doorX, y: 0.08, z: -0.6 - shut * 0.32, size: 1.18, turn: 0.35 - 0.12 * Math.sin(smoothstep(1.2, 2.3, part) * Math.PI * 4), nods: 0.05, color: COATS.lilac, wood: CREAM_WOOD, arms: [{ fore: 0.4, out: -0.2 }, { fore: 0.5 + smoothstep(2, 2.4, part) * 0.8, out: 0.1 }] };
    if (shut < 0.98) stage.person(granny);
    stage.pin(hair, granny, [0, 0.52, 0], { size: shut < 0.98 ? 1 : 0.001 });
    // The door has made it jump a little, and it keeps smiling.
    const jolt = shut * Math.exp(-Math.max(0, part - SHUTS) * 5) * 0.2;
    lay(bird, [0.5, jolt, 0.12], { turn: -0.75 + shut * 0.75, tilt: says * 0.04 }, PIGEON);
    lay(head, [0, PIGEON_NECK, says * 0.03], { lean: 0.12 + says * 0.08, turn: 0.1 });
    lay(wing, [-0.3, 0.52, 0.02], { lean: -1.15 - says * 0.12, tilt: -0.2 });
    lay(sign, [0.86, 0.38 + jolt, 0.3], { turn: -0.12, lean: -0.08 + says * 0.03 }, 1.0);
    lay(gift, [0.02, 0.5 + jolt * 1.3 + says * 0.015, 0.38], { turn: 0.15 });
  },
  sounds: (audio, before, time) => {
    if (comesRound(before, time, SHUTS + 0.2, ASKS)) audio.tock(0.6);
  },
});

import * as THREE from "three";
import { FONTS } from "../../engine/text.ts";
import { clamp, lerp, smoothstep } from "../../engine/math.ts";
import type { Arm, Person } from "../rooms/people.ts";
import { board, Label, put, Workbench } from "../../world/workshop.ts";
import { coin } from "./coins.ts";
import { passes } from "./laps.ts";
import { type At, DUCKS, flies, lay, onPinned, scene } from "./scene.ts";
import { cutTorus } from "./shapes.ts";
import { lasts, steps } from "./sight.ts";

const RACK = { wide: 1.72, shelf: 0.72, high: 1.62 };
const RADIUS = 0.34;
const EVERY = 5;
/** Into the row behind the first one. The tag comes out from behind whoever hangs it up, and goes there again. */
const [GOES_IN, TAG, TAG_AWAY] = [[3.6, 4.1], [2, 2.5], [3.7, 4.15]] as const;
/** Before a chest, and where the wings are that hold it. Whoever turns back from the rack has the next one there: nobody saw where it came from. */
const HELD: At = [0, 0.66, 0.5];
const LEANS = { tilt: 0.42 };
const WINGS: readonly [At, At] = [onPinned([-0.225, -0.225, -0.07], HELD, LEANS), onPinned([0.225, -0.225, -0.07], HELD, LEANS)];
const NEXT = { from: 4.1, to: 4.35 };
/** Now and then the tag hangs askew at first. */
const ASKEW = { by: 0.6, from: 2.95, to: 3.4 };
const along = (part: number, [from, to]: readonly [number, number]): number => clamp((part - from) / (to - from), 0, 1);
function nameTag(name: string): THREE.Group {
  const { mesh } = new Label([{ text: name, size: 130, font: FONTS.hand, weight: 400 }], 0.4, 0.2, { background: "#fff6df", ink: "#4a3a6a", border: "#e2604e" }, 0.25);
  mesh.position.y = -0.17;
  const string = new THREE.Group();
  return string.add(mesh);
}
/** Each leaves a coin as large as a head, and a tag that says whose it is. */
export const bigCoins = scene({
  still: 3,
  looksAt: 1.2,
  make: async () => {
    const { wide, shelf, high } = RACK;
    const wood = "#7d8fc4";
    const bench = new Workbench("rack for big coins").add("gloss", put(board(wide, 0.09, 0.42, 0.03), 0, shelf, 0), wood).add("gloss", put(board(wide + 0.1, 0.11, 0.46, 0.04), 0, high, 0), wood).add("gloss", put(board(wide - 0.06, high - 0.1, 0.05, 0.02), 0, high / 2 + 0.05, -0.18), "#c8d0ee");
    for (const x of [-1, 0, 1]) bench.add("gloss", put(board(0.09, high, 0.42, 0.03), (x * wide) / 2, high / 2, 0), wood);
    for (const x of [-1, 1]) bench.add("gloss", cutTorus(0.035, 0.014, Math.PI * 1.4).translate((x * wide) / 4, high - 0.08, 0.25), "#ffc83d");
    const [rack, left, right] = await Promise.all([bench.glue(), coin("plain", RADIUS), coin("plain", RADIUS)]);
    return { rack, left, right, mia: nameTag("MIA"), ben: nameTag("BEN") };
  },
  pose: (stage, { rack, left, right, mia, ben }, time) => {
    const { side } = stage;
    lay(rack, [0, 0, -0.5]);
    const { part, isFumble } = stage.lap(time, EVERY);
    const [at, high] = [RACK.wide / 4, RACK.shelf + 0.05 + RADIUS];
    // The one further from the line has done it already, and keeps watch.
    lay(right, [side * at, high, -0.44]);
    lay(ben, [side * at, RACK.high - 0.05, -0.24], { lean: Math.sin(time * 1.6) * 0.04 });
    const puts = smoothstep(0.7, 1.6, part);
    const hangs = smoothstep(2, 2.6, part) * (1 - smoothstep(3.4, 3.9, part));
    const rights = isFumble ? Math.sin(along(part, [ASKEW.from - 0.2, ASKEW.to + 0.2]) * Math.PI) : 0;
    const wingsUp = Math.max(Math.sin(smoothstep(2, 2.6, part) * Math.PI), rights);
    const turned = lasts(part, 0.7, 1.6, EVERY);
    const holds = 1 - smoothstep(0.7, 0.85, part) + smoothstep(NEXT.from, NEXT.to, part);
    const wing = (hand: 0 | 1): Arm => ({ fore: 1.25 + wingsUp * 1.1, out: -0.1, to: WINGS[hand], reaches: holds });
    const giver: Person = { x: -side * 0.4, y: steps(1 - along(part, [EVERY - 0.7, EVERY])), z: 0.42 - turned * 0.08, size: 1.1, turn: side * (0.15 + turned * 2.6 - hangs * 0.1), tilt: turned * (1 - hangs) * 0.05, stretch: wingsUp * 0.07, color: DUCKS.hodler, arms: [wing(0), wing(1)] };
    const guard: Person = { x: side * 0.68, z: 0.4, size: 1.25, turn: -side * 0.55, looks: -side * 0.35, nods: 0.04 + Math.sin(smoothstep(2.6, 3.4, part) * Math.PI * 2) ** 2 * 0.2, color: DUCKS.bull, arms: [{ out: 0.12 }, { out: 0.12 }] };
    stage.person(giver);
    stage.person(guard);
    if (part < 0.7) stage.pin(left, giver, HELD, LEANS);
    else if (part > NEXT.from) {
      const grows = smoothstep(NEXT.from, NEXT.to, part);
      stage.pin(left, giver, [0, lerp(0.5, HELD[1], grows), lerp(0.45, HELD[2], grows)], { ...LEANS, size: lerp(0.2, 1, grows) });
    }
    else {
      stage.pin(left, giver, HELD, LEANS);
      flies(left, puts, [-side * at, high, -0.44 - smoothstep(...GOES_IN, part) * 0.5], {}, 0.1);
      left.position.x += side * Math.sin(puts * Math.PI) * 0.4;
      left.scale.setScalar(lerp(giver.size, 1, puts));
    }
    const askew = isFumble ? ASKEW.by * (1 - smoothstep(ASKEW.from, ASKEW.to, part)) : 0;
    lay(mia, [-side * at, RACK.high - 0.05, -0.24], { lean: Math.sin(time * 1.6) * 0.04 + (1 - smoothstep(...TAG, part)) * 0.5 + askew });
    stage.fromBehind(mia, giver, along(part, TAG) - along(part, TAG_AWAY));
  },
  sounds: (audio, before, time, seed) => {
    if (passes(before, time, 1.6, { every: EVERY, seed })) audio.plate();
  },
});

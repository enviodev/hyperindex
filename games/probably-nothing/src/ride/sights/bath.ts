import * as THREE from "three";
import { smoothstep } from "../../engine/math.ts";
import { put, turned, Workbench, plain } from "../../world/workshop.ts";
import type { Person } from "../rooms/people.ts";
import { passes } from "./laps.ts";
import { DUCKS, lay, scene } from "./scene.ts";
import { ball, cutTorus } from "./shapes.ts";

const TUB = { long: 0.78, deep: 0.44, high: 0.62, foot: 0.12 };
/** The rail goes round above the tub. The curtain hangs from its front, and is gathered at one end. */
const RAIL = { y: 1.86, half: 0.84, z: 0.5 };
const CURTAIN = { high: 1.34, folds: 7, gathered: 0.2 };
/** Seconds: he sees us, draws the curtain, waits, and has another look, again and again. */
const TIMES = { sees: 2.7, draws: 3.3, drawn: 3.7, opens: 5.6, open: 6.6, every: 7 };

function tub(): Promise<THREE.Group> {
  const { long, deep, high, foot } = TUB;
  const profile = [[0.62, 0], [0.8, 0.05], [0.9, 0.2], [0.97, high - foot], [1.03, high - foot + 0.01], [1.03, high - foot + 0.05], [0.95, high - foot + 0.05], [0.88, 0.2], [0.7, 0.08], [0, 0.08]].map(([across, up]) => new THREE.Vector2(across, up));
  const bench = new Workbench("bathtub").add("gloss", put(plain(new THREE.LatheGeometry(profile, 40)).scale(long, 1, deep), 0, foot, 0), "#fff6e6");
  for (const x of [-1, 1]) for (const z of [-1, 1]) bench.add("gloss", ball(0.075, x * long * 0.62, 0.06, z * deep * 0.62, [1, 0.85, 1], 14), "#e9b44a");
  bench.add("gloss", put(turned(0.025, 0.025, 0.34, 12, 0.006), -long * 0.98, high + 0.1, 0), "#e9b44a").add("gloss", cutTorus(0.08, 0.024, Math.PI).translate(-long * 0.98 + 0.08, high + 0.27, 0), "#e9b44a");
  // Foam, up to the edge and over it.
  for (let i = 0; i < 26; i++) {
    const [turn, out] = [i * 2.4, Math.sqrt(i / 26) * 0.86];
    bench.add("gloss", ball(0.085 + (i % 3) * 0.03, Math.cos(turn) * out * long, high - 0.05 + (i % 4) * 0.012, Math.sin(turn) * out * deep, [1, 0.8, 1], 12), "#ffffff");
  }
  return bench.glue();
}
function rail(): Promise<THREE.Group> {
  const bench = new Workbench("rail of a bath");
  for (const side of [-1, 1]) bench.add("gloss", put(turned(0.024, 0.024, RAIL.y, 12, 0.006), side * RAIL.half, RAIL.y / 2, RAIL.z), "#e9b44a").add("gloss", ball(0.05, side * RAIL.half, RAIL.y, RAIL.z, [1, 1, 1], 14), "#e9b44a");
  return bench.add("gloss", put(turned(0.022, 0.022, RAIL.half * 2, 12, 0.006), 0, RAIL.y, RAIL.z, { lean: Math.PI / 2 }), "#e9b44a").glue();
}
/** From where it is gathered, along +x, a metre wide. */
function curtain(): Promise<THREE.Group> {
  const cloth = new THREE.PlaneGeometry(1, CURTAIN.high, CURTAIN.folds * 8, 1).translate(0.5, -CURTAIN.high / 2, 0);
  const at = cloth.attributes.position!;
  for (let i = 0; i < at.count; i++) at.setZ(i, Math.sin(at.getX(i) * CURTAIN.folds * Math.PI * 2) * 0.035 * (at.getY(i) < -0.1 ? 1.25 : 0.8));
  cloth.computeVertexNormals();
  const behind = cloth.clone().scale(1, 1, -1).rotateY(Math.PI).translate(1, 0, -0.012);
  return new Workbench("curtain of a bath").add("knit", plain(cloth), "#5fb0ae").add("knit", plain(behind), "#5fb0ae").glue();
}

/** Somebody in the bath. He draws the curtain as soon as he sees us. */
export const drawsTheCurtain = scene({
  still: 3.5,
  touches: { bath: "sits in it, up to the wings in foam" },
  looksAt: 1.05,
  size: 1.15,
  make: async () => {
    const [bath, bar, cloth] = await Promise.all([tub(), rail(), curtain()]);
    return { bath, bar, cloth };
  },
  pose: (stage, { bath, bar, cloth }, time) => {
    const { side } = stage;
    const { part } = stage.lap(time, TIMES.every);
    const drawn = smoothstep(TIMES.draws, TIMES.drawn, part) * (1 - smoothstep(TIMES.opens, TIMES.open, part));
    const sees = smoothstep(TIMES.sees, TIMES.sees + 0.2, part) * (1 - smoothstep(TIMES.every - 0.4, TIMES.every, part));
    lay(bath, [0, 0, 0]);
    lay(bar, [0, 0, 0]);
    lay(cloth, [-side * (RAIL.half - 0.04), RAIL.y - 0.03, RAIL.z]);
    cloth.scale.x = side * (CURTAIN.gathered + drawn * (RAIL.half * 2 - 0.1 - CURTAIN.gathered));
    const bather: Person = {
      x: side * 0.12, y: 0.34 + Math.sin(time * 1.9) * 0.02 + sees * (1 - drawn) * 0.07, z: 0, size: 1.12, lean: Math.sin(time * 1.3) * 0.05 * (1 - sees),
      // Along the bath, as long as nobody comes.
      turn: -side * (1 - sees) * 1.1, looks: Math.sin(time * 1.1) * 0.2 * (1 - sees), nods: -0.05, arms: [{ out: 0.1 }, { out: 0.1 }], color: DUCKS.hodler,
    };
    stage.person(bather);
  },
  sounds: (audio, before, time, seed) => {
    const laps = { every: TIMES.every, seed };
    if (passes(before, time, TIMES.sees, laps)) audio.squeak(1.2, 0.4);
    if (passes(before, time, TIMES.draws, laps)) audio.creak(1.5);
  },
});

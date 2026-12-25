import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import type { Where } from "../soft-body.ts";
import { hold, rise, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy, ToyModel } from "../toy-model.ts";

const [BODY, COVER, RING, SCREEN, LETTERS] = [SUNLIT.black, new THREE.Color(0.24, 0.34, 0.45), SUNLIT.silver, "#0c0d14", "#e6f0ff"] as const;
const [LONG, HIGH, DEEP] = [0.178, 0.056, 0.032];
/** What the cover turns on. */
const PIVOT: Where = [-LONG / 2 + HIGH / 2, HIGH / 2, 0];
/** How far it stands open. */
const OPEN = 0.8;
const BUTTONS = [0.012, 0.062] as const;

export const make: MakeToy = async (_, isStill) => {
  const toy = new SoftToy("matt");
  const [px, y] = PIVOT;
  toy.on("stick", [0, y, 0]).slab(roundedShape(LONG, HIGH, 0.026), DEEP, BODY, [0, y, 0], { round: 0.005, curves: 12 });
  const front = DEEP / 2;
  const screen = 0.034;
  toy.slab(roundedShape(0.094, 0.037, 0.005), 0.003, SCREEN, [screen, y, front], { round: 0.001, stuff: "gloss", curves: 5 });
  for (const [i, x] of BUTTONS.entries()) toy.on(`button ${i}`, [x, HIGH, 0], "stick").box([0.024, 0.012, 0.014], 0.004, RING, [x, HIGH, 0]);

  // One strip of metal, folded round both flat sides.
  const plate = new THREE.Shape().moveTo(0, -HIGH / 2).lineTo(LONG - HIGH / 2 + 0.004, -HIGH / 2).lineTo(LONG - HIGH / 2 + 0.004, HIGH / 2).lineTo(0, HIGH / 2).absarc(0, 0, HIGH / 2, Math.PI / 2, Math.PI * 1.5, false);
  const reach = LONG - HIGH / 2 + 0.003;
  toy.on("cover", PIVOT);
  for (const side of [-1, 1]) toy.slab(plate, 0.005, COVER, [px, y, side * (front + 0.0055)], { round: 0.0018, curves: 14, lean: OPEN });
  toy.box([0.006, HIGH, DEEP + 0.016], 0.0025, COVER, [px + Math.cos(OPEN) * reach, y + Math.sin(OPEN) * reach, 0], { lean: OPEN });
  for (const side of [-1, 1]) toy.ring(0.0145, 0.0036, RING, [px, y, side * (front + 0.009)], { around: 28 }).add(new THREE.CylinderGeometry(0.0115, 0.0115, 0.002, 20), BODY, [px, y, side * (front + 0.008)], { tilt: Math.PI / 2 });

  const say = (name: string, lines: readonly string[]) => toy.on(name, [screen, y, front + 0.0022], "stick").print([0.09, 0.034], [256, 96], writing(lines, LETTERS), [screen, y, front + 0.0022]);
  say("ask", ["Send 1 coin", "to Grandma?"]);
  say("yes", ["Yes."]);
  toy.on("stick").print([0.075, 0.04], [166, 64], writing(["secret words?", "not in here"], "#33271d", "#fff3dc"), [0.05, y, -front - 0.0006], { turn: Math.PI, lean: 0.05 });

  let isRefusing = false;
  const model: ToyModel = await toy.finish((joint, { trick }) => {
    const pressed = isRefusing ? 0 : hold(trick, 1, 1.35, 0.12);
    const says = !isRefusing && trick > 1.2 && trick < 2.75;
    joint("cover").rotation.z = isRefusing ? -OPEN * hold(trick, 0.05, 2.7, 0.25) : 1.75 * hold(trick, 0.05, 2.9, 0.5);
    for (const i of BUTTONS.keys()) joint(`button ${i}`).position.y -= 0.0045 * pressed;
    joint("stick").position.y -= 0.002 * pressed;
    // Whichever isn't said is inside.
    joint("ask").position.z -= says ? 0.012 : 0;
    joint("yes").position.z -= says ? 0 : 0.012;
    joint("yes").scale.setScalar(says ? 0.8 + 0.2 * rise(trick, 1.2, 1.35) : 1);
  }, { seconds: 2.95, still: 2, isStill });
  const tell = model.trick!;
  return {
    ...model,
    trick: () => {
      isRefusing = false;
      tell();
    },
    refuse: () => {
      isRefusing = true;
      tell();
    },
  };
};

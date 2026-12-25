import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import type { Where } from "../soft-body.ts";
import { hold, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [SILVER, LID, DARK, BIN, NOTE] = [SUNLIT.silver, new THREE.Color(0.66, 0.8, 1.08), SUNLIT.steel, "#57995a", "#ffd84a"] as const;
/** Its middle in the bin. As wide, high and deep as a real one, and a bit deeper. */
const AT: Where = [0, 0.122, 0];
const [WIDE, HIGH, DEEP] = [0.122, 0.172, 0.034];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  toy.on("bin", [0, 0, 0]).lathe([[0, 0], [0.058, 0], [0.063, 0.004], [0.075, 0.062], [0.081, 0.064], [0.082, 0.071], [0.077, 0.074], [0.0715, 0.071], [0.06, 0.01], [0, 0.009]], BIN, [0, 0, 0], { around: 40 });
  // What else is thrown away: a banana skin and a ball of paper.
  const [px, py, pz]: Where = [0.066, 0.086, 0.034];
  for (const angle of [-1.5, -0.2, 1.1, 2.6]) {
    const to = (far: number, down: number): Where => [px + Math.sin(angle) * far, py - down, pz + Math.cos(angle) * far];
    toy.strand([[px, py + 0.006, pz], to(0.013, 0.001), to(0.024, 0.012), to(0.03, 0.03)], (along) => 0.0085 * (1 - along * 0.6), "#ffd84a", { segments: 6, sides: 7 });
  }
  toy.strand([[px, py + 0.004, pz], [px + 0.004, py + 0.024, pz]], 0.0045, "#8a6a3a", { segments: 1, sides: 7 });
  toy.add(new THREE.IcosahedronGeometry(0.0185, 1), SUNLIT.white, [-0.06, 0.079, 0.028]);

  toy.on("disk", AT);
  const [x, y, z] = AT;
  const front = z + DEEP / 2;
  toy.slab(roundedShape(WIDE, HIGH, 0.01), DEEP, SILVER, AT, { round: 0.004, curves: 6 }).slab(roundedShape(WIDE - 0.012, HIGH - 0.012, 0.012), 0.004, LID, [x, y, front + 0.001], { round: 0.0015, curves: 6 });
  // Under the lid a round plate turns, and a small arm: that is the shape everybody knows.
  toy.lathe([[0, 0], [0.05, 0], [0.0495, 0.003], [0.047, 0.0045], [0, 0.0045]], SILVER, [x, y + 0.026, front + 0.0025], { tilt: Math.PI / 2, around: 40 });
  toy.lathe([[0, 0], [0.0125, 0], [0.012, 0.003], [0, 0.0035]], DARK, [x, y + 0.026, front + 0.0065], { tilt: Math.PI / 2, around: 20 });
  toy.lathe([[0, 0], [0.024, 0], [0.0235, 0.003], [0.021, 0.0045], [0, 0.0045]], SILVER, [x + 0.028, y - 0.044, front + 0.0025], { tilt: Math.PI / 2, around: 26 });
  for (const side of [-1, 1]) for (const up of [-0.076, 0.002, 0.076]) toy.lathe([[0, 0], [0.0045, 0], [0.004, 0.0018], [0, 0.002]], DARK, [x + side * 0.0525, y + up + (up === 0.002 ? -0.03 : 0), front + 0.003], { tilt: Math.PI / 2, around: 10 });
  toy.slab(roundedShape(0.072, 0.03, 0.003), 0.002, SUNLIT.white, [x, y + 0.057, front + 0.0078], { round: 0.0006, curves: 3 }).lathe([[0, 0], [0.0125, 0], [0.012, 0.002], [0, 0.0022]], "#f7931a", [x - 0.02, y + 0.057, front + 0.0088], { tilt: Math.PI / 2, around: 24 });
  toy.print([0.02, 0.02], [40, 40], bitcoin, [x - 0.02, y + 0.057, front + 0.0114]);
  for (const [i, long] of [0.03, 0.022, 0.026].entries()) toy.add(new THREE.BoxGeometry(long, 0.0028, 0.001), DARK, [x - 0.002 + long / 2, y + 0.064 - i * 0.0072, front + 0.0091]);
  toy.print([0.083, 0.043], [250, 106], writing(["do not", "throw away"], "#33271d", NOTE), [x - 0.01, y - 0.021, front + 0.0092], { lean: 0.07 });
  toy.print([0.092, 0.05], [230, 108], writing(["Copy:", "at Grandma's"], "#33271d", NOTE), [x, y + 0.03, z - DEEP / 2 - 0.0006], { turn: Math.PI, lean: 0.06 });

  return toy.finish((joint, { trick }) => {
    const disk = joint("disk");
    const out = hold(trick, 0.05, 2.9, 0.45);
    disk.position.y += 0.085 * out;
    disk.rotation.set(-0.1 * (1 - out), Math.PI * hold(trick, 0.55, 2.5, 0.45), 0.08 * (1 - out), "YXZ");
    disk.rotation.z += 0.1 * Math.sin(trick * 40) * hold(trick, 0.35, 0.6, 0.08);
  }, { seconds: 2.95, still: 1.5, isStill });
};

/** The two-stroke B that stands for one. */
function bitcoin(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.translate(width / 2, height / 2);
  context.rotate(0.22);
  context.strokeStyle = "#ffffff";
  context.lineWidth = width * 0.11;
  const line = (...points: [number, number][]) => {
    context.beginPath();
    for (const [x, y] of points) context.lineTo(x * width, y * height);
    context.stroke();
  };
  line([-0.12, -0.27], [-0.12, 0.27]);
  context.beginPath();
  context.moveTo(-0.2 * width, -0.27 * height);
  context.lineTo(0.04 * width, -0.27 * height);
  context.arc(0.04 * width, -0.135 * height, 0.135 * height, -Math.PI / 2, Math.PI / 2);
  context.lineTo(-0.12 * width, 0);
  context.moveTo(0.05 * width, 0);
  context.arc(0.06 * width, 0.135 * height, 0.135 * height, -Math.PI / 2, Math.PI / 2);
  context.lineTo(-0.2 * width, 0.27 * height);
  context.stroke();
  for (const x of [-0.05, 0.06]) {
    line([x, -0.4], [x, -0.27]);
    line([x, 0.27], [x, 0.4]);
  }
}

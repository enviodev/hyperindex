import * as THREE from "three";
import { roundedShape } from "../../world/workshop.ts";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, INK, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const SILVER = "#a29cfa";
const RUG = "#f39a7f";
const HALF = 0.034;
const DUCK: Where = [0.074, 0.047, 0.03];
/** What hops, and how much later: whatever is nearer hops first. */
const ROUND = { biscuit: [-0.07, 0.054, 0.03], button: [-0.052, 0.052, -0.054], duck: DUCK, marble: [0.047, 0.053, -0.062] } as const satisfies Record<string, Where>;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  // A cushion as thick as that, and under the cube there is hardly any of it left.
  const cushion = new SoftBody([
    { at: [0, 0.026, 0], size: [0.096, 0.025, 0.096] },
    { at: [0, 0.068, 0], size: [0.062, 0.044, 0.062], isHole: true, melt: 0.024 },
    { at: [0, 0.011, 0], size: [0.036, 0.013, 0.036], boxy: 0.6, melt: 0.012 },
  ], 0.0172, RUG);
  toy.on("cushion", [0, 0.022, 0]).body(cushion);
  // Folds run into the dent, as they do round a finger.
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2 + 0.3;
    const [x, z] = [Math.cos(angle), Math.sin(angle)];
    const spots = [0.052, 0.064, 0.074 + (i % 3) * 0.006].map((far) => cushion.touch([x * far, 0, z * far], [0, 1, 0]).at.toArray());
    toy.strand(spots, (along) => 0.0026 * Math.sin(Math.PI * (0.2 + 0.8 * along)) + 0.0002, "#d96a55", { segments: 3, sides: 4 });
  }
  toy.ring(0.0955, 0.0055, "#ffd98a", [0, 0.026, 0], { tilt: Math.PI / 2, around: 26 });

  toy.on("cube", [0, 0.018, 0]);
  const middle: Where = [0, 0.018 + HALF, 0];
  const cube = new SoftBody([{ at: middle, size: [HALF, HALF, HALF], boxy: 0.72 }], 0.0092, SILVER, [{ at: [-0.022, 0.044, HALF], radius: 0.011, color: "#f49ab0" }, { at: [0.022, 0.044, HALF], radius: 0.011, color: "#f49ab0" }]);
  toy.body(cube, { stuff: "gloss" });
  toy.smile(cube.touch([0, 0.05, 0]), 0.0052, INK, { stuff: "gloss" });
  toy.on("eyes", [0, 0.0525, HALF], "cube").eye(cube.touch([-0.0145, 0.0525, 0]), 0.0062).eye(cube.touch([0.0145, 0.0525, 0]), 0.0062);

  toy.on("biscuit", ROUND.biscuit).lathe([[0, -0.005], [0.014, -0.005], [0.0165, 0], [0.014, 0.005], [0, 0.0062]], "#e3ab5a", ROUND.biscuit, { tilt: 0.14, lean: 0.2, around: 12 });
  for (const [x, z] of [[-0.006, 0.004], [0.005, 0.006], [0.002, -0.006]] as const) toy.ball(0.0026, "#6b3a24", [ROUND.biscuit[0] + x, ROUND.biscuit[1] + 0.006 + x * 0.2, ROUND.biscuit[2] + z], { around: 5 });
  toy.on("button", ROUND.button).lathe([[0, -0.003], [0.011, -0.003], [0.0135, 0.001], [0.011, 0.004], [0.008, 0.002], [0, 0.002]], "#35a9a0", ROUND.button, { tilt: -0.2, lean: 0.12, stuff: "gloss", around: 12 });
  toy.on("marble", ROUND.marble).ball(0.0105, "#f7c531", [ROUND.marble[0], ROUND.marble[1] + 0.003, ROUND.marble[2]], { stuff: "gloss", around: 10 });

  // The duck pulls with all it has. The rope goes round the cube.
  const [x, y, z] = DUCK;
  toy.on("duck", DUCK);
  toy.ball([0.0175, 0.0145, 0.02], "#ffcb36", [x + 0.003, y + 0.014, z], { turn: -1.9, tilt: 0.45, around: 9 }).ball(0.0145, "#ffcb36", [x + 0.009, y + 0.0345, z + 0.002], { around: 9 });
  toy.ball([0.0065, 0.003, 0.0085], "#f28a2c", [x - 0.0055, y + 0.032, z - 0.0035], { turn: -1.9, around: 7 });
  for (const [dx, dz] of [[-0.0025, 0.0075], [0.0005, -0.0105]] as const) toy.ball(0.0024, INK, [x + dx, y + 0.0385, z + dz], { stuff: "gloss", around: 6 });
  toy.on("rope", [HALF, 0.067, 0.004]);
  const rope = "#c9853f";
  const [r, up] = [HALF + 0.001, 0.067];
  toy.strand([[r, up, 0.004], [r * 0.93, up, r * 0.93], [0, up + 0.001, r + 0.001], [-r * 0.93, up, r * 0.93], [-r - 0.001, up, 0], [-r * 0.93, up, -r * 0.93], [0, up - 0.001, -r - 0.001], [r * 0.93, up, -r * 0.93], [r, up, 0.004]], 0.0021, rope, { segments: 26, sides: 4 });
  toy.on("pull", [r, up, 0.004]).strand([[r, up, 0.004], [(r + x) / 2, 0.064, 0.018], [x - 0.004, y + 0.028, z]], 0.0021, rope, { segments: 5, sides: 4 });

  // The one who was under it.
  toy.on("mitten", [0, 0, 0]);
  const mitten = new THREE.Shape().moveTo(-0.03, -0.046).lineTo(0.03, -0.046).bezierCurveTo(0.034, -0.03, 0.035, -0.022, 0.037, -0.016).bezierCurveTo(0.046, -0.022, 0.062, -0.008, 0.06, 0.006).bezierCurveTo(0.058, 0.018, 0.046, 0.016, 0.04, 0.009).bezierCurveTo(0.044, 0.04, 0.03, 0.056, 0.002, 0.056).bezierCurveTo(-0.03, 0.056, -0.042, 0.036, -0.04, 0.005).bezierCurveTo(-0.039, -0.018, -0.034, -0.03, -0.03, -0.046);
  toy.slab(mitten, 0.012, "#2fa3b8", [0, 0, 0], { tilt: Math.PI / 2, round: 0.004, curves: 4 });
  toy.slab(roundedShape(0.07, 0.02, 0.008), 0.016, "#fff0d2", [0, 0, -0.05], { tilt: Math.PI / 2, round: 0.006, curves: 2 });
  toy.print([0.068, 0.045], [250, 164], writing(["probably", "nothing"], "#fff3d6"), [0, -0.0064, 0.014], { tilt: Math.PI / 2 });

  return toy.finish((joint, { life, trick }) => {
    // Three goes. It shuts its eyes, and that is all it does.
    let strains = 0;
    for (const [i, name] of (["biscuit", "duck", "button", "marble"] as const).entries()) {
      const node = joint(name);
      for (const start of [0.35, 1.45, 2.55]) {
        const since = trick - start - i * 0.05;
        if (since <= 0 || since >= 0.62) continue;
        const [t, height] = [since / 0.62, 0.026 + ((i * 7) % 4) * 0.007];
        node.position.y += 4 * height * t * (1 - t);
        node.rotation.z = Math.sin(t * Math.PI * 2) * (name === "duck" ? 0.22 : 0.5);
        strains = Math.max(strains, Math.sin(t * Math.PI));
      }
    }
    joint("cushion").scale.set(1 + strains * 0.02, 1 - strains * 0.12, 1 + strains * 0.02);
    const above = joint("duck").position.y - DUCK[1];
    joint("pull").rotation.z = Math.atan2(above, x - r);
    joint("pull").scale.x = Math.hypot(above, x - r) / (x - r);
    joint("rope").position.y += strains * 0.0012;
    if (trick === 0) joint("duck").rotation.z = -0.06 + breathe(life, 0.07, 2.2);
    joint("eyes").scale.y = Math.min(blink(life, 6.2), 1 - strains * 0.85);
  }, { seconds: 3.4, still: 0.66, isStill });
};

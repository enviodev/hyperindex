import * as THREE from "three";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [PINK, MANE, HORN, HOOF] = ["#ffa9e2", "#ff2ea0", new THREE.Color(1.1, 1.06, 1), "#d01a86"] as const;
/** Seen from her side, with her head to whoever looks. */
const TURN = -0.5;
const LEGS = [[-0.05, 0.019], [-0.05, -0.019], [0.012, 0.019], [0.012, -0.019]] as const;
/** As wide as a yam is for the first lemon, the second and the third. */
const YAMS = [0.024, 0.0165, 0.0105] as const;
const EACH = 0.75;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  const body = new SoftBody([
    { at: [-0.02, 0.063, 0], size: [0.056, 0.035, 0.036] },
    ...LEGS.map(([x, z]) => ({ from: [x, 0.05, z] as Where, to: [x * 1.04, 0.021, z * 1.05] as Where, fat: [0.0185, 0.0165] as const, melt: 0.014 })),
    { from: [0.022, 0.07, 0], to: [0.042, 0.108, 0], fat: [0.027, 0.026], melt: 0.022 },
    { at: [0.05, 0.127, 0], size: [0.039, 0.037, 0.036], melt: 0.014 },
    { at: [0.086, 0.112, 0], size: [0.026, 0.0215, 0.026], melt: 0.016 },
    { from: [0.03, 0.156, 0.022], to: [0.02, 0.181, 0.027], fat: [0.011, 0.0045], melt: 0.007 },
    { from: [0.03, 0.156, -0.022], to: [0.02, 0.181, -0.027], fat: [0.011, 0.0045], melt: 0.007 },
  ], 0.013, PINK);
  toy.on("unicorn", [-0.02, 0, 0]).body(body);
  for (const [x, z] of LEGS) toy.lathe([[0, 0], [0.0175, 0], [0.0195, 0.003], [0.019, 0.014], [0.0165, 0.017], [0, 0.017]], HOOF, [x * 1.04, 0, z * 1.05], { around: 13 });

  toy.on("head", [0.04, 0.105, 0], "unicorn");
  toy.strand([[0.06, 0.152, 0], [0.098, 0.236, 0]], (along) => 0.0112 * (1 - along * 0.9), HORN, { segments: 4, sides: 12 });
  // Two turns, as a horn has.
  const turns = Array.from({ length: 13 }, (_, i): Where => {
    const [along, angle] = [0.14 + (i / 12) * 0.62, (i / 12) * Math.PI * 4];
    const out = 0.0112 * (1 - along * 0.9);
    return [0.06 + along * 0.038 + Math.cos(angle) * out * 0.9, 0.152 + along * 0.084 - Math.cos(angle) * out * 0.45, Math.sin(angle) * out];
  });
  toy.strand(turns, 0.0016, "#e2b86c", { segments: 20, sides: 4 });
  toy.on("eyes", [0.062, 0.13, 0], "head");
  for (const side of [-1, 1]) toy.eye(body.touch([0.066, 0.129, 0], [0.42, 0.02, side]), 0.0084);
  toy.on("unicorn");
  toy.stick(new THREE.SphereGeometry(0.0024, 7, 5).scale(1, 1.2, 0.5), HOOF, body.touch([0.098, 0.114, 0], [0.6, 0.1, 1]));
  toy.stick(new THREE.TorusGeometry(0.0085, 0.0012, 5, 9, Math.PI * 0.6).rotateZ(Math.PI * 1.2), INK, body.touch([0.09, 0.104, 0], [0.55, -0.12, 1]));

  // Four fat waves, and two for the tail.
  const wave = (points: readonly Where[], fat: number, segments = 8) => toy.strand(points, (along) => fat * Math.sin(Math.PI * (0.16 + 0.82 * along)) ** 0.75, MANE, { segments, sides: 8 });
  toy.on("mane", [0.03, 0.15, 0], "unicorn");
  wave([[0.07, 0.158, 0.012], [0.046, 0.177, 0.01], [0.014, 0.17, 0.006], [-0.01, 0.152, 0.004], [-0.036, 0.158, 0.004]], 0.0165);
  wave([[0.04, 0.166, -0.006], [0.012, 0.152, -0.004], [-0.008, 0.13, 0], [-0.034, 0.126, 0.002], [-0.05, 0.136, 0.002]], 0.017);
  wave([[0.022, 0.15, 0.016], [0.002, 0.13, 0.018], [-0.008, 0.108, 0.016], [-0.03, 0.1, 0.014], [-0.046, 0.108, 0.012]], 0.016);
  wave([[0.052, 0.163, 0.008], [0.07, 0.166, 0.019], [0.078, 0.154, 0.03], [0.074, 0.143, 0.037]], 0.0105, 6);
  toy.on("tail", [-0.07, 0.078, 0], "unicorn");
  wave([[-0.066, 0.076, 0.004], [-0.09, 0.09, 0.006], [-0.108, 0.07, 0.006], [-0.112, 0.042, 0.004], [-0.132, 0.034, 0.002]], 0.0165);
  wave([[-0.068, 0.07, -0.006], [-0.088, 0.068, -0.006], [-0.094, 0.044, -0.004], [-0.102, 0.022, -0.004], [-0.118, 0.018, -0.004]], 0.014);

  const lemon = (name: string, at: Where, size: number, parent: string) => toy.on(name, at, parent).ball([size, size * 0.8, size * 0.8], "#ffd83d", at, { around: 11 }).ball([size * 0.36, size * 0.26, size * 0.26], "#ffd83d", [at[0] + size, at[1], at[2]], { around: 5 }).ball([size * 0.36, size * 0.26, size * 0.26], "#ffd83d", [at[0] - size, at[1], at[2]], { around: 5 });
  lemon("later", [-0.022, 0.0135, -0.045], 0.0165, "all");
  const MOUTH: Where = [0.09, 0.106, 0];
  lemon("lemon", MOUTH, 0.0165, "all");
  for (const [i, size] of YAMS.entries()) toy.on(`yam ${i}`, MOUTH, "all").ball([size, size * 0.56, size * 0.56], "#ef8f4c", MOUTH, { around: 9, lean: 0.1 }).ball([size * 0.34, size * 0.2, size * 0.2], "#dd7d5c", [MOUTH[0] + size * 0.93, MOUTH[1] + size * 0.1, MOUTH[2]], { around: 5 });

  /** Beside her, the biggest first. All of it is turned with her. */
  const lies = (i: number): Where => [[0.062, 0.03, -0.0][i]!, YAMS[i]! * 0.56, [0.062, 0.062, 0.058][i]!];
  return toy.finish((joint, { life, trick }) => {
    const now = Math.min(2, Math.floor(trick / EACH));
    const t = trick > 0 ? trick - now * EACH : 0;
    const isSwapping = trick > 0 && trick < EACH * 3;
    const comes = isSwapping ? rise(t, 0, 0.36) : 0;
    const eaten = rise(t, 0.34, 0.42);
    joint("lemon").position.add(new THREE.Vector3(0.05 * (1 - comes), 0.012 * (1 - comes), 0.05 * (1 - comes)));
    joint("lemon").scale.setScalar(Math.max(0.001, isSwapping ? rise(t, 0, 0.1) * (1 - eaten) : 0));
    joint("unicorn").rotation.z = breathe(life, 0.006) - 0.05 * (isSwapping ? hold(t, 0.2, 0.62, 0.14) : 0);
    joint("tail").rotation.z = breathe(life, 0.05, 4.1);
    joint("eyes").scale.y = blink(life);
    for (const i of YAMS.keys()) {
      const falls = rise(trick, i * EACH + 0.42, i * EACH + 0.68);
      const yam = joint(`yam ${i}`);
      const [x, y, z] = lies(i);
      yam.position.lerp(new THREE.Vector3(x, y, z), falls);
      yam.position.y += Math.sin(falls * Math.PI) * 0.012;
      yam.scale.setScalar(Math.max(0.001, falls > 0 ? Math.min(1, falls * 3) * (1 - rise(trick, 3.25, 3.4)) : 0));
    }
  }, { seconds: 3.4, still: 2.7, isStill, turn: TURN });
};

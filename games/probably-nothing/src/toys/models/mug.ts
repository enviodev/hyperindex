import * as THREE from "three";
import { SoftBody } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const YELLOW = "#ffc83a";
const RADIUS = 0.0595;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("gloss");
  toy.on("mug", [0, 0, 0]);
  toy.lathe([[0, 0.002], [0.034, 0], [0.047, 0.004], [0.057, 0.019], [RADIUS, 0.043], [0.0585, 0.086], [0.058, 0.099], [0.055, 0.104], [0.0495, 0.103], [0.047, 0.097], [0.047, 0.04], [0.04, 0.02], [0, 0.018]], YELLOW, [0, 0, 0], { around: 26 });
  toy.lathe([[0.0585, 0.088], [0.0605, 0.09], [0.0605, 0.0955], [0.0582, 0.0975]], "#fff1cf", [0, 0, 0], { around: 26 });
  // A handle for a whole fist.
  toy.add(new THREE.TorusGeometry(0.0265, 0.0105, 7, 11, Math.PI * 1.3).rotateZ(-Math.PI * 0.65).scale(1, 1.1, 1.15), YELLOW, [0.0705, 0.054, 0]);
  const wall = new SoftBody([{ from: [0, 0.02, 0], to: [0, 0.1, 0], fat: [RADIUS, 0.0588] }], 0.05, YELLOW);
  for (const side of [-1, 1]) toy.stick(new THREE.SphereGeometry(1, 9, 5).scale(0.0098, 0.0062, 0.0016), "#ff8a70", wall.touch([side * 0.0345, 0.031, 0]));
  toy.on("eyes", [0, 0.0425, 0.056], "mug").eye(wall.touch([-0.0225, 0.0425, 0]), 0.0106).eye(wall.touch([0.0225, 0.0425, 0]), 0.0106);
  // They are only half open, and one less than that.
  toy.on("lids", [0, 0.049, 0.056], "mug");
  for (const [x, drop] of [[-0.0225, 0.001], [0.0225, -0.0012]] as const) toy.stick(new THREE.SphereGeometry(0.0129, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.05, 0.62, 0.66), "#f2ab1f", wall.touch([x, 0.0455 + drop, 0]), { roll: -x * 7 });
  toy.on("mouth", [0, 0.031, 0.0585], "mug").stick(new THREE.SphereGeometry(1, 11, 7).scale(0.0052, 0.0026, 0.0016), "#7a2b2b", wall.touch([0, 0.031, 0])).stick(new THREE.SphereGeometry(1, 8, 5).scale(0.0032, 0.0011, 0.0012), "#ff8a8a", { at: new THREE.Vector3(0, 0.0298, 0.0603), out: new THREE.Vector3(0, 0, 1) });

  toy.on("mug").print([0.062, 0.03], [150, 74], writing(["gm"], "#d8402f"), [0, 0.0755, RADIUS + 0.0004], { round: RADIUS });
  toy.print([0.07, 0.05], [104, 74], writing(["gn"], "#3f5fb5"), [0, 0.058, -RADIUS - 0.0004], { round: RADIUS, turn: Math.PI });
  toy.print([0.07, 0.07], [150, 150], paintedDuck, [0, 0.0192, 0], { tilt: -Math.PI / 2 });

  for (const [i, x] of [-0.016, 0.013].entries()) toy.on(`steam ${i}`, [x, 0.1, 0]).strand([[x, 0.102, 0], [x + 0.009, 0.118, 0.002], [x - 0.007, 0.137, -0.002], [x + 0.006, 0.153 - i * 0.01, 0.002], [x + 0.001, 0.164 - i * 0.01, 0]], (along) => 0.0062 * Math.sin(Math.PI * (0.12 + 0.88 * along)) + 0.0003, "#ffffff", { segments: 10, sides: 6 });
  toy.on("sun", [0, 0.1, 0]).ball([0.019, 0.019, 0.008], "#ffdf4f", [0, 0.1, 0], { around: 13 });
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    toy.ball([0.0036, 0.0072, 0.0032], "#ff9d3c", [Math.sin(angle) * 0.0285, 0.1 + Math.cos(angle) * 0.0285, 0], { lean: -angle, around: 6 });
  }
  for (const side of [-1, 1]) toy.ball([0.0021, 0.0026, 0.0016], INK, [side * 0.0068, 0.102, 0.0075], { around: 6 });
  toy.add(new THREE.TorusGeometry(0.0045, 0.0011, 4, 7, Math.PI).rotateZ(Math.PI), INK, [0, 0.0975, 0.0078]);

  return toy.finish((joint, { life, trick }) => {
    const yawn = hold(trick, 0.15, 1.75, 0.5);
    joint("mug").scale.set(1 - yawn * 0.035 + breathe(life, 0.004), 1 + yawn * 0.06 - 0.03 * hold(trick, 1.7, 2.2) + breathe(life, 0.006), 1 - yawn * 0.035);
    joint("mug").rotation.z = yawn * 0.05;
    joint("mouth").scale.set(1 + yawn * 0.75, 1 + yawn * 3.4, 1 + yawn * 0.4);
    // It is awake afterwards, for a while.
    const awake = rise(trick, 1.8, 2) * (1 - rise(trick, 4.1, 4.7));
    joint("eyes").scale.y = Math.min(blink(life, 3.9), 1 - yawn * 0.88) * (1 + awake * 0.12);
    joint("lids").position.y += awake * 0.0045 - yawn * 0.003;
    joint("lids").scale.y = 1 - awake * 0.35;
    const shines = rise(trick, 1.1, 1.8) * (1 - rise(trick, 4, 4.6));
    joint("sun").position.y += 0.052 * shines;
    joint("sun").scale.setScalar(Math.max(0.001, shines));
    joint("sun").rotation.z = trick * 0.22;
    for (let i = 0; i < 2; i++) {
      const steam = joint(`steam ${i}`);
      steam.scale.set((1 + breathe(life + i, 0.12, 3.1)) * (1 - 0.6 * shines), (1 + breathe(life + i * 1.3, 0.08, 4.1) + yawn * 0.12) * (1 - 0.72 * shines), 1);
      steam.position.x += (i ? 1 : -1) * 0.016 * shines;
      steam.rotation.z = breathe(life + i * 0.8, 0.07, 3.7);
    }
  }, { seconds: 4.8, still: 2.6, isStill });
};

function paintedDuck(context: CanvasRenderingContext2D, width: number, height: number): void {
  const [x, y, size] = [width / 2, height / 2, width / 100];
  context.fillStyle = "#f28a2c";
  context.strokeStyle = "#5c3a24";
  context.lineWidth = size * 3;
  const oval = (dx: number, dy: number, wide: number, high: number) => {
    context.beginPath();
    context.ellipse(x + dx * size, y + dy * size, wide * size, high * size, 0, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  };
  oval(24, -13, 11, 5);
  context.fillStyle = "#fff6df";
  oval(-6, 14, 27, 18);
  oval(8, -14, 16, 15);
  context.fillStyle = "#5c3a24";
  oval(12, -17, 0.8, 0.8);
}

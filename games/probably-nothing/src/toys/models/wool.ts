import * as THREE from "three";
import { Random } from "../../engine/math.ts";
import { FONTS } from "../../engine/text.ts";
import { SoftBody, type Where } from "../soft-body.ts";
import { blink, breathe, hold, INK, rise, SoftToy } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [WOOL, SHADE, LIGHT] = ["#f58a33", "#dd6a1f", "#ffa95a"];
const RADIUS = 0.071;
const MIDDLE: Where = [0, 0.079, 0];

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("felt");
  toy.on("ball", MIDDLE).add(new THREE.SphereGeometry(RADIUS, 14, 9), SHADE, MIDDLE);
  // Wound round and round, in bundles, as somebody does who counts to four and then turns it.
  const random = new Random("wool");
  for (const [i, [lean, tilt]] of [[0.35, 0.5], [-0.75, 0.25], [1.35, -0.3], [-0.25, -0.85], [0.95, 1.1]].entries()) {
    for (const row of [-1.5, -0.5, 0.5, 1.5]) {
      const off = row * 0.0128 + random.range(-0.0012, 0.0012);
      const reach = Math.sqrt(RADIUS ** 2 - off ** 2) + i * 0.0006;
      toy.add(new THREE.TorusGeometry(reach, 0.0062, 3, 19).translate(0, 0, off), [WOOL, LIGHT, WOOL, "#ee7c28"][(i + Math.round(row + 1.5)) % 4]!, MIDDLE, { tilt: tilt!, lean: lean!, turn: i * 1.1 });
    }
  }
  const front = new SoftBody([{ at: MIDDLE, size: [RADIUS + 0.0055, RADIUS + 0.0055, RADIUS + 0.0055] }], 0.09, WOOL);
  const face = (x: number, y: number) => front.touch([x, y, 0]);
  toy.on("eyes", [0, 0.073, 0.078], "ball").eye(face(-0.0245, 0.0735), 0.0132).eye(face(0.0245, 0.0735), 0.0132);
  toy.on("lids", [0, 0.084, 0.074], "ball");
  for (const x of [-0.0245, 0.0245]) toy.stick(new THREE.SphereGeometry(0.0156, 9, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1.04, 0.72, 0.68), LIGHT, face(x, 0.0785), { roll: -x * 7 });
  toy.on("ball").smile(face(0, 0.0605), 0.0066, INK, { thick: 0.26 });
  for (const side of [-1, 1]) toy.stick(new THREE.SphereGeometry(1, 8, 4).scale(0.0092, 0.006, 0.0022), "#ff8f7c", face(side * 0.043, 0.0575));
  // Hairs that nobody has ever got off anything.
  for (const [x, y, lean] of [[-0.05, 0.118, 0.5], [0.046, 0.12, -0.7], [0.012, 0.144, 0.1], [-0.022, 0.138, -0.3]] as const) toy.stick(new THREE.CylinderGeometry(0.0011, 0.0014, 0.018, 4).translate(0, 0.006, 0.004), "#fff8ec", front.touch([x, y, 0]), { roll: lean });

  // The little lamp is on behind its window, where the number is.
  const back: Where = [0, MIDDLE[1] + 0.004, -RADIUS - 0.0035];
  toy.stick(new THREE.SphereGeometry(1, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2).scale(0.0335, 0.0245, 0.0065), SHADE, { at: new THREE.Vector3(...back), out: new THREE.Vector3(0, 0, -1) });
  // As many bits of luck as they collected, and after that whatever comes.
  let number: number | null = null;
  toy.print([0.054, 0.036], [240, 160], (context, width, height) => {
    number = number === null ? 141416 : 100000 + Math.floor(Math.random() * 900000);
    const glow = context.createRadialGradient(width / 2, height / 2, 8, width / 2, height / 2, width / 2);
    for (const [at, color] of [[0, "#fffbe0"], [0.6, "#ffe88a"], [1, "#ffc94a"]] as const) glow.addColorStop(at, color);
    context.fillStyle = glow;
    context.beginPath();
    context.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#7c3312";
    context.font = `400 ${height * 0.46}px ${FONTS.hand}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(String(number), width / 2, height * 0.54);
  }, [back[0], back[1], back[2] - 0.0072], { turn: Math.PI });

  toy.on("tail", [0.052, 0.024, 0.02], "ball").strand([[0.046, 0.03, 0.02], [0.07, 0.012, 0.034], [0.092, 0.01, 0.022], [0.104, 0.026, 0.026], [0.096, 0.046, 0.034], [0.082, 0.04, 0.04]], (along) => 0.0062 - along * 0.0012, WOOL, { segments: 11, sides: 5 });
  toy.ball(0.0072, LIGHT, [0.082, 0.04, 0.04], { around: 7 });

  return toy.finish((joint, { life, trick }) => {
    // Half round, so that the window looks out, and after a while the other half.
    const round = (rise(trick, 0.1, 1.1) + rise(trick, 2.5, 3.5)) / 2;
    const rolls = Math.sin(round * Math.PI * 4);
    joint("ball").quaternion.setFromEuler(new THREE.Euler(0, round * Math.PI * 2, rolls * 0.3 + breathe(life, 0.03, 4.7)));
    joint("ball").position.y += Math.abs(rolls) * 0.012;
    joint("tail").rotation.y = breathe(life, 0.16, 2.6) - rolls * 0.4;
    const awake = hold(trick, 0.1, 4.2, 0.3);
    joint("lids").position.y += awake * 0.005;
    joint("lids").scale.y = 1 - awake * 0.4;
    joint("eyes").scale.y = blink(life, 5.7);
  }, { seconds: 4.3, still: 1.8, isStill, drawAgain: true });
};

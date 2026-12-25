import * as THREE from "three";
import { breathe, hold, SoftToy, SUNLIT, writing } from "../soft-toy.ts";
import type { MakeToy } from "../toy-model.ts";

const [YELLOW, CREAM, RED] = ["#ffc93c", "#fff3dc", "#d8402f"];
const RADIUS = 0.064;

export const make: MakeToy = (_, isStill) => {
  const toy = new SoftToy("matt");
  toy.on("mug", [0, 0, 0]);
  toy.lathe([[0, 0.002], [0.05, 0], [0.058, 0.004], [0.063, 0.014], [RADIUS, 0.026], [RADIUS, 0.112]], YELLOW, [0, 0, 0], { around: 40 });
  toy.lathe([[RADIUS, 0.111], [0.0655, 0.114], [0.065, 0.121], [0.0615, 0.125], [0.057, 0.124], [0.0545, 0.12], [0.054, 0.102]], CREAM, [0, 0, 0], { around: 40 });
  toy.lathe([[0.054, 0.104], [0, 0.104]], "#8a5a3c", [0, 0, 0], { around: 40 });
  // A handle for a whole fist.
  toy.add(new THREE.TorusGeometry(0.031, 0.0115, 12, 24, Math.PI * 1.3).rotateZ(-Math.PI * 0.65).scale(1, 1.1, 1.1), YELLOW, [0.075, 0.063, 0]);
  toy.print([0.105, 0.068], [256, 128], writing(["gm"], RED), [0, 0.064, RADIUS + 0.0005], { round: RADIUS });
  toy.print([0.105, 0.068], [256, 128], writing(["gn"], RED), [0, 0.064, -RADIUS - 0.0005], { round: RADIUS, turn: Math.PI });
  toy.on("steam", [0, 0.108, 0]).strand([[-0.004, 0.112, 0], [0.01, 0.13, 0], [-0.004, 0.15, 0], [0.006, 0.17, 0], [0.002, 0.182, 0]], (along) => 0.0068 * Math.sin(Math.PI * (0.1 + 0.9 * along)) + 0.0004, SUNLIT.white, { segments: 20, sides: 9 });

  return toy.finish((joint, { life, trick }) => {
    joint("mug").rotation.y = Math.PI * hold(trick, 0.05, 2.9, 0.7);
    joint("steam").rotation.z = breathe(life, 0.06, 3.7);
  }, { seconds: 3, still: 1.5, isStill });
};

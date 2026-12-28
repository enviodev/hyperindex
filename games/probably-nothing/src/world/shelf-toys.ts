import * as THREE from "three";
import { ball, disc, evenly, HAND_INK, hoop, lying, painted, roundedBox, softBox, stitched, upright } from "./toy-shapes.ts";

// ---- Toys that stand for a record ----
// About 0.4 m tall, with whatever they look at along +z.


export const till = () => stitched([
  painted(softBox(0.46, 0.24, 0.36, 0, 0.13, 0, 0.07), "#f7cf5a"), painted(softBox(0.38, 0.05, 0.03, 0, 0.07, 0.175), "#f3e3c3"), painted(ball(0.022, 0, 0.07, 0.2), "#ee7f6d"),
  painted(softBox(0.34, 0.2, 0.15, 0, 0.32, -0.07, 0.06), "#f3e3c3"), painted(softBox(0.27, 0.12, 0.02, 0, 0.33, 0.008), "#3f6f62"), ...[-0.075, 0, 0.075].map((x) => painted(softBox(0.04, 0.065, 0.012, x, 0.33, 0.02), "#fff6e4")), painted(disc(0.055, 0.05, 0, 0.17, 0.185), "#ee7f6d"), painted(ball(0.05, 0.27, 0.25, -0.02), "#7fc4ae"),
]);
export const laptop = () => stitched([
  painted(softBox(0.46, 0.08, 0.32, 0, 0.04, 0.03, 0.036), "#8fd0bd"), painted(softBox(0.36, 0.03, 0.2, 0, 0.078, 0.05), "#f3e3c3"),
  ...[painted(softBox(0.46, 0.34, 0.08, 0, 0.17, 0, 0.036), "#a9dccb"), painted(softBox(0.38, 0.25, 0.03, 0, 0.175, 0.034), "#fff3da"), ...[0.235, 0.185, 0.135].map((y, i) => painted(softBox(0.26 - i * 0.07, 0.022, 0.012, i * -0.035, y, 0.052), "#7fa99c"))].map((part) => part.rotateX(-0.28).translate(0, 0.06, -0.12)),
]);
/** The yellow sign for a floor that is wet. */
export const wetFloorSign = () => stitched([
  ...[painted(softBox(0.36, 0.5, 0.06, 0, 0.26, 0, 0.028), "#f7cf4a"), painted(softBox(0.055, 0.2, 0.02, 0, 0.32, 0.032), "#dd5f4c"), painted(ball(0.034, 0, 0.16, 0.034, [1, 1, 0.5]), "#dd5f4c")].map((part) => part.rotateX(-0.2).translate(0, 0, 0.09)),
  painted(softBox(0.36, 0.5, 0.06, 0, 0.26, 0, 0.028).rotateX(0.2).translate(0, 0, -0.09), "#efb93c"),
]);
/** Its cloth is the colour of the instance. */
export const trunk = () => stitched([
  softBox(0.5, 0.34, 0.24, 0, 0.2, 0, 0.085), painted(softBox(0.52, 0.045, 0.255, 0, 0.23, 0, 0.02), "#f3e3c3"),
  ...[-1, 1].flatMap((side) => [painted(softBox(0.06, 0.355, 0.26, side * 0.15, 0.2, 0, 0.025), "#c98d5c"), painted(ball(0.045, side * 0.17, 0.03, 0), "#c98d5c")]),
  painted(disc(0.055, 0.04, 0, 0.23, 0.135), "#f7cf5a"), painted(new THREE.TorusGeometry(0.07, 0.022, 7, 16, Math.PI).translate(0, 0.365, 0), "#c98d5c"),
]);
/** Its foil is the colour of the instance. Somebody couldn't wait. */
export const chocolateCoin = () => stitched([
  disc(0.21, 0.075, 0, 0.27, 0), ...Array.from({ length: 20 }, (_, i) => i / 20 * Math.PI * 2).filter((turn) => turn < 0.45 || turn > 1.35).map((turn) => ball(0.026, Math.cos(turn) * 0.207, 0.27 + Math.sin(turn) * 0.207, 0, [1, 1, 1.5])),
  painted(disc(0.17, 0.092, 0, 0.27, 0), "#f7cf5a"), painted(ball(0.088, 0.13, 0.445, 0, [1, 0.9, 0.62]), "#6b3d28"), painted(ball(0.05, 0.055, 0.45, 0, [1, 0.8, 1.05]), "#7d4a32"),
  ...Array.from({ length: 5 }, (_, i) => painted(softBox(0.034, 0.1, 0.02, 0, 0.045, 0.05).rotateZ((i / 5) * Math.PI * 2).translate(-0.01, 0.255, 0), "#fff3da")),
  painted(softBox(0.3, 0.075, 0.17, 0, 0.035, 0, 0.025), "#c98d5c"),
]);
export const alarmClock = () => stitched([
  painted(disc(0.19, 0.15, 0, 0.22, 0), "#7fb8dc"), painted(new THREE.TorusGeometry(0.18, 0.035, 8, 26).translate(0, 0.22, 0.06), "#7fb8dc"), painted(disc(0.16, 0.02, 0, 0.22, 0.078), "#fff3da"),
  painted(softBox(0.022, 0.1, 0.015, 0, 0.262, 0.09), "#dd5f4c"), painted(softBox(0.075, 0.022, 0.015, 0.03, 0.22, 0.09), "#dd5f4c"), painted(ball(0.018, 0, 0.22, 0.095), HAND_INK),
  ...[[0, 0.125], [0, -0.125], [0.125, 0], [-0.125, 0]].map(([x, y]) => painted(ball(0.012, x!, 0.22 + y!, 0.088), HAND_INK)),
  ...[-1, 1].flatMap((side) => [painted(ball(0.075, side * 0.12, 0.415, 0, [1, 0.75, 1]).rotateZ(side * -0.12), "#f7cf5a"), painted(ball(0.045, side * 0.11, 0.03, 0.02), "#c98d5c")]),
]);
/** Four fat rolls round a picture, 0.42 m by 0.52 with its middle 0.38 m up. */
export const pictureFrame = () => stitched([
  ...[-1, 1].flatMap((side) => [new THREE.CapsuleGeometry(0.055, 0.52, 4, 10).translate(side * 0.235, 0.383, 0), new THREE.CapsuleGeometry(0.055, 0.42, 4, 10).rotateZ(Math.PI / 2).translate(0, 0.383 + side * 0.285, 0)]).map((roll) => painted(roll, "#f7cf5a")),
  ...[-1, 1].flatMap((x) => [-1, 1].map((y) => painted(ball(0.075, x * 0.235, 0.383 + y * 0.285, 0), "#f0b84a"))),
]);

// ---- Toys that only stand about on a shelf ----
// About 0.3 m tall. What isn't painted has the colour of the one that stands there.


export const spinningTop = () => stitched([
  upright(0.15, 0.09, 0, 0.17, 0, 0.17), painted(upright(0.02, 0.13, 0, 0.065, 0, 0.15), "#f7cf5a"), painted(upright(0.17, 0.05, 0, 0.235, 0, 0.05), "#fff3da"), painted(upright(0.02, 0.1, 0, 0.3, 0), "#c98d5c"), painted(ball(0.035, 0, 0.36, 0), "#dd5f4c"),
]);
export const stackingRings = () => stitched([
  painted(upright(0.17, 0.04, 0, 0.02, 0), "#c98d5c"), painted(upright(0.03, 0.34, 0, 0.19, 0), "#f3e3c3"), lying(0.11, 0.045, 0.085), painted(lying(0.09, 0.042, 0.165), "#f7cf5a"), painted(lying(0.07, 0.038, 0.24), "#7fb8dc"), painted(ball(0.055, 0, 0.33, 0), "#dd5f4c"),
]);
export const toyCar = () => stitched([
  softBox(0.4, 0.11, 0.2, 0, 0.12, 0, 0.04), painted(softBox(0.2, 0.11, 0.17, -0.02, 0.215, 0, 0.04), "#cfe6f2"), painted(softBox(0.21, 0.025, 0.18, -0.02, 0.275, 0), "#fff3da"),
  ...[-0.12, 0.12].flatMap((x) => [-0.1, 0.1].flatMap((z) => [painted(disc(0.055, 0.04, x, 0.055, z), HAND_INK), painted(disc(0.025, 0.05, x, 0.055, z), "#f7cf5a")])), painted(ball(0.022, 0.2, 0.13, 0.06), "#fff6c8"), painted(ball(0.022, 0.2, 0.13, -0.06), "#fff6c8"),
]);
export const abacus = () => stitched([
  ...[-1, 1].map((side) => painted(softBox(0.03, 0.36, 0.05, side * 0.19, 0.18, 0), "#c98d5c")), ...[0.02, 0.35].map((y) => painted(softBox(0.41, 0.03, 0.05, 0, y, 0), "#c98d5c")),
  ...[0.1, 0.18, 0.26].flatMap((y, row) => [painted(new THREE.CylinderGeometry(0.006, 0.006, 0.38, 6).rotateZ(Math.PI / 2).translate(0, y, 0), HAND_INK), ...[-0.14, -0.08, 0.02 + row * 0.03, 0.14].map((x) => painted(ball(0.029, x, y, 0, [0.8, 1.2, 1.2]), ["#dd5f4c", "#f7cf5a", "#7fb8dc"][row]!))]),
]);
/** A die of the kind that decides things. */
export const dice = () => stitched([
  roundedBox(0.2, 0.2, 0.2, 0.035, 1, 3).translate(0, 0.1, 0),
  ...[[-0.05, 0.05], [0.05, 0.15], [0, 0.1]].map(([x, y]) => painted(disc(0.018, 0.008, x!, y!, 0.1), "#fff6e4")), ...[[-0.05, -0.05], [0.05, 0.05], [-0.05, 0.05], [0.05, -0.05]].map(([x, z]) => painted(upright(0.018, 0.008, x!, 0.2, z!), "#fff6e4")), ...[[0.05, -0.05], [0.15, 0.05]].map(([y, z]) => painted(new THREE.CylinderGeometry(0.018, 0.018, 0.008, 12).rotateZ(Math.PI / 2).translate(0.1, y!, z!), "#fff6e4")),
]);
export const gavel = () => stitched([
  painted(upright(0.14, 0.045, 0, 0.022, 0), "#8a5a3a"), painted(new THREE.CylinderGeometry(0.018, 0.024, 0.36, 10).rotateZ(Math.PI / 2 - 0.35).translate(0.12, 0.17, 0), "#c98d5c"), disc(0.07, 0.2, -0.04, 0.12, 0), ...[-0.07, 0.07].map((z) => painted(disc(0.077, 0.03, -0.04, 0.12, z), "#f7cf5a")),
]);
export const pocketWatch = () => stitched([
  disc(0.14, 0.05, 0, 0.16, 0), painted(disc(0.115, 0.055, 0, 0.16, 0.003), "#fff6e4"), painted(softBox(0.014, 0.08, 0.01, 0, 0.19, 0.034), HAND_INK), painted(softBox(0.06, 0.014, 0.01, 0.025, 0.16, 0.034), HAND_INK), painted(hoop(0.04, 0.012, 0, 0.345, 0), "#f0b84a"), painted(upright(0.022, 0.04, 0, 0.31, 0), "#f0b84a"), painted(softBox(0.16, 0.03, 0.12, 0, 0.015, 0), "#8a5a3a"),
]);
export const yoyo = () => stitched([disc(0.12, 0.05, 0, 0.125, 0.04), disc(0.12, 0.05, 0, 0.125, -0.04), painted(disc(0.03, 0.14, 0, 0.125, 0), "#f7cf5a"), painted(new THREE.TorusGeometry(0.09, 0.008, 5, 26).rotateX(Math.PI / 2).translate(0.13, 0.012, 0.09), "#fff6e4")]);
export const xylophone = () => stitched([
  ...[-1, 1].map((side) => painted(softBox(0.42, 0.04, 0.03, 0, 0.03, side * 0.07).rotateY(side * 0.09), "#c98d5c")), ...["#dd5f4c", "#f0a04b", "#f7cf5a", "#7fc4ae", "#7fb8dc", "#a68be0"].map((color, i) => painted(softBox(0.052, 0.022, 0.3 - i * 0.026, -0.165 + i * 0.066, 0.062, 0), color)), new THREE.CylinderGeometry(0.01, 0.01, 0.3, 8).rotateZ(1.3).translate(0, 0.1, 0.06), ball(0.032, 0.14, 0.14, 0.06),
]);
export const bowlOfMilk = () => stitched([upright(0.09, 0.1, 0, 0.05, 0, 0.16), painted(upright(0.14, 0.012, 0, 0.097, 0), "#fffdf6"), painted(softBox(0.13, 0.05, 0.01, 0, 0.05, 0.128), "#fff3da")]);
export const jamJar = () => stitched([upright(0.1, 0.19, 0, 0.1, 0), painted(upright(0.108, 0.045, 0, 0.215, 0), "#fff3da"), painted(upright(0.112, 0.02, 0, 0.2, 0), "#dd5f4c"), painted(softBox(0.12, 0.08, 0.012, 0, 0.1, 0.1), "#fff6e4"), painted(softBox(0.08, 0.012, 0.014, 0, 0.115, 0.104), HAND_INK), painted(softBox(0.05, 0.012, 0.014, 0, 0.088, 0.104), HAND_INK)]);
export const whisk = () => stitched([painted(upright(0.09, 0.03, 0, 0.015, 0), "#c98d5c"), upright(0.022, 0.16, 0, 0.1, 0), ...evenly(4, (turn) => painted(new THREE.TorusGeometry(0.065, 0.007, 5, 20).scale(1, 1.5, 1).rotateY(turn / 2).translate(0, 0.27, 0), "#d8dfe8"))]);
export const scales = () => stitched([
  painted(upright(0.1, 0.035, 0, 0.018, 0), "#8a5a3a"), painted(upright(0.016, 0.32, 0, 0.18, 0), "#f0b84a"), painted(new THREE.CylinderGeometry(0.012, 0.012, 0.36, 8).rotateZ(0.2 - Math.PI / 2).translate(0, 0.33, 0), "#f0b84a"), painted(ball(0.028, 0, 0.35, 0), "#f0b84a"),
  ...[-1, 1].flatMap((side) => [upright(0.045, 0.03, side * 0.175, 0.15 + side * 0.035, 0, 0.085), ...[-0.06, 0.06].map((x) => painted(new THREE.CylinderGeometry(0.004, 0.004, 0.18, 4).rotateZ(x * 5).translate(side * 0.175 + x / 2, 0.24 + side * 0.035, 0), HAND_INK))]),
]);
export const paintPot = () => stitched([painted(upright(0.1, 0.17, 0, 0.085, 0), "#e8e2d4"), upright(0.092, 0.02, 0, 0.172, 0), softBox(0.05, 0.09, 0.012, 0.03, 0.12, 0.1), painted(new THREE.CylinderGeometry(0.014, 0.012, 0.26, 8).rotateZ(-0.35).translate(0.03, 0.27, 0), "#c98d5c"), painted(new THREE.CylinderGeometry(0.024, 0.02, 0.05, 8).rotateZ(-0.35).translate(-0.02, 0.18, 0), "#d8dfe8")]);
export const trumpet = () => stitched([
  new THREE.CylinderGeometry(0.018, 0.018, 0.34, 10).rotateZ(Math.PI / 2).translate(-0.05, 0.2, 0), new THREE.CylinderGeometry(0.1, 0.02, 0.14, 18).rotateZ(-Math.PI / 2).translate(0.17, 0.2, 0), painted(ball(0.03, -0.23, 0.2, 0), "#fff3da"), hoop(0.05, 0.014, -0.02, 0.14, 0), ...[-0.06, 0, 0.06].map((x) => painted(upright(0.013, 0.08, x - 0.03, 0.25, 0), "#fff3da")), painted(softBox(0.2, 0.09, 0.1, 0, 0.045, 0), "#8a5a3a"),
]);
export const toyBoat = () => stitched([
  softBox(0.38, 0.1, 0.16, 0, 0.07, 0, 0.045), painted(softBox(0.34, 0.02, 0.13, 0, 0.125, 0), "#e9c48e"), painted(upright(0.01, 0.34, 0.02, 0.3, 0), "#8a5a3a"),
  painted(new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(0, 0).lineTo(0.15, 0.01).quadraticCurveTo(0.09, 0.14, 0, 0.27).closePath(), { depth: 0.012, bevelEnabled: false }).translate(0.035, 0.17, 0), "#fff6e4"), painted(new THREE.ExtrudeGeometry(new THREE.Shape().moveTo(0, 0).lineTo(-0.11, 0.01).quadraticCurveTo(-0.07, 0.1, 0, 0.2).closePath(), { depth: 0.012, bevelEnabled: false }).translate(0.005, 0.17, 0), "#f5b0b8"),
]);
export const fan = () => stitched([
  painted(upright(0.1, 0.035, 0, 0.018, 0), "#5a6484"), painted(upright(0.02, 0.1, 0, 0.08, 0), "#5a6484"), hoop(0.14, 0.014, 0, 0.27, 0.02), hoop(0.14, 0.014, 0, 0.27, -0.02), painted(ball(0.035, 0, 0.27, 0), "#f7cf5a"),
  ...evenly(4, (turn) => painted(softBox(0.055, 0.1, 0.012, 0, 0.07, 0).rotateZ(turn + 0.3).translate(0, 0.27, 0), "#fff6e4")),
]);
export const snowGlobe = () => stitched([
  upright(0.13, 0.06, 0, 0.03, 0, 0.11), painted(ball(0.13, 0, 0.16, 0), "#dbeaf8"), painted(new THREE.ConeGeometry(0.05, 0.11, 12).translate(0, 0.16, 0.105), "#4f9a72"), painted(softBox(0.14, 0.03, 0.02, 0, 0.095, 0.11), "#ffffff"), ...evenly(6, (turn, i) => painted(ball(0.01, Math.cos(turn) * 0.09, 0.2 + (i % 3) * 0.03, 0.09 - Math.abs(Math.sin(turn)) * 0.02), "#ffffff")),
]);
export const umbrellaStand = () => stitched([upright(0.08, 0.2, 0, 0.1, 0, 0.1), painted(upright(0.09, 0.012, 0, 0.2, 0), HAND_INK), painted(new THREE.ConeGeometry(0.05, 0.24, 9).rotateX(Math.PI).rotateZ(0.2).translate(0.02, 0.26, 0), "#7fb8dc"), painted(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 6).rotateZ(0.2).translate(-0.02, 0.42, 0), "#8a5a3a")]);
export const stamp = () => stitched([softBox(0.2, 0.05, 0.12, 0, 0.045, 0), painted(softBox(0.19, 0.02, 0.11, 0, 0.01, 0), HAND_INK), painted(upright(0.025, 0.13, 0, 0.13, 0, 0.018), "#c98d5c"), painted(ball(0.045, 0, 0.21, 0), "#c98d5c")]);
export const toyTelephone = () => stitched([
  softBox(0.26, 0.13, 0.2, 0, 0.065, 0, 0.05), painted(new THREE.CylinderGeometry(0.075, 0.075, 0.02, 18).rotateX(Math.PI / 2 - 0.5).translate(0, 0.1, 0.09), "#fff6e4"), ...evenly(8, (turn) => painted(ball(0.012, Math.cos(turn) * 0.052, 0.107 + Math.sin(turn) * 0.045, 0.1 - Math.sin(turn) * 0.024), HAND_INK)),
  painted(new THREE.CylinderGeometry(0.022, 0.022, 0.24, 10).rotateZ(Math.PI / 2).translate(0, 0.19, -0.02), "#dd5f4c"), ...[-1, 1].map((side) => painted(ball(0.045, side * 0.13, 0.17, -0.02, [1, 0.9, 1]), "#dd5f4c")),
]);
export const rocket = () => stitched([
  upright(0.075, 0.2, 0, 0.17, 0), painted(new THREE.ConeGeometry(0.075, 0.13, 18).translate(0, 0.335, 0), "#dd5f4c"), painted(disc(0.035, 0.02, 0, 0.2, 0.07), "#cfe6f2"), painted(hoop(0.036, 0.009, 0, 0.2, 0.08), "#f7cf5a"), painted(upright(0.05, 0.05, 0, 0.05, 0, 0.065), "#5a6484"), ...evenly(3, (turn) => painted(softBox(0.07, 0.12, 0.02, 0.095, 0.07, 0).rotateY(turn + 0.5), "#dd5f4c")),
]);
export const teapot = () => stitched([ball(0.13, 0, 0.13, 0, [1.05, 0.9, 1.05]), painted(upright(0.075, 0.02, 0, 0.245, 0), "#fff3da"), painted(ball(0.025, 0, 0.275, 0), "#dd5f4c"), new THREE.CylinderGeometry(0.018, 0.035, 0.15, 10).rotateZ(-0.8).translate(0.17, 0.17, 0), hoop(0.06, 0.016, -0.155, 0.14, 0), painted(lying(0.135, 0.01, 0.13), "#fff3da")]);
export const padlock = () => stitched([softBox(0.22, 0.18, 0.09, 0, 0.09, 0, 0.035), painted(new THREE.TorusGeometry(0.07, 0.02, 8, 18, Math.PI).translate(0, 0.21, 0), "#c4ccd8"), ...[-0.07, 0.07].map((x) => painted(upright(0.02, 0.05, x, 0.19, 0), "#c4ccd8")), painted(disc(0.024, 0.01, 0, 0.105, 0.046), HAND_INK), painted(softBox(0.016, 0.05, 0.01, 0, 0.075, 0.046), HAND_INK)]);
export const torch = () => stitched([disc(0.045, 0.24, 0, 0.09, -0.04), new THREE.CylinderGeometry(0.09, 0.05, 0.09, 18).rotateX(Math.PI / 2).translate(0, 0.09, 0.12), painted(disc(0.08, 0.012, 0, 0.09, 0.166), "#fff6c8"), painted(softBox(0.03, 0.02, 0.06, 0, 0.142, -0.02), "#dd5f4c")]);

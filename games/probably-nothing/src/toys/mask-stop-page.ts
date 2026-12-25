import "@fontsource/barlow-condensed/600.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import * as THREE from "three";
import { GameAudio } from "../engine/audio.ts";
import "../engine/cartoon.ts";
import { Gfx, type Quality } from "../engine/gfx.ts";
import { Input } from "../engine/input.ts";
import { smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import { place } from "../world/assets.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { board, PAINT, plain, put, Workbench } from "../world/workshop.ts";
import type { Holding } from "./before-eyes.ts";
import { MaskOn } from "./mask-on.ts";
import { MaskStop, STOPS_BEFORE } from "./mask-stop.ts";
import type { MaskId } from "./masks.ts";

// The dressing-up corner by itself, and a ride with a mask on: see toys.html for what to put behind the question mark.

const query = new URLSearchParams(location.search);
document.body.style.overflow = "hidden";
document.body.style.touchAction = "none";
const canvas = document.createElement("canvas");
Object.assign(canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", touchAction: "none" });
const spoken = Object.assign(document.createElement("div"), { id: "spoken" });
spoken.setAttribute("role", "log");
spoken.setAttribute("aria-live", "polite");
const forReaders = Object.assign(document.createElement("style"), { textContent: "#spoken, .for-screen-readers { position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }" });
document.body.append(canvas, spoken, forReaders);
await document.fonts.load(`400 40px ${FONTS.hand}`);

const gfx = new Gfx(canvas);
gfx.setQuality((query.get("quality") ?? "medium") as Quality, true);
if (query.has("calm")) gfx.reducedMotion = true;
const input = new Input(canvas);
const audio = new GameAudio(new AudioContext());
const wake = () => void audio.context.resume();
addEventListener("pointerdown", wake);
addEventListener("keydown", wake);
line.off();
hallLamps.on = false;

/** As in the wagon. */
const EYES = { x: 0, y: 1.72, z: 0.55 };
const scene = new THREE.Scene();
scene.background = new THREE.Color("#a8d3dd");
const hall = new Workbench("page").add("paint", put(plain(new THREE.PlaneGeometry(6.2, 16)), 0, 0, -5, { tilt: -Math.PI / 2 }), "#e8b878", 0).add("paint", put(plain(new THREE.PlaneGeometry(6.2, 3.4)), 0, 1.7, -11), "#8fc9d6", 0);
for (const side of [-1, 1]) hall.add("paint", put(plain(new THREE.PlaneGeometry(16, 3.4)), side * 3.1, 1.7, -5, { turn: (-side * Math.PI) / 2 }), "#f6d9a4", 0).add("wood", put(board(0.08, 0.08, 16), side * 0.5, 0.04, -5));
for (let i = 0; i < 16; i++) hall.add("wood", put(board(1.4, 0.05, 0.22), 0, 0.025, 1.5 - i * 0.85));
for (const [i, color] of [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.pink, PAINT.green, PAINT.blue].entries()) hall.add("paint", put(board(0.6, 0.6, 0.6, 0.06), (i % 2 ? 1 : -1) * (1.7 + (i % 3) * 0.25), 0.3, -4 - i * 1.1, { turn: i * 0.7 }), color, 0);
const wagon = new Workbench("wagon").add("paint", put(board(1.3, 0.5, 0.06, 0.02), 0, 0.75, -1.2), PAINT.red, 0).add("wood", put(board(1.36, 0.06, 0.5, 0.02), 0, 1.02, -1));
const [hallModel, wagonModel, duck] = await Promise.all([hall.glue(), wagon.glue(), place("rubber_duck_toy", { height: 0.16 })]);
duck.position.set(0.28, 1.05, -0.95);
duck.rotation.y = -0.35;
const cart = new THREE.Group().add(wagonModel, duck);
scene.add(hallModel, cart);
const sun = new THREE.DirectionalLight("#fff0d2", 3);
sun.position.set(-1.5, 4, 1.5);
sun.target.position.set(0, 1, -2);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(1024);
Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.1, far: 9 });
sun.shadow.normalBias = 0.01;
scene.add(sun, sun.target, new THREE.HemisphereLight("#fffaf0", "#e2c49a", 1.7));

const { camera } = gfx;
const setLens = () => {
  camera.fov = 62 + Math.max(0, Math.min(16, (1.5 - camera.aspect) * 14));
  camera.updateProjectionMatrix();
};
let rolled = 0;
/** Along the line, as the wagon would. */
const look = () => {
  setLens();
  const z = -smoothstep(0, 1, rolled) * 4.5;
  cart.position.z = z;
  camera.position.set(EYES.x, EYES.y, EYES.z + z);
  camera.rotation.x = -0.03;
  camera.updateMatrixWorld();
};
look();

const holding: Holding = { gfx, input, audio, scene, eyes: camera, fov: () => camera.fov, speech: () => 0, address: "envio.dev/probably-nothing", linkTo: (id) => `https://envio.dev/probably-nothing/${id}` };
const worn = query.get("mask") as MaskId | null;
const mask = new MaskOn({ holding, worn: query.has("stop") ? null : worn, duck });
let stop: MaskStop | null = null;
let isRolling = false;
if (query.has("stop")) {
  stop = await MaskStop.load({ holding, worn });
  stop.group.position.z = EYES.z - STOPS_BEFORE;
  scene.add(stop.group);
  stop.begin();
  stop.onGoOn = () => {
    isRolling = true;
    mask.wear(stop!.worn!);
  };
}

function step(dt: number): void {
  if (isRolling && stop!.isOver) rolled = Math.min(1, rolled + dt / 5);
  look();
  stop?.update(dt);
  mask.isAtMirror = stop !== null && !stop.isOver;
  mask.update(dt);
  // Anywhere on the ride: a press does what the mask does.
  if ((stop === null || stop.isOver) && (input.justReleased("press") || input.justPressed("fast"))) mask.trick();
  gfx.advance(dt);
  input.endFrame();
}
function draw(dt: number): void {
  gfx.render(dt);
  stop?.afterPicture(dt);
}
let last = performance.now();
/** Whoever takes pictures of it lets the time go by himself: a slow machine can't show how long things take. */
const isByHand = query.has("byhand");
const frame = (now: number) => {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (let left = dt; left > 1e-6; left -= 1 / 30) step(Math.min(left, 1 / 30));
  draw(dt);
};
gfx.aperture = 0.1;
await gfx.prepare(scene);
gfx.setScene(scene, 1);
gfx.cut(1);
draw(0);
if (!isByHand) requestAnimationFrame(frame);
Object.assign(window, { bench: { gfx, input, mask, step, draw, get stop() { return stop; } } });
document.body.dataset["ready"] = "true";

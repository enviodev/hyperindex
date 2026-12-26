import "@fontsource/patrick-hand/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import * as THREE from "three";
import { CHAPTERS, specFor } from "../../shared/chapters.ts";
import { JAR_WORDS, TOY_PICTURES } from "../../shared/indexer-toy.ts";
import { Backend, type IndexerRun } from "../data/backend.ts";
import { GameAudio } from "../engine/audio.ts";
import "../engine/cartoon.ts";
import { Gfx, type Quality } from "../engine/gfx.ts";
import { FONTS } from "../engine/text.ts";
import { Input } from "../engine/input.ts";
import { Hands } from "../play/hands.ts";
import { wrongLine } from "../story/lines.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { board, plain, put, Workbench } from "../world/workshop.ts";
import { drawChoice, drawJar } from "./indexer-toy-pictures.ts";
import { IndexerToy } from "./indexer-toy.ts";

// The toy by itself, for whoever is working on it. The real thing stands in the room: see cabin.ts.

const query = new URLSearchParams(location.search);
const chapter = CHAPTERS.find(({ id }) => id === (query.get("chapter") ?? "kitties"))!;
const canvas = document.createElement("canvas");
canvas.className = "toy";
document.body.append(canvas);
if (query.has("pictures")) {
  await document.fonts.load(`400 40px ${FONTS.hand}`);
  document.body.className = "pictures";
  document.body.replaceChildren(...TOY_PICTURES.map((picture) => drawChoice(picture, picture)), ...(["count", "unique", "sum"] as const).map((kind) => drawJar(kind, JAR_WORDS[kind])));
  document.body.dataset["ready"] = "true";
  // Nothing else is wanted then.
  await new Promise(() => {});
}

const gfx = new Gfx(canvas);
gfx.setQuality((query.get("quality") ?? "medium") as Quality, true);
if (query.has("calm")) gfx.reducedMotion = true;
const input = new Input(canvas);
const audio = new GameAudio(new AudioContext());
const wake = () => void audio.context.resume();
addEventListener("pointerdown", wake);
addEventListener("keydown", wake);
const backend = await Backend.connect();
line.off();
hallLamps.on = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color("#5c3d28");
scene.add(await new Workbench("page").add("wood", put(board(3, 0.04, 1.4, 0.01), 0, -0.02, 0)).add("paint", put(plain(new THREE.PlaneGeometry(6, 5)), 0, 1.2, -0.7), "#c99f6e").glue());
const sun = new THREE.DirectionalLight("#ffe2b0", 3.4);
sun.position.set(-1.6, 3, 1.9);
sun.target.position.set(0, 1.2, 0);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(2048);
Object.assign(sun.shadow.camera, { left: -1, right: 1, top: 1.4, bottom: -0.6, near: 0.1, far: 6 });
sun.shadow.normalBias = 0.004;
scene.add(sun, sun.target, new THREE.HemisphereLight("#ffe9cf", "#8a5b3a", 0.75));

const answers: { answer: string; isRight: boolean; seconds: number }[] = [];
let builtAt = 0;
const toy = await IndexerToy.load<IndexerRun>(audio, chapter, {
  build: async (picks) => {
    builtAt = performance.now();
    return backend.deploy(specFor(chapter, picks, await backend.head()));
  },
  answered: (run, isRight) => answers.push({ answer: run.progress.answer, isRight, seconds: (performance.now() - builtAt) / 1000 }),
  whyWrong: (picks) => wrongLine(chapter.id, picks),
}, gfx.reducedMotion);
scene.add(toy.group);
toy.isHeld = true;
const hands = new Hands({ scene, camera: gfx.camera, input, audio });
for (const grip of toy.grips) hands.add(grip);
// Two misses make it wider, for good: here that would be as wide as the toy.
hands.onCatchRadius = () => (hands.catchRadius = toy.catchRadius * 1.5);
input.onKey = (event) => (event.key === "Escape" ? void toy.back() : toy.key(event));

function step(dt: number): void {
  hands.choose();
  const { camera } = gfx;
  camera.fov = 62 + Math.max(0, Math.min(16, (1.5 - camera.aspect) * 14));
  camera.updateProjectionMatrix();
  camera.position.set(0, 1.25, 1.2);
  camera.updateMatrixWorld();
  toy.hold(camera, dt);
  hands.catchRadius = Math.min(hands.catchRadius, toy.catchRadius * 1.5);
  hands.breathing = toy.breathing;
  const { touches } = hands;
  hands.update(dt);
  if (input.justPressed("press") && hands.touches === touches && !hands.claimed) toy.pressed(input.finger, gfx.camera);
  toy.update(dt);
  gfx.looksAt = { as: "held", on: toy, distance: toy.distance };
  gfx.advance(dt);
  input.endFrame();
}
let last = 0;
let calls = 0;
let isStill = false;
/** Lets time go by as fast as it does, without a picture: a slow machine can't show how long things take. */
async function play(seconds: number): Promise<void> {
  isStill = true;
  let done = 0;
  for (const from = performance.now(); done < seconds; await new Promise((after) => setTimeout(after, 8))) {
    for (const now = (performance.now() - from) / 1000; done < now; done += 1 / 60) step(1 / 60);
  }
  isStill = false;
}
const frame = (now: number) => {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (isStill) return;
  for (let left = dt; left > 1e-6; left -= 1 / 30) step(Math.min(left, 1 / 30));
  gfx.renderer.info.autoReset = false;
  gfx.renderer.info.reset();
  gfx.render(dt);
  calls = gfx.renderer.info.render.calls;
};
await gfx.prepare(scene);
gfx.setScene(scene, 1);
gfx.cut(1);
requestAnimationFrame(frame);
Object.assign(window, { bench: { toy, hands, gfx, input, backend, answers, step, play, scene, calls: () => calls, visible: () => {
  let count = 0;
  toy.group.traverseVisible((node) => {
    if (node instanceof THREE.Mesh && !(node instanceof THREE.InstancedMesh && node.count === 0)) count++;
  });
  return count;
} } });
document.body.dataset["ready"] = "true";

import "@fontsource/barlow-condensed/600.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import * as THREE from "three";
import { GameAudio } from "../engine/audio.ts";
import "../engine/cartoon.ts";
import { Gfx, type Quality } from "../engine/gfx.ts";
import { Input } from "../engine/input.ts";
import { FONTS } from "../engine/text.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { board, PAINT, plain, put, Workbench } from "../world/workshop.ts";
import type { Holding } from "./before-eyes.ts";
import { FullSet } from "./full-set.ts";
import { maskOf, type MaskId, MASKS, type PlaythingId } from "./masks.ts";
import { PlayWith } from "./play-with.ts";
import { type ToyId, TOYS, toyOf } from "./toys.ts";
import { ToyTray } from "./tray.ts";

// A toy in the hand, the tray and the test, by themselves: see toys.html for what to put behind the question mark.

let query = new URLSearchParams(location.search);
document.body.style.overflow = "hidden";
document.body.style.touchAction = "none";
const canvas = document.createElement("canvas");
Object.assign(canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", touchAction: "none" });
document.body.append(canvas);
const spoken = Object.assign(document.createElement("div"), { id: "spoken" });
spoken.setAttribute("role", "log");
spoken.setAttribute("aria-live", "polite");
document.body.append(spoken);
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

const scene = new THREE.Scene();
scene.background = new THREE.Color("#a8d3dd");
const room = new Workbench("page").add("wood", put(board(5, 0.05, 2.4, 0.01), 0, 0.45, -1.6)).add("paint", put(plain(new THREE.PlaneGeometry(12, 7)), 0, 1.4, -3), "#9fcbd6", 0);
for (const [i, color] of [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.pink, PAINT.green].entries()) room.add("paint", put(board(0.22, 0.22, 0.22, 0.03), -1.5 + i * 0.72, 0.585, -2.2 - (i % 2) * 0.3, { turn: i * 0.7 }), color);
scene.add(await room.glue());
const sun = new THREE.DirectionalLight("#ffe2b0", 3.4);
sun.position.set(-1.5, 3, 2);
sun.target.position.set(0, 1.2, -0.7);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(1024);
Object.assign(sun.shadow.camera, { left: -1.1, right: 1.1, top: 1.1, bottom: -1.1, near: 0.1, far: 6 });
sun.shadow.normalBias = 0.004;
scene.add(sun, sun.target, new THREE.HemisphereLight("#ffe9cf", "#8a5b3a", 0.9));
const { camera } = gfx;
let set: FullSet | null = null;
const setLens = () => {
  // Whoever shows the set has given its eyes away.
  if (set) return;
  camera.position.set(0, 1.3, 0);
  camera.rotation.set(0, 0, 0);
  camera.fov = 62 + Math.max(0, Math.min(16, (1.5 - camera.aspect) * 14));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
};
setLens();

const holding: Holding = { gfx, input, audio, scene, eyes: camera, fov: () => camera.fov, speech: () => Number(query.get("speech") ?? 0), address: "envio.dev/play-blockchain" };
const list = (name: string) => query.get(name)?.split(",").filter(Boolean);
const everything = new Set<PlaythingId>([...TOYS, ...MASKS].map(({ id }) => id));
let tray: ToyTray | null = null;
let play: PlayWith | null = null;
/** On the bench behind, where a toy might lie. */
const lies = () => new THREE.Matrix4().makeTranslation(0.5, 0.48, -1.6);

function start(): void {
  if (query.has("set")) {
    void FullSet.load({ holding, worn: (query.get("worn") as MaskId | null) ?? "glasses" }).then((made) => {
      set = made;
      gfx.setScene(set.scene);
    });
  } else if (query.has("tray")) {
    tray = new ToyTray({ holding, found: query.has("found") ? new Set(list("found") as PlaythingId[]) : everything });
    tray.onTake = (toy, model, home) => (play = new PlayWith({ holding, toy, model, home }));
  } else {
    const id = (query.get("hand") === "ledger" ? "keeper" : query.get("hand")) as ToyId;
    const mask = query.get("mask") as MaskId | null;
    void PlayWith.take({ holding, toy: mask ? maskOf(mask) : toyOf(id), home: lies, startsWith: query.get("hand") === "ledger" ? "test" : "toy" }).then((made) => (play = made));
  }
}
start();

/** Another page without loading another one: `bench.go("hand=cube&calm")`. */
function go(to: string): void {
  for (const shown of [play, tray, set]) shown?.dispose();
  play = tray = set = null;
  query = new URLSearchParams(to);
  gfx.reducedMotion = query.has("calm");
  gfx.setScene(scene);
  start();
}
const kept: string[] = [];
function step(dt: number): void {
  setLens();
  tray?.update(dt);
  play?.update(dt);
  set?.update(dt);
  if (play?.isGone) {
    kept.push(play.toy.id);
    play.dispose();
    play = null;
    if (tray) tray.putBack();
    else setTimeout(start, 700);
  }
  if (tray?.isGone) {
    tray.dispose();
    tray = null;
    setTimeout(start, 700);
  }
  if (set?.isOver) {
    set.dispose();
    set = null;
    gfx.setScene(scene);
    setTimeout(start, 700);
  }
  gfx.advance(dt);
  input.endFrame();
}
let last = 0;
let isDark = false;
/** Lets time go by as fast as it does, without a picture: a slow machine can't show how long things take. */
async function pass(seconds: number): Promise<void> {
  isDark = true;
  let done = 0;
  for (const from = performance.now(); done < seconds; await new Promise((after) => setTimeout(after, 6))) for (const now = (performance.now() - from) / 1000; done < now && done < seconds; done += 1 / 60) step(1 / 60);
  isDark = false;
}
const frame = (now: number) => {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (isDark) return;
  for (let left = dt; left > 1e-6; left -= 1 / 30) step(Math.min(left, 1 / 30));
  gfx.render(dt);
};
gfx.aperture = 0.1;
await gfx.prepare(scene);
gfx.setScene(scene, 1);
gfx.cut(1);
requestAnimationFrame(frame);
Object.assign(window, { bench: { go, gfx, input, pass, step, kept, get tray() { return tray; }, get play() { return play; }, get set() { return set; }, get isReady() { return (play ?? tray ?? set) !== null; } } });
document.body.dataset["ready"] = "true";

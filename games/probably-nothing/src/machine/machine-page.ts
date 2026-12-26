import "@fontsource/patrick-hand/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./machine.css";
import * as THREE from "three";
import { chapterById, specFor } from "../../shared/chapters.ts";
import { sayable, TOY_QUESTIONS } from "../../shared/indexer-toy.ts";
import { blocksASecond } from "../../shared/speed.ts";
import { BACK, DESK, WINDOW } from "../cabin/floor-plan.ts";
import { IndexerToy } from "../cabin/indexer-toy.ts";
import { Backend, type IndexerRun } from "../data/backend.ts";
import type { GameAudio } from "../engine/audio.ts";
import "../engine/cartoon.ts";
import { Gfx, type Quality } from "../engine/gfx.ts";
import { Input } from "../engine/input.ts";
import { Hands } from "../play/hands.ts";
import { formatAnswer } from "../story/filled.ts";
import { MACHINE } from "../story/machine-words.ts";
import { makeCorner, MIDDLE } from "./corner.ts";
import { WayThrough } from "./way-through.ts";

// One question on the wooden machine, for a page of somebody else's: see docs/HOSTING.md. The machine, the question
// and the answer are those of the game. Only the corner it stands in is this page's.

const CHAPTER = chapterById("kitties")!;
/** Seconds that a right answer is held up, before the machine is put down and shows what is behind it. */
const HELD_FOR = 5;
/** How things stand on the desk once it has been put down. `frame` is what has to be in the picture, from the middle of the desk. */
const STANDS = {
  wide: { fov: 34, toy: { x: -0.4, size: 1 }, way: { x: 0.36, size: 1.05 }, card: { x: 0.36, y: 0.8, size: 1.25 }, frame: { left: -0.74, right: 0.8, low: -0.14, high: 1.08 } },
  tall: { fov: 50, toy: { x: -0.24, size: 0.96 }, way: { x: 0.25, size: 0.92 }, card: { x: 0, y: 1.24, size: 1.5 }, frame: { left: -0.49, right: 0.49, low: -0.1, high: 1.56 } },
};
const TOY_AT = -0.85;
/** So far from the middle of the desk to the window: nobody is to look out of it, because its wood would have to be loaded. */
const WALL_SEEN = MIDDLE - (WINDOW.x + WINDOW.width / 2) - 0.1;

const canvas = document.querySelector<HTMLCanvasElement>("#machine")!;
const spoken = document.querySelector<HTMLElement>("#spoken")!;
const link = document.querySelector<HTMLAnchorElement>("#way")!;
const root = document.documentElement;
const isFramed = window.parent !== window;
root.classList.toggle("framed", isFramed);

const say = (text: string) => {
  const line = document.createElement("p");
  line.textContent = text;
  spoken.append(line);
};

/** Made by the first press or key. Until then there is nothing that could make a sound. */
let audio: GameAudio | null = null;
let sound: AudioContext | null = null;
async function wake(): Promise<void> {
  if (sound) return void sound.resume();
  // A browser only lets it play if it is made while the press is still going on.
  sound = new AudioContext({ latencyHint: "interactive" });
  void sound.resume();
  const { GameAudio } = await import("../engine/audio.ts");
  audio = new GameAudio(sound);
}
const sounds = new Proxy({} as GameAudio, { get: (_, name: keyof GameAudio) => (...given: unknown[]) => (audio?.[name] as ((...given: unknown[]) => void) | undefined)?.apply(audio, given) });

async function start(): Promise<void> {
  const gfx = new Gfx(canvas);
  const quality = new URLSearchParams(location.search).get("quality");
  if (quality === "low" || quality === "medium" || quality === "high") gfx.setQuality(quality satisfies Quality, true);
  else gfx.setQuality("medium", false);
  const { reducedMotion: isCalm, camera } = gfx;
  const input = new Input(canvas);
  const backend = Backend.fromTape();
  const goIn = () => link.click();
  let putDownIn = Infinity;
  let isDown = false;

  say(TOY_QUESTIONS[CHAPTER.id]!.ask);
  const [corner, way, toy] = await Promise.all([
    makeCorner(gfx),
    WayThrough.load(isCalm, goIn),
    IndexerToy.load<IndexerRun>(sounds, CHAPTER, {
      build: async (picks) => backend.deploy(specFor(CHAPTER, picks)),
      answered: ({ progress }, isRight) => {
        if (!isRight) return;
        const answer = MACHINE.counted(formatAnswer(progress.answer));
        const speed = MACHINE.speed(formatAnswer(String(progress.endBlock - progress.startBlock + 1)), sayable(blocksASecond(progress)));
        way.write(answer, speed);
        say(`${answer} ${speed} ${MACHINE.behind}`);
        link.classList.remove("waits");
        putDownIn = HELD_FOR;
      },
      whyWrong: ({ contract, event }) => MACHINE.wrong[`${contract}.${event}`] ?? MACHINE.wrong["measure"],
      said: say,
    }, isCalm),
  ]);
  const { scene } = corner;
  scene.add(toy.group, way.group, way.card.mesh);
  toy.isHeld = true;

  const hands = new Hands({ scene, camera, input, audio: sounds });
  for (const grip of [...toy.grips, way.grip]) hands.add(grip);
  // Two misses would make it as wide as the machine.
  hands.onCatchRadius = () => (hands.catchRadius = toy.catchRadius);

  /** Everything has its place for the shape of this picture. */
  function arrange(): void {
    const stands = camera.aspect > 1 ? STANDS.wide : STANDS.tall;
    const { left, right, low, high } = stands.frame;
    const half = Math.min(Math.tan(THREE.MathUtils.degToRad(stands.fov / 2)), WALL_SEEN / (TOY_AT - BACK + 1.6) / camera.aspect);
    camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(half));
    camera.updateProjectionMatrix();
    const away = Math.max((high - low) / 2 / half, (right - left) / 2 / half / camera.aspect);
    camera.position.set(MIDDLE + (left + right) / 2, DESK + (low + high) / 2, TOY_AT + away);
    camera.rotation.set(0, 0, 0);
    camera.updateMatrixWorld();
    toy.home.at.set(MIDDLE + stands.toy.x, DESK, TOY_AT);
    toy.home.turn.setFromEuler(new THREE.Euler(0, 0.12, 0));
    toy.home.size = stands.toy.size;
    way.group.position.set(MIDDLE + stands.way.x, DESK, TOY_AT - 0.12);
    way.group.rotation.y = -0.16;
    way.group.scale.setScalar(stands.way.size);
    way.card.mesh.position.set(MIDDLE + stands.card.x, DESK + stands.card.y, BACK + 0.07);
    way.card.mesh.scale.multiplyScalar(stands.card.size);
  }

  input.onKey = (event) => {
    // The link knows what its own keys do.
    if (event.target === link) return;
    const isYes = event.key === "Enter" || event.key === " ";
    if (event.key === "Escape") toy.back();
    else if (isDown) isYes && goIn();
    else if (toy.isAnswered) isYes && (putDownIn = 0);
    // Nothing has been pointed at yet, so there is nothing to say yes to.
    else toy.key(isYes && toy.breathing.length > 1 ? { key: "ArrowRight" } : event);
  };
  canvas.addEventListener("focus", () => canvas.matches(":focus-visible") && toy.breathing.length > 1 && toy.key({ key: "ArrowRight" }));
  if (isFramed) canvas.addEventListener("touchstart", (event) => hands.under && event.cancelable && event.preventDefault(), { passive: false });
  // Safari lets a finger make sound only when it is lifted.
  for (const kind of ["pointerdown", "pointerup"]) addEventListener(kind, () => void wake());
  addEventListener("keydown", ({ key }) => key !== "Tab" && void wake());

  function step(dt: number): void {
    hands.choose();
    way.update(dt);
    arrange();
    putDownIn -= dt;
    if (putDownIn <= 0 && toy.isHeld) {
      toy.isHeld = false;
      isDown = true;
      way.isOpen = true;
    }
    toy.hold(camera, dt);
    hands.catchRadius = Math.min(hands.catchRadius, toy.catchRadius);
    hands.breathing = isDown ? [way.grip] : toy.breathing;
    const { touches } = hands;
    hands.update(dt);
    if (input.justPressed("press") && hands.touches === touches && !hands.claimed) {
      if (toy.isAnswered) putDownIn = Math.min(putDownIn, HELD_FOR - 1.5);
      else toy.pressed(input.finger, camera);
    }
    toy.update(dt);
    corner.update(dt, camera, toy.lifted);
    gfx.looksAt = { as: toy.lifted > 0 ? "held" : "room", on: toy, distance: toy.distance };
    gfx.advance(dt);
    input.endFrame();
    canvas.style.cursor = hands.held ? "grabbing" : hands.hovered ? "pointer" : "default";
  }

  // Nobody pays for a picture that is out of sight, further down somebody's page.
  let isSeen = true;
  new IntersectionObserver(([entry]) => (isSeen = entry!.isIntersecting)).observe(canvas);
  let last = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (!isSeen || document.hidden) return;
    for (let left = dt; left > 1e-6; left -= 1 / 30) step(Math.min(left, 1 / 30));
    gfx.render(dt);
  };
  step(1 / 60);
  await gfx.prepare(scene);
  gfx.setScene(scene, corner.exposure);
  gfx.cut(1);
  canvas.classList.add("here");
  requestAnimationFrame(frame);
}

start().catch((error) => {
  console.error(error);
  root.classList.add("plain");
  link.classList.remove("waits");
});

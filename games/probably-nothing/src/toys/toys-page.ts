import "@fontsource/barlow-condensed/600.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import * as THREE from "three";
import "../engine/cartoon.ts";
import { UPRIGHT, frontOf } from "../cards/front.ts";
import { altOf } from "../cards/words.ts";
import { cardLettering } from "../collapse/draw-card.ts";
import { Gfx } from "../engine/gfx.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import { loadToy, TOY_SIZE } from "./toy-model.ts";
import { type Mask, MASKS } from "./masks.ts";
import { postOnX } from "./post.ts";
import { type Toy, TOYS } from "./toys.ts";

// Any toy by itself, for whoever builds or judges it. Pictures and no film: a slow machine then has only a few to draw.

const query = new URLSearchParams(location.search);
if (["hand", "tray", "set"].some((name) => query.has(name)) ) {
  await import("./hand-page.ts");
  // Nothing else is wanted then.
  await new Promise(() => {});
}
if (query.has("stop") || (query.has("mask") && !["size", "shape", "around", "turn", "tilt", "trick", "card", "all"].some((name) => query.has(name)))) {
  await import("./mask-stop-page.ts");
  await new Promise(() => {});
}
const chosen = [
  ...TOYS.filter(({ id }) => query.has("all") || query.get("toy")?.split(",").includes(id)),
  ...MASKS.filter(({ id }) => (query.has("all") && !TOYS.some((toy) => toy.id === id)) || query.has("masks") || query.get("mask") === id),
];
const figure = (picture: HTMLCanvasElement | HTMLImageElement, text: string, width = picture.width, ...links: Node[]): void => {
  const [frame, caption] = [document.createElement("figure"), document.createElement("figcaption")];
  caption.textContent = text;
  frame.style.width = `${width}px`;
  frame.append(picture, caption, ...links);
  document.querySelector("main")!.append(frame);
};
/** Pictures it takes until lines and shadows have settled. */
const SETTLES = 6;
const STEP = 1 / 30;
/** From the front, a bit from the side, from both sides, from behind and from above, as turn and tilt in degrees. */
const AROUND = [[0, 8], [35, 15], [90, 8], [180, 8], [-70, 20], [20, 70]] as const;
const BEHIND = { shape: "#f6e6bf", toy: "#8fc0d6" };

async function photograph(toys: readonly (Toy | Mask)[]): Promise<void> {
  const side = Number(query.get("size") ?? 420);
  const canvas = document.createElement("canvas");
  Object.assign(canvas.style, { position: "fixed", inset: "0", visibility: "hidden" });
  document.body.append(canvas);
  const gfx = new Gfx(canvas);
  gfx.setQuality("medium", true);
  gfx.hasLens = false;
  line.off();
  hallLamps.on = false;
  const isShape = query.has("shape");
  const black = new THREE.MeshBasicMaterial({ color: "#000", side: THREE.DoubleSide });
  const views = query.has("around") ? AROUND : [[Number(query.get("turn") ?? 0), Number(query.get("tilt") ?? 0)] as const];
  const moments = (query.get("trick") ?? "0").split(",").map(Number);
  for (const toy of toys) {
    const model = await loadToy(toy.id, gfx.reducedMotion);
    const { group } = model;
    let [triangles, meshes] = [0, 0];
    group.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      meshes++;
      triangles += (node.geometry.index ?? node.geometry.getAttribute("position")).count / 3;
    });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(isShape ? BEHIND.shape : BEHIND.toy);
    const sun = new THREE.DirectionalLight("#ffe2b0", 3.4);
    sun.castShadow = true;
    Object.assign(sun.shadow.camera, { left: -0.3, right: 0.3, top: 0.3, bottom: -0.3, near: 0.1, far: 5 });
    sun.shadow.normalBias = 0.002;
    scene.add(group, sun, sun.target, new THREE.HemisphereLight("#ffe9cf", "#8a5b3a", 0.9));
    if (isShape) group.traverse((node) => node instanceof THREE.Mesh && (node.material = black));
    // Once, so that nothing it throws about moves the camera.
    const box = new THREE.Box3().setFromObject(group);
    const [middle, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3())];
    const { camera } = gfx;
    // `Gfx` draws as big as the window, and only the square in its middle is kept.
    camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(12)) / Math.min(1, camera.aspect)));
    camera.near = 0.03;
    camera.updateProjectionMatrix();
    await gfx.prepare(scene);
    gfx.setScene(scene);
    const [x, y, z] = query.has("secret") && "secret" in toy ? toy.secret.faces : [0, 0, 1];
    for (const [i, moment] of moments.entries()) {
      if (i === 0 && moment > 0) model.trick?.();
      for (let left = moment - (moments[i - 1] ?? 0); left > 1e-6; left -= STEP) model.update?.(Math.min(left, STEP));
      for (const [turn, tilt] of views) {
        const from = new THREE.Vector3(x, y, z).applyEuler(new THREE.Euler(-THREE.MathUtils.degToRad(tilt), THREE.MathUtils.degToRad(turn), 0, "YXZ"));
        camera.position.copy(middle).addScaledVector(from, Math.max(size.length(), Math.max(size.x, size.y) * 1.25) * 2.1);
        camera.lookAt(middle);
        camera.updateMatrixWorld();
        // Over the shoulder of whoever looks, so that no side is in the dark.
        camera.localToWorld(sun.position.set(-0.7, 1, 0.5));
        sun.target.position.copy(middle);
        gfx.cut(1);
        for (let settled = 0; settled < SETTLES; settled++) {
          gfx.advance(STEP);
          gfx.render(STEP);
        }
        // In the same turn as the last picture: afterwards the canvas is empty.
        const picture = document.createElement("canvas");
        picture.width = picture.height = side;
        const context = picture.getContext("2d")!;
        context.imageSmoothingQuality = "high";
        const square = Math.min(canvas.width, canvas.height);
        context.drawImage(canvas, (canvas.width - square) / 2, (canvas.height - square) / 2, square, square, 0, 0, side, side);
        const measures = `${Math.round(triangles)} triangles, ${meshes} meshes, ${size.toArray().map((metres) => Math.round(metres * 100)).join(" x ")} cm of ${TOY_SIZE * 100}`;
        figure(picture, `${toy.name}: ${measures}${moment ? `, ${moment} s into its trick` : ""}`, Math.max(side, 150));
      }
    }
    scrapWithPictures(group);
    sun.dispose();
  }
  canvas.remove();
  gfx.renderer.dispose();
}

await cardLettering();
if (chosen.length === 0) document.querySelector("main")!.textContent = `?toy= one of ${TOYS.map(({ id }) => id).join(", ")}, or ?mask= one of ${MASKS.map(({ id }) => id).join(", ")}, or ?masks, or ?all`;
else if (query.has("card")) for (const toy of chosen) {
  const picture = Object.assign(new Image(UPRIGHT.width / 2), { src: frontOf(toy.id), alt: altOf(toy.id) });
  const posts = toy.share.map((_, turn) => {
    const post = document.createElement("a");
    post.href = postOnX(toy, `https://envio.dev/probably-nothing/${toy.id}`, turn);
    post.target = "_blank";
    post.rel = "noopener noreferrer";
    post.textContent = new URL(post.href).searchParams.get("text");
    return post;
  });
  figure(picture, toy.card.title, picture.width, ...posts);
} else await photograph(chosen);
document.body.dataset["ready"] = "true";

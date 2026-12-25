import "@fontsource/barlow-condensed/600.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import * as THREE from "three";
import "../engine/cartoon.ts";
import { cardLettering } from "../collapse/draw-card.ts";
import { Gfx } from "../engine/gfx.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import { showThisCard } from "./show-card.ts";
import { loadToy, TOY_SIZE } from "./toy-model.ts";
import { type Toy, TOYS } from "./toys.ts";

// Any toy by itself, for whoever builds or judges it. Pictures and no film: a slow machine then has only a few to draw.

const query = new URLSearchParams(location.search);
const chosen = TOYS.filter(({ id }) => query.has("all") || query.get("toy") === id);
const figure = (picture: HTMLCanvasElement, text: string): void => {
  const [frame, caption] = [document.createElement("figure"), document.createElement("figcaption")];
  caption.textContent = text;
  frame.append(picture, caption);
  document.querySelector("main")!.append(frame);
};
/** Pictures it takes until lines and shadows have settled. */
const SETTLES = 6;
const STEP = 1 / 30;
const BEHIND = { shape: "#f6e6bf", toy: "#e5b878" };

async function photograph(toys: readonly Toy[]): Promise<void> {
  const side = Number(query.get("size") ?? 420);
  const canvas = document.createElement("canvas");
  Object.assign(canvas.style, { position: "fixed", left: "0", top: "0", width: `${side}px`, height: `${side}px`, visibility: "hidden" });
  document.body.append(canvas);
  const gfx = new Gfx(canvas);
  gfx.setQuality("medium", true);
  gfx.aperture = 0;
  line.off();
  hallLamps.on = false;
  const isShape = query.has("shape");
  const black = new THREE.MeshBasicMaterial({ color: "#000", side: THREE.DoubleSide });
  const radians = (name: string) => THREE.MathUtils.degToRad(Number(query.get(name) ?? 0));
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
    sun.position.set(-1, 2, 1.6);
    sun.castShadow = true;
    Object.assign(sun.shadow.camera, { left: -0.3, right: 0.3, top: 0.3, bottom: -0.3, near: 0.1, far: 5 });
    sun.shadow.normalBias = 0.002;
    scene.add(group, sun, new THREE.HemisphereLight("#ffe9cf", "#8a5b3a", 0.9));
    if (query.has("trick")) {
      model.trick?.();
      for (let left = Number(query.get("trick")); left > 0; left -= STEP) model.update?.(STEP);
    }
    // Not before the model is settled, since a toy may make its own writing.
    if (isShape) group.traverse((node) => node instanceof THREE.Mesh && (node.material = black));
    const box = new THREE.Box3().setFromObject(group);
    const [middle, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3())];
    const [x, y, z] = query.has("secret") ? toy.secret.faces : [0, 0, 1];
    const from = new THREE.Vector3(x, y, z).applyEuler(new THREE.Euler(-radians("tilt"), radians("turn"), 0, "YXZ"));
    const { camera } = gfx;
    camera.fov = 30;
    camera.near = 0.03;
    camera.updateProjectionMatrix();
    camera.position.copy(middle).addScaledVector(from, Math.max(size.length(), 0.05) * 2.1);
    camera.lookAt(middle);
    camera.updateMatrixWorld();
    await gfx.prepare(scene);
    gfx.setScene(scene);
    gfx.cut(1);
    for (let i = 0; i < SETTLES; i++) {
      gfx.advance(STEP);
      gfx.render(STEP);
    }
    // In the same turn as the last picture: afterwards the canvas is empty.
    const picture = document.createElement("canvas");
    [picture.width, picture.height] = [canvas.width, canvas.height];
    picture.getContext("2d")!.drawImage(canvas, 0, 0);
    picture.style.width = `${side}px`;
    figure(picture, `${toy.name}: ${Math.round(triangles)} triangles, ${meshes} meshes, ${size.toArray().map((metres) => Math.round(metres * 100)).join(" x ")} cm of ${TOY_SIZE * 100}`);
    scrapWithPictures(group);
    sun.dispose();
  }
  canvas.remove();
  gfx.renderer.dispose();
}

await cardLettering();
if (chosen.length === 0) document.querySelector("main")!.textContent = `?toy= one of ${TOYS.map(({ id }) => id).join(", ")}, or ?all`;
else if (query.has("card")) for (const toy of chosen) {
  const { picture, says } = await showThisCard(toy, query.has("tall") ? "tall" : "wide", "envio.dev/play-blockchain");
  figure(picture, says);
}
else await photograph(chosen);
document.body.dataset["ready"] = "true";

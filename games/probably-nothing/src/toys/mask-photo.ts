import * as THREE from "three";
import { frontOf, UPRIGHT } from "../cards/front.ts";
import { EDGES } from "../cards/words.ts";
import { cardLettering } from "../collapse/draw-card.ts";
import { FONTS } from "../engine/text.ts";
import type { Gfx } from "../engine/gfx.ts";
import type { Mask } from "./masks.ts";
import { AT_THE_STOP, nowYouAre } from "./stop-words.ts";

/** Within the edge of a card, which this is made like. */
const PAPER = { x: 46, y: 46, width: 988, height: 1174, corner: 28 };
const PICTURE = { x: 70, y: 70, width: 940, height: 830 };
/** Pictures it takes until lines and shadows have settled. */
const SETTLES = 5;

/** What is in the mirror right now, as large as the screen is. `middle` is where it is drawn, after the line has bent it there. It draws a few pictures and leaves the camera as it was. */
export function takePicture(gfx: Gfx, { middle, up, width, height }: { middle: THREE.Vector3; up: THREE.Vector3; width: number; height: number }): HTMLCanvasElement {
  const { camera, renderer: { domElement: canvas } } = gfx;
  const before = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov, up: camera.up.clone(), hasLens: gfx.hasLens };
  // From straight in front of it, and near enough for it to fill the picture.
  const away = camera.position.distanceTo(middle);
  const tangent = Math.max(height, width / camera.aspect) / 2 / away;
  camera.up.copy(up);
  camera.lookAt(middle);
  camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(tangent));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  gfx.hasLens = false;
  gfx.forget();
  for (let i = 0; i < SETTLES; i++) gfx.render(0);
  const metre = canvas.height / (2 * tangent * away);
  const [wide, high] = [width * metre, height * metre];
  const picture = document.createElement("canvas");
  Object.assign(picture, { width: Math.round(wide), height: Math.round(high) });
  // In the same turn as the last picture: afterwards the canvas is empty.
  picture.getContext("2d")!.drawImage(canvas, (canvas.width - wide) / 2, (canvas.height - high) / 2, wide, high, 0, 0, picture.width, picture.height);
  [camera.fov, gfx.hasLens] = [before.fov, before.hasLens];
  camera.position.copy(before.position);
  camera.quaternion.copy(before.quaternion);
  camera.up.copy(before.up);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  gfx.forget();
  return picture;
}

/** Stuck on paper, with something written under it, in the edge that the card of the mask has. */
export async function photoOf(mask: Mask, picture: HTMLCanvasElement, address: string): Promise<HTMLCanvasElement> {
  const card = Object.assign(new Image(), { src: frontOf(mask.id) });
  const [isThere] = await Promise.all([card.decode().then(() => true, () => false), cardLettering()]);
  const paper = Object.assign(document.createElement("canvas"), UPRIGHT);
  const context = paper.getContext("2d")!;
  const write = (text: string, y: number, size: number, font: string, color: string) => {
    context.font = `${size}px ${font}`;
    context.fillStyle = color;
    context.fillText(text, PICTURE.x + 6, y, PICTURE.width - 12);
  };
  if (isThere) {
    context.drawImage(card, 0, 0);
    // The seal of the card reaches over its right edge. The left one has nothing on it.
    const edge = UPRIGHT.width - PAPER.x - PAPER.width;
    context.save();
    context.translate(UPRIGHT.width, 0);
    context.scale(-1, 1);
    context.drawImage(card, 0, PAPER.y, edge, PAPER.height, 0, PAPER.y, edge, PAPER.height);
    context.restore();
  } else {
    context.fillStyle = EDGES.mask;
    context.fillRect(0, 0, UPRIGHT.width, UPRIGHT.height);
    write(address, 1300, 58, FONTS.hand, "#fff3dc");
  }
  context.fillStyle = "#fffaf0";
  context.beginPath();
  context.roundRect(PAPER.x, PAPER.y, PAPER.width, PAPER.height, PAPER.corner);
  context.fill();
  const { x, y, width, height } = PICTURE;
  // As much of the middle as fits, right to the edge.
  const share = Math.min(picture.width / width, picture.height / height);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, (picture.width - width * share) / 2, (picture.height - height * share) / 2, width * share, height * share, x, y, width, height);
  context.strokeStyle = "#e4d3ae";
  context.lineWidth = 5;
  context.strokeRect(x, y, width, height);
  write(AT_THE_STOP.meAndTheDuck, 1016, 112, FONTS.hand, "#c9382b");
  write(mask.id === "me" ? "We came as we are." : `We came as ${nowYouAre(mask).replace(/^(The|A) /, (word) => word.toLowerCase())}.`, 1100, 62, FONTS.hand, "#33271d");
  write(AT_THE_STOP.smallPrint, 1176, 30, FONTS.hand, "#5b4a3a");
  return paper;
}

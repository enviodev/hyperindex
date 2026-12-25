import * as THREE from "three";
import { cardLettering } from "../collapse/draw-card.ts";
import { FONTS } from "../engine/text.ts";
import type { Gfx } from "../engine/gfx.ts";
import type { Mask } from "./masks.ts";
import { AT_THE_STOP, nowYouAre } from "./stop-words.ts";

/** Four to five: as high as a feed shows it whole. */
const PAPER = { width: 1080, height: 1350, edge: 54 };
/** Pictures it takes until lines and shadows have settled. */
const SETTLES = 5;

/** What is in the mirror right now, as large as the screen is. `middle` is where it is drawn, after the line has bent it there. It draws a few pictures and leaves the camera as it was. */
export function takePicture(gfx: Gfx, { middle, up, width, height }: { middle: THREE.Vector3; up: THREE.Vector3; width: number; height: number }): HTMLCanvasElement {
  const { camera, renderer: { domElement: canvas } } = gfx;
  const before = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov, up: camera.up.clone(), aperture: gfx.aperture };
  // From straight in front of it, and near enough for it to fill the picture.
  const away = camera.position.distanceTo(middle);
  const tangent = Math.max(height, width / camera.aspect) / 2 / away;
  camera.up.copy(up);
  camera.lookAt(middle);
  camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(tangent));
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  gfx.aperture = 0;
  gfx.forget();
  for (let i = 0; i < SETTLES; i++) gfx.render(0);
  const metre = canvas.height / (2 * tangent * away);
  const [wide, high] = [width * metre, height * metre];
  const picture = document.createElement("canvas");
  Object.assign(picture, { width: Math.round(wide), height: Math.round(high) });
  // In the same turn as the last picture: afterwards the canvas is empty.
  picture.getContext("2d")!.drawImage(canvas, (canvas.width - wide) / 2, (canvas.height - high) / 2, wide, high, 0, 0, picture.width, picture.height);
  [camera.fov, gfx.aperture] = [before.fov, before.aperture];
  camera.position.copy(before.position);
  camera.quaternion.copy(before.quaternion);
  camera.up.copy(before.up);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  gfx.forget();
  return picture;
}

/** Stuck on paper, with something written under it. */
export async function photoOf(mask: Mask, picture: HTMLCanvasElement, address: string): Promise<HTMLCanvasElement> {
  await cardLettering();
  const { width, height, edge } = PAPER;
  const paper = document.createElement("canvas");
  Object.assign(paper, { width, height });
  const context = paper.getContext("2d")!;
  context.fillStyle = "#fffaf0";
  context.fillRect(0, 0, width, height);
  const wide = width - edge * 2;
  const high = 860;
  // As much of the middle as fits, right to the edge.
  const share = Math.min(picture.width / wide, picture.height / high);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, (picture.width - wide * share) / 2, (picture.height - high * share) / 2, wide * share, high * share, edge, edge, wide, high);
  context.strokeStyle = "#e4d3ae";
  context.lineWidth = 5;
  context.strokeRect(edge, edge, wide, high);
  context.fillStyle = "#33271d";
  const write = (text: string, y: number, size: number, font: string, color: string) => {
    context.font = `${size}px ${font}`;
    context.fillStyle = color;
    context.fillText(text, edge + 6, y, wide - 12);
  };
  write(AT_THE_STOP.meAndTheDuck, 1040, 118, FONTS.hand, "#c9382b");
  write(mask.id === "me" ? "We came as we are." : `We came as ${nowYouAre(mask).replace(/^(The|A) /, (word) => word.toLowerCase())}.`, 1126, 62, FONTS.hand, "#33271d");
  write(AT_THE_STOP.smallPrint, 1218, 26, FONTS.typed, "#5b4a3a");
  write(address, 1286, 40, FONTS.typed, "#33271d");
  return paper;
}

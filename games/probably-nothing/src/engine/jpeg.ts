import * as THREE from "three";
import { Random } from "./math.ts";

const BACKGROUNDS = ["#f3b13c", "#7ec8a9", "#e3664f", "#8aa6d6", "#c9b8e8", "#e8d5a9", "#5a8f9c", "#e58fb0", "#b0c35c"];
const SKINS = ["#7b4f32", "#c79a6b", "#5d6b4a", "#d9d2c5", "#8c5fa8", "#4d7fa6", "#d98a4a", "#e8c5cf", "#3d3a45"];
const CLOTHES = ["#22232e", "#b8323a", "#e6e1d3", "#2f5e4e", "#3a4a8c", "#d6a12b"];
export const HATS = ["beanie", "crown", "none", "party", "halo", "none", "cap", "fish"] as const;
export const EYES = ["bored", "laser", "visor", "3d", "bored", "sleepy", "wide"] as const;

/** A profile picture from a token id. One of a kind, like all ten thousand others. */
export function drawPortrait(context: CanvasRenderingContext2D, seed: string, left: number, top: number, size: number): { hat: string; eyes: string } {
  const random = new Random(seed);
  const px = size / 16;
  const box = (color: string, x: number, y: number, w: number, h: number) => {
    context.fillStyle = color;
    context.fillRect(Math.floor(left + x * px), Math.floor(top + y * px), Math.ceil(w * px), Math.ceil(h * px));
  };
  const skin = random.pick(SKINS);
  const clothes = random.pick(CLOTHES);
  const hat = random.pick(HATS);
  const eyes = random.pick(EYES);
  box(random.pick(BACKGROUNDS), 0, 0, 16, 16);
  box(clothes, 3, 13, 10, 3);
  box(clothes, 4, 12, 8, 1);
  box(skin, 4, 4, 8, 8); // head
  box(skin, 3, 6, 1, 3); // ears
  box(skin, 12, 6, 1, 3);
  if (random.chance(0.5)) {
    box(skin, 4, 3, 2, 1);
    box(skin, 10, 3, 2, 1);
  }
  box("rgba(255,235,210,.55)", 5, 9, 6, 3); // muzzle
  box("#2a1512", 6, 11, random.int(2, 5), 0.6); // an expression of mild disappointment
  switch (eyes) {
    case "laser":
      box("#ff2b2b", 5, 7, 2, 1);
      box("#ff2b2b", 9, 7, 7, 1);
      box("#ffd0c0", 5.5, 7.2, 1, 0.5);
      box("#ffd0c0", 9.5, 7.2, 6.5, 0.4);
      break;
    case "visor":
      box("#10e0e0", 4, 6.5, 8, 2);
      box("#ffffff", 5, 6.8, 2, 0.6);
      break;
    case "3d":
      box("#f4f4f4", 4, 6, 8, 2.4);
      box("#e23b3b", 5, 6.5, 2.4, 1.4);
      box("#3b6be2", 8.6, 6.5, 2.4, 1.4);
      break;
    case "wide":
      box("#fff", 5, 6, 2.4, 2.4);
      box("#fff", 8.6, 6, 2.4, 2.4);
      box("#111", 6, 7, 1, 1);
      box("#111", 9.4, 7, 1, 1);
      break;
    default:
      box("#fff", 5, 7, 2.4, 1.4);
      box("#fff", 8.6, 7, 2.4, 1.4);
      box("#111", 5.8, 7.4, 0.9, 1);
      box("#111", 9.4, 7.4, 0.9, 1);
      box(skin, 5, 6.6, 6, eyes === "sleepy" ? 1.2 : 0.7);
  }
  switch (hat) {
    case "beanie":
      box("#b8323a", 4, 2, 8, 2);
      box("#e6e1d3", 4, 3.6, 8, 0.9);
      break;
    case "crown":
      box("#ffd23f", 4, 2.6, 8, 1.4);
      for (const x of [4, 7.2, 10.6]) box("#ffd23f", x, 1.4, 1.4, 1.4);
      break;
    case "party":
      box("#19d3ff", 6, 2, 4, 2);
      box("#ff6ad5", 7, 0.6, 2, 1.6);
      break;
    case "halo":
      box("#fff6b0", 5, 1.2, 6, 0.7);
      break;
    case "cap":
      box("#3a4a8c", 4, 2.4, 8, 1.8);
      box("#3a4a8c", 10, 3.6, 4.5, 0.8);
      break;
    case "fish":
      box("#9fb4c8", 4, 2.4, 9, 1.6);
      box("#9fb4c8", 12.4, 1.6, 1.8, 3);
      box("#111", 5, 2.8, 0.7, 0.7);
      break;
  }
  return { hat, eyes };
}

export const ATLAS_SIDE = 8;

/** Sixty-four portraits in one texture, for the cards that float in the chain. */
export function portraitAtlas(): THREE.CanvasTexture {
  const cell = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = cell * ATLAS_SIDE;
  const context = canvas.getContext("2d")!;
  for (let i = 0; i < ATLAS_SIDE ** 2; i++) drawPortrait(context, `atlas-${i}`, (i % ATLAS_SIDE) * cell, Math.floor(i / ATLAS_SIDE) * cell, cell);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  return texture;
}

export function portraitUrl(seed: string, size = 160): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  drawPortrait(canvas.getContext("2d")!, seed, 0, 0, size);
  return canvas.toDataURL();
}

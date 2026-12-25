import * as THREE from "three";

/** What each kind of lettering would have been made with. */
export const FONTS = {
  sign: `"Barlow Condensed", "Arial Narrow", sans-serif`,
  typed: `"Courier Prime", "Courier New", monospace`,
  screen: `"IBM Plex Mono", Menlo, monospace`,
  /** Crayon, for whatever is written by hand. */
  hand: `"Patrick Hand", "Chalkboard SE", "Comic Sans MS", cursive`,
};

export interface TextLine {
  text: string;
  size: number;
  color?: string;
  font?: string;
  weight?: number;
}
export interface PlateLook {
  /** The plate and its lettering. */
  background: string;
  ink: string;
  border?: string;
  align?: CanvasTextAlign;
  /** 0 to 1. Scratches, chips and stains. */
  wear?: number;
  spacing?: number;
}

/** Draws lettering onto a plate, a tag or a sheet, and scuffs it. */
export function drawPlate(canvas: HTMLCanvasElement, lines: TextLine[], look: PlateLook, seed = 1): void {
  const { width, height } = canvas;
  const context = canvas.getContext("2d")!;
  context.fillStyle = look.background;
  context.fillRect(0, 0, width, height);
  if (look.border) {
    context.strokeStyle = look.border;
    context.lineWidth = Math.max(3, height * 0.025);
    const inset = height * 0.055;
    context.strokeRect(inset, inset, width - inset * 2, height - inset * 2);
  }
  const align = look.align ?? "center";
  context.textAlign = align;
  context.textBaseline = "middle";
  const total = lines.reduce((sum, line) => sum + line.size * 1.16, 0);
  let y = (height - total) / 2;
  const x = align === "center" ? width / 2 : align === "left" ? width * 0.07 : width * 0.93;
  for (const line of lines) {
    context.fillStyle = line.color ?? look.ink;
    let { size } = line;
    const setFont = () => (context.font = `${line.weight ?? 600} ${size}px ${line.font ?? FONTS.sign}`);
    setFont();
    while (context.measureText(line.text).width > width * 0.88 && size > 8) {
      size *= 0.94;
      setFont();
    }
    context.fillText(line.text, x, y + line.size * 0.62);
    y += line.size * 1.16;
  }
  const wear = look.wear ?? 0;
  let state = Math.abs(Math.round(seed * 7919)) + 13;
  const random = () => ((state = (state * 48271) % 2147483647) / 2147483647);
  for (let i = 0; i < wear * 90; i++) {
    context.fillStyle = random() < 0.5 ? `rgba(60,38,20,${random() * 0.3})` : `rgba(0,0,0,${random() * 0.22})`;
    const edge = random() < 0.6;
    const px = edge && random() < 0.5 ? (random() < 0.5 ? 0 : width) : random() * width;
    const py = edge ? (random() < 0.5 ? 0 : height) : random() * height;
    context.beginPath();
    context.ellipse(px, py, random() * height * 0.09, random() * height * 0.05, random() * 3, 0, 7);
    context.fill();
  }
  for (let i = 0; i < wear * 14; i++) {
    context.strokeStyle = `rgba(255,255,255,${random() * 0.12})`;
    context.lineWidth = 1 + random();
    context.beginPath();
    const px = random() * width;
    const py = random() * height;
    context.moveTo(px, py);
    context.lineTo(px + (random() - 0.5) * width * 0.4, py + (random() - 0.5) * height * 0.3);
    context.stroke();
  }
}

export function plateTexture(lines: TextLine[], width: number, height: number, look: PlateLook, seed = 1): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  drawPlate(canvas, lines, look, seed);
  return canvasTexture(canvas);
}
export function canvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

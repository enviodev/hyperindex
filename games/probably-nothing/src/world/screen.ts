import * as THREE from "three";
import { canvasTexture, FONTS } from "../engine/text.ts";

/** A cathode ray tube: a canvas that glows, with a curve and scan lines. */
export class Screen {
  readonly canvas = document.createElement("canvas");
  readonly context: CanvasRenderingContext2D;
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly texture: THREE.CanvasTexture;

  constructor(width: number, height: number, size: { width: number; height: number; bulge?: number }) {
    this.canvas.width = width;
    this.canvas.height = height;
    this.context = this.canvas.getContext("2d")!;
    this.context.fillStyle = "#040705";
    this.context.fillRect(0, 0, width, height);
    this.texture = canvasTexture(this.canvas);
    const geometry = new THREE.PlaneGeometry(size.width, size.height, 24, 18);
    const position = geometry.getAttribute("position");
    const bulge = size.bulge ?? 0.02;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i) / (size.width / 2);
      const y = position.getY(i) / (size.height / 2);
      position.setZ(i, bulge * (1 - (x * x + y * y) / 2));
    }
    const material = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this.texture }, uGlow: { value: 1.15 }, uLines: { value: height / 3 }, uFlat: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform float uGlow, uLines, uFlat; varying vec2 vUv;
        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          // The corners of a tube are round.
          vec2 c = max(abs(p) - 0.84, 0.0) / 0.16;
          float inside = max(1.0 - smoothstep(0.86, 1.0, length(c)), uFlat);
          vec3 color = texture2D(uMap, vUv).rgb;
          vec3 tube = (color * (0.86 + 0.14 * sin(vUv.y * uLines * 6.2831)) + vec3(0.010, 0.016, 0.012)) * uGlow * (1.0 - dot(p, p) * 0.22);
          // What the lens will do to the colours, undone as well as two numbers can.
          vec3 paper = mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))), color, 0.92) * 0.8;
          gl_FragColor = vec4(mix(tube, paper, uFlat) * inside, 1.0);
        }
      `,
    });
    this.mesh = new THREE.Mesh(geometry, material);
  }
  set glow(value: number) {
    this.mesh.material.uniforms["uGlow"]!.value = value;
  }
  /** 1 is a sheet of paper in the room, with no more of a tube about it than that. 0 is as it was made. */
  set flat(value: number) {
    this.mesh.material.uniforms["uFlat"]!.value = value;
    // Never quite nothing, or it would have no way to face.
    this.mesh.scale.z = Math.max(0.001, 1 - value);
  }
  commit(): void {
    this.texture.needsUpdate = true;
  }
  dispose(): void {
    this.texture.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

export const PHOSPHOR = "#ffb454";
export const PHOSPHOR_DIM = "#8f5f28";

export function clearScreen(screen: Screen): CanvasRenderingContext2D {
  const { context, canvas } = screen;
  context.fillStyle = "#070503";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  return context;
}
export function write(context: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, color = PHOSPHOR, weight = 500, maxWidth?: number): void {
  context.font = `${weight} ${size}px ${FONTS.screen}`;
  context.fillStyle = color;
  context.fillText(text, x, y, maxWidth);
}
/** Breaks a line of text to a width, in the font the context already has. */
export function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (line && context.measureText(`${line} ${word}`).width > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
  }
  return lines;
}

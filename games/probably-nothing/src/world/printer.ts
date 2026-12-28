import * as THREE from "three";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { wrap } from "./screen.ts";
import { litByHalls } from "./hall-light.ts";
import { roundedBox } from "./toy-shapes.ts";

const WIDTH = 640;
const HEIGHT = 460;
const LINE = 40;

/** A strip printer, for what comes in without a voice. */
export class Printer {
  readonly group = new THREE.Group();
  /** Called for each character struck. */
  onStrike: (() => void) | null = null;
  private readonly canvas = document.createElement("canvas");
  private readonly context: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly paper: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private lines: string[] = [];
  private waiting = "";
  private feed = 0;
  private quietFor = 0;

  constructor(metal: THREE.Material, width = 0.3) {
    this.canvas.width = WIDTH;
    this.canvas.height = HEIGHT;
    this.context = this.canvas.getContext("2d")!;
    this.texture = canvasTexture(this.canvas);
    const height = (width * HEIGHT) / WIDTH;
    const geometry = new THREE.PlaneGeometry(width, height, 1, 14);
    const position = geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const t = position.getY(i) / height + 0.5;
      // It curls back as it rises.
      position.setY(i, t * height * 0.96);
      position.setZ(i, -t * t * height * 0.34);
    }
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ map: this.texture, roughness: 0.95, side: THREE.DoubleSide, emissiveMap: this.texture, emissive: "#ffe9c8", emissiveIntensity: 0.16 });
    litByHalls(material);
    this.paper = new THREE.Mesh(geometry, material);
    this.paper.position.set(0, 0.07, -0.01);
    this.paper.castShadow = this.paper.receiveShadow = true;
    const body = new THREE.Mesh(roundedBox(width * 1.22, 0.075, 0.15, 0.018, 1, 3), metal);
    body.position.y = 0.037;
    const roller = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, width * 1.3, 16).rotateZ(Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#14120f", roughness: 0.5 }));
    roller.position.set(0, 0.082, 0.012);
    for (const mesh of [body, roller]) mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(body, roller, this.paper);
    this.draw();
  }

  /** Feeds a clean line and types this on it. */
  print(who: string, text: string): void {
    this.flush();
    this.context.font = `700 ${LINE * 0.78}px ${FONTS.typed}`;
    const wrapped = wrap(this.context, `${who}: ${text}`, WIDTH - 56);
    if (this.lines.length) this.lines.push("");
    this.waiting = wrapped.join("\n");
    this.lines.push("");
    this.quietFor = 0;
  }
  private flush(): void {
    for (const character of this.waiting) this.strike(character);
    this.waiting = "";
  }
  private strike(character: string): void {
    if (character === "\n") {
      this.lines.push("");
      this.feed = 1;
    } else this.lines[this.lines.length - 1] += character;
  }
  update(dt: number): void {
    this.feed = Math.max(0, this.feed - dt * 7);
    this.quietFor += dt;
    if (!this.waiting && this.feed === 0) return;
    // As fast as a person speaks, or a little ahead of them.
    this.budget += dt * 34;
    while (this.budget >= 1 && this.waiting) {
      this.budget--;
      const character = this.waiting[0]!;
      this.waiting = this.waiting.slice(1);
      this.strike(character);
      if (character !== " " && character !== "\n") this.onStrike?.();
    }
    this.draw();
  }
  private budget = 0;
  get busy(): boolean {
    return this.waiting.length > 0;
  }

  private draw(): void {
    const { context } = this;
    context.fillStyle = "#e4dabd";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.fillStyle = "rgba(120,96,60,.35)";
    for (let y = 12; y < HEIGHT; y += 26) {
      context.beginPath();
      context.arc(12, y, 4.5, 0, 7);
      context.arc(WIDTH - 12, y, 4.5, 0, 7);
      context.fill();
    }
    context.font = `700 ${LINE * 0.78}px ${FONTS.typed}`;
    context.textBaseline = "alphabetic";
    context.fillStyle = "#1e1813";
    const shown = Math.floor(HEIGHT / LINE) + 1;
    const last = this.lines.slice(-shown);
    this.lines = this.lines.slice(-shown * 2);
    for (const [i, line] of last.entries()) context.fillText(line, 30, HEIGHT - (last.length - i) * LINE + 18 + this.feed * LINE);
    this.texture.needsUpdate = true;
  }
  dispose(): void {
    this.texture.dispose();
    this.paper.geometry.dispose();
    this.paper.material.dispose();
  }
}

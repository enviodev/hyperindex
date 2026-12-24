import * as THREE from "three";
import { FONTS, plateTexture, type TextLine } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { POSTCARDS } from "./postcard-words.ts";
import type { Lamp } from "./lamp-code.ts";
import { KEEPSAKES, RIDES } from "./lamp-list.ts";
import { colorOf, nameOf } from "./lamps.ts";

/** Matt or shiny, and lit like everything else in the room, whose light is partly baked. */
export function toyMaterial(parameters: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial(parameters);
  litByHalls(material);
  return material;
}
const TIN = toyMaterial({ color: "#2f7f78", roughness: 0.38 });

/** A toy lantern, 0.2 m tall, standing on its foot. It glows, and lights nothing: rooms have their own lights. */
export class Lantern {
  readonly group = new THREE.Group();
  private readonly glass: THREE.MeshBasicMaterial;
  private readonly halo: THREE.SpriteMaterial;
  private readonly color = new THREE.Color();
  private level = 1;

  constructor(lamp: Pick<Lamp, "color">) {
    const solid = (geometry: THREE.BufferGeometry, y: number, material: THREE.Material = TIN) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.y = y;
      mesh.castShadow = material === TIN;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    this.glass = new THREE.MeshBasicMaterial();
    solid(new THREE.CylinderGeometry(0.05, 0.058, 0.03, 20), 0.015);
    solid(new THREE.SphereGeometry(0.044, 20, 14).scale(1, 1.15, 1), 0.08, this.glass);
    solid(new THREE.ConeGeometry(0.056, 0.042, 20), 0.146);
    solid(new THREE.TorusGeometry(0.026, 0.004, 8, 18), 0.18);
    for (let i = 0; i < 4; i++) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.1, 6), TIN);
      bar.position.set(Math.cos((i * Math.PI) / 2 + 0.8) * 0.048, 0.08, Math.sin((i * Math.PI) / 2 + 0.8) * 0.048);
      this.group.add(bar);
    }
    this.halo = new THREE.SpriteMaterial({ map: haloTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    const halo = new THREE.Sprite(this.halo);
    halo.scale.setScalar(0.34);
    halo.position.y = 0.08;
    this.group.add(halo);
    this.paint(lamp);
  }
  paint(lamp: Pick<Lamp, "color">): void {
    this.color.set(colorOf(lamp));
    this.brighten(this.level);
  }
  /** 1 is lit. */
  brighten(level: number): void {
    this.level = level;
    this.glass.color.copy(this.color).multiplyScalar(0.15 + level * 1.7);
    this.halo.color.copy(this.color).multiplyScalar(level * 0.34);
  }
  dispose(): void {
    this.glass.dispose();
    this.halo.dispose();
    for (const child of this.group.children) if (child instanceof THREE.Mesh) child.geometry.dispose();
  }
}

let halo: THREE.CanvasTexture | null = null;
function haloTexture(): THREE.CanvasTexture {
  if (halo) return halo;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, light] of [[0, 1], [0.3, 0.35], [0.65, 0.08], [1, 0]] as const) gradient.addColorStop(at, `rgba(255,255,255,${light})`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return (halo = new THREE.CanvasTexture(canvas));
}

/** How many people have had a lamp, now that somebody has it who wasn't the last to pass it on. */
export const handsText = (hands: number): string => (hands <= 1 ? "straight from its owner" : `been through ${hands >= 31 ? "31 or more" : hands} pairs of hands`);

/** Everything a lamp has to say. The answer isn't in the link: the game knows it, so nobody can send a wrong one. */
export function tagLines(lamp: Lamp): TextLine[] {
  const hand = { font: FONTS.hand, weight: 400 };
  const { answer } = POSTCARDS[RIDES[lamp.ride]!];
  const keepsake = KEEPSAKES[lamp.keepsake]!;
  return [
    { text: `${nameOf(lamp)}'s lamp, no. ${lamp.serial}`, size: 60, ...hand },
    { text: handsText(lamp.hands), size: 40, ...hand },
    ...(lamp.answered ? [{ text: `counted for itself: ${answer}`, size: 40, ...hand }] : []),
    ...(keepsake === "nothing" ? [] : [{ text: `brought back ${keepsake}`, size: 40, ...hand }]),
  ];
}
/** A paper tag. `width` is in metres. */
export function paperTag(lines: TextLine[], width: number, ratio = 0.42): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const map = plateTexture(lines, 640, Math.round(640 * ratio), { background: "#e9d6ab", ink: "#2b2320", border: "#c9a86a", wear: 0.15 }, lines.length);
  const tag = new THREE.Mesh(new THREE.PlaneGeometry(width, width * ratio), toyMaterial({ map, roughness: 0.9, side: THREE.DoubleSide, emissiveMap: map, emissive: "#ffe9c8", emissiveIntensity: 0.14 }));
  tag.receiveShadow = true;
  return tag;
}
/** Writes something else on it. */
export function rewrite(tag: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>, lines: TextLine[]): void {
  const { width, height } = tag.geometry.parameters;
  const { material } = tag;
  material.map?.dispose();
  material.map = material.emissiveMap = plateTexture(lines, 640, Math.round((640 * height) / width), { background: "#e9d6ab", ink: "#2b2320", border: "#c9a86a", wear: 0.15 }, lines.length);
}

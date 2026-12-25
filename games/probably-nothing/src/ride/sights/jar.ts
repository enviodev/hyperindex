import * as THREE from "three";
import { Random } from "../../engine/math.ts";
import { glassMaterial, Label, plain, put, turned, Workbench } from "../../world/workshop.ts";
import { cutTorus } from "./shapes.ts";

export const JAR = { radius: 0.62, high: 1.42, floor: 0.08 };
const GOLD = "#ffc83d";
const COIN = 0.115;
/** What everybody has in there. */
export const littleCoin = (): THREE.BufferGeometry => turned(COIN, COIN, 0.045, 14, 0.012);

export interface Jar {
  glass: THREE.Group;
  /** Full at a height of 1. */
  coins: THREE.Group;
}
/** A strip of paper round it, facing +z. */
const belly = (radius: number): THREE.PlaneGeometry => new THREE.CylinderGeometry(radius, radius, 0.36, 24, 1, true, -0.66, 1.32) as THREE.BufferGeometry as THREE.PlaneGeometry;
/** As tall as whoever fills it. Its sign is on its belly. `holeAt` is where it leaks, in radians from its front, and how high. */
export async function coinJar(sign: string, holeAt?: { turn: number; y: number }): Promise<Jar> {
  const { radius, high, floor } = JAR;
  const outline = [[0, floor], [radius - 0.08, floor], [radius, floor + 0.09], [radius, high * 0.84], [radius * 0.84, high * 0.93], [radius * 0.84, high]].map(([x, y]) => new THREE.Vector2(x, y));
  const glass = new THREE.Group().add(new THREE.Mesh(new THREE.LatheGeometry(outline, 40), glassMaterial()));
  const trim = new Workbench("jar").add("gloss", put(turned(radius + 0.06, radius + 0.1, floor, 40, 0.02), 0, floor / 2, 0), "#a86f45");
  trim.add("gloss", cutTorus(radius * 0.84, 0.05, Math.PI * 2).rotateX(Math.PI / 2).translate(0, high, 0), "#e8fbff").add("gloss", cutTorus(radius * 0.99, 0.02, Math.PI * 2).rotateX(Math.PI / 2).translate(0, floor + 0.05, 0), "#e8fbff");
  // Where the window is mirrored in it.
  for (const [turn, wide, tall, y] of [[-0.85, 0.05, 0.62, 0.72], [-0.68, 0.025, 0.4, 0.66]] as const) trim.add("gloss", put(turned(wide / 2, wide / 2, tall, 8, wide / 3), Math.sin(turn) * (radius + 0.005), y, Math.cos(turn) * (radius + 0.005)), "#ffffff");
  if (holeAt) {
    const { turn, y } = holeAt;
    const out = (geometry: THREE.BufferGeometry, by = 0) => geometry.translate(0, y, radius + by).rotateY(turn);
    trim.add("gloss", out(put(turned(0.17, 0.17, 0.02, 20, 0.004), 0, 0, 0, { tilt: Math.PI / 2 })), "#4a3a6a").add("gloss", out(cutTorus(0.175, 0.026, Math.PI * 2), 0.01), "#ffffff");
    for (let i = 0; i < 5; i++) trim.add("gloss", out(put(plain(new THREE.ConeGeometry(0.022, 0.2, 5)), 0, 0.27, 0.004).rotateZ(i * 1.257 + 0.4)), "#ffffff");
  }
  glass.add(await trim.glue());
  if (sign) {
    const { mesh } = new Label(sign.split(" ").map((text) => ({ text, size: 132 })), 0.84, 0.36, { background: "#fff6df", ink: "#4a3a6a", border: "#d9793f" }, 0.25);
    // Round its belly.
    mesh.geometry.dispose();
    mesh.geometry = belly(radius + 0.012);
    mesh.position.y = 0.62;
    glass.add(mesh);
  }
  const heap = new Workbench("coins in a jar");
  const random = new Random("coins in a jar");
  const top = high * 0.8;
  heap.add("gloss", put(turned(radius - 0.12, radius - 0.12, top - 0.06, 24, 0.05), 0, (top + 0.04) / 2, 0), "#e5a52c");
  const lies = (x: number, y: number, z: number, flat: number) => heap.add("gloss", put(littleCoin(), 0, 0, 0, { tilt: random.range(-flat, flat), lean: random.range(-flat, flat), turn: random.range(0, 6) }).translate(x, y, z), random.next() > 0.3 ? GOLD : "#ffdc74");
  for (let i = 0; i < 74; i++) {
    const turn = i * 2.4;
    lies(Math.sin(turn) * (radius - 0.13), 0.14 + (i / 74) * (top - 0.2), Math.cos(turn) * (radius - 0.13), 1.1);
  }
  for (let i = 0; i < 22; i++) lies(Math.sin(i * 2.4) * Math.sqrt(i / 22) * (radius - 0.14), top - 0.02 + (1 - i / 22) * 0.1, Math.cos(i * 2.4) * Math.sqrt(i / 22) * (radius - 0.14), 0.4);
  return { glass, coins: (await heap.glue()).translateY(0) };
}

import * as THREE from "three";
import { HALL_LENGTH } from "./hall-light.ts";
import { board, Label, put, turned, Workbench } from "./workshop.ts";

/** Whoever turns round before the wagon has left sees the door they came through, and not where the world ends. */
export async function wayIn(): Promise<THREE.Group> {
  const bench = new Workbench("way in");
  const PLANKS = ["#d8a878", "#cf9c6b", "#deb286", "#c99463"] as const;
  const [WIDE, TALL, ACROSS] = [0.66, 3.9, 11];
  for (let i = 0; i < ACROSS; i++) bench.add("paint", put(board(WIDE - 0.015, TALL, 0.12, 0.02), (i - (ACROSS - 1) / 2) * WIDE, TALL / 2 - 0.05, (i % 2) * 0.02), PLANKS[(i * 3) % PLANKS.length], 0.7);
  bench.add("paint", put(board(1.7, 2.45, 0.1, 0.05), 0, 1.22, 0.1), "#c93c2c", 0.6);
  for (const [y, tall] of [[0.68, 0.85], [1.78, 0.95]] as const) bench.add("paint", put(board(1.3, tall, 0.06, 0.03), 0, y, 0.15), "#e0604f", 0.5);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.2, 2.6, 0.2, 0.04), side * 0.95, 1.3, 0.12), "#efb52f", 0.6);
  bench.add("paint", put(board(2.3, 0.22, 0.24, 0.05), 0, 2.6, 0.13), "#efb52f", 0.6);
  bench.add("gold", put(turned(0.075, 0.075, 0.09, 18, 0.03), 0.66, 1.2, 0.22, { tilt: Math.PI / 2 }));
  const group = await bench.glue();
  const { mesh } = new Label([{ text: "YOU CAME IN HERE", size: 118 }], 1.5, 0.3, { background: "#fff6df", ink: "#5a3a2c", border: "#e0a04a" }, 0.2);
  mesh.position.set(0, 2.92, 0.12);
  group.add(mesh);
  group.position.z = HALL_LENGTH - 0.3;
  group.rotation.y = Math.PI;
  return group;
}

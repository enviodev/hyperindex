import * as THREE from "three";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { place } from "../world/assets.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import { board, cord, cutOut, PAINT, plain, put, roundedShape, turned, Workbench } from "../world/workshop.ts";

// What the secret keeper is tried with. Each fits in a cube of one, with its middle at the origin, and faces +z.

const ball = (bench: Workbench, [wide, high, deep]: readonly [number, number, number], color: string, x: number, y: number, z: number, around = 18) => bench.add("paint", put(plain(new THREE.SphereGeometry(1, around, Math.round(around * 0.7)).scale(wide, high, deep)), x, y, z), color, 0);
/** Two shiny eyes, a smile and red cheeks. `round` is how far in front of its middle it is on something round, which it follows. */
function face(bench: Workbench, x: number, y: number, z: number, size: number, isSmiling = true, round = 0): void {
  const back = (aside: number) => (round ? round - Math.sqrt(Math.max(0, round * round - aside * aside)) : 0);
  for (const side of [-1, 1]) {
    ball(bench, [size * 0.17, size * 0.21, size * 0.08], "#2b2430", x + side * size * 0.42, y, z - back(size * 0.42));
    ball(bench, [size * 0.055, size * 0.065, size * 0.04], "#ffffff", x + side * size * 0.42 - size * 0.05, y + size * 0.08, z + size * 0.07 - back(size * 0.42), 10);
    ball(bench, [size * (round ? 0.12 : 0.15), size * 0.09, size * (round ? 0.1 : 0.04)], "#f0938c", x + side * size * (round ? 0.68 : 0.78), y - size * 0.27, z - size * 0.03 - back(size * 0.68), 12);
  }
  const lips: [number, number, number][] = isSmiling ? [[-0.16, -0.2, 0], [0, -0.32, 0.02], [0.16, -0.2, 0]] : [[-0.1, -0.27, 0], [0, -0.25, 0.02], [0.1, -0.27, 0]];
  bench.add("matt", cord(lips.map(([dx, dy, dz]) => [x + dx * size, y + dy * size, z + dz * size]), size * 0.035, 10), "#2b2430");
}
const PEEL = "#f7ce46";
const FRUIT = "#fff1c4";
/** Along the banana, from its stalk to its tip. */
const BEND: [number, number, number][] = [[-0.2, 0.43, 0], [-0.03, 0.2, 0], [0, -0.05, 0], [-0.1, -0.32, 0], [-0.24, -0.45, 0]];

export interface Banana {
  group: THREE.Group;
  /** 0 is shut and 1 hangs down all round. */
  peel(share: number): void;
}
export async function bananaTelephone(): Promise<Banana> {
  const curve = new THREE.CatmullRomCurve3(BEND.map((point) => new THREE.Vector3(...point)));
  /** Fat in the middle. */
  const fat = (thick: number, from = 0, to = 1): THREE.BufferGeometry => {
    const geometry = new THREE.TubeGeometry(curve, 26, 1, 18);
    const [position, centre, away] = [geometry.getAttribute("position"), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < position.count; i++) {
      const t = Math.floor(i / 19) / 26;
      curve.getPointAt(t, centre);
      const wide = thick * Math.sqrt(Math.max(0.002, Math.sin(Math.PI * THREE.MathUtils.clamp((t - from) / (to - from), 0, 1))));
      away.fromBufferAttribute(position, i).sub(centre).multiplyScalar(wide).add(centre);
      position.setXYZ(i, away.x, away.y, away.z);
    }
    geometry.computeVertexNormals();
    return plain(geometry);
  };
  const [skin, inside] = [new Workbench("banana").add("paint", fat(0.155), PEEL, 0), new Workbench("banana-in").add("paint", fat(0.118, 0.02), FRUIT, 0)];
  skin.add("paint", put(turned(0.035, 0.05, 0.1, 10), -0.235, 0.47, 0, { lean: 0.75 }), "#8a6a3a", 0);
  ball(skin, [0.04, 0.03, 0.04], "#6d5230", -0.25, -0.455, 0, 10);
  face(skin, 0, 0.05, 0.15, 0.17, true, 0.155);
  // Buttons, such as a telephone has.
  for (let i = 0; i < 6; i++) ball(skin, [0.017, 0.017, 0.012], [PAINT.red, PAINT.teal, PAINT.navy][i % 3]!, -0.055 + (i % 2) * 0.06 - Math.floor(i / 2) * 0.022, -0.1 - Math.floor(i / 2) * 0.055, 0.147 - Math.floor(i / 2) * 0.009, 10);
  const group = new THREE.Group();
  const [shut, fruit] = [await skin.glue(), await inside.glue()];
  const strips = await Promise.all([0, 1, 2].map(async (i) => {
    const strip = await new Workbench(`strip-${i}`).add("paint", put(cutOut(roundedShape(0.16, 0.42, 0.075), 0.025, 0.008), 0, 0.2, 0), i % 2 ? "#f2c234" : PEEL, 0).glue();
    const hinge = new THREE.Group().add(strip);
    hinge.position.set(-0.02, -0.12, 0);
    hinge.rotation.order = "YXZ";
    hinge.rotation.y = i * 2.1;
    group.add(hinge);
    return hinge;
  }));
  group.add(shut, fruit);
  const peel = (share: number) => {
    shut.visible = share < 0.05;
    for (const strip of strips) {
      strip.visible = share >= 0.05;
      strip.children[0]!.position.z = 0.1;
      strip.rotation.x = share * 2.1;
    }
  };
  peel(0);
  return { group, peel };
}

/** A cardboard window with a slot and something in it that worries. `shutter` comes down over it. */
export async function askingWindow(): Promise<{ group: THREE.Group; shutter: THREE.Group; wall: THREE.Group; slot: THREE.Vector3 }> {
  const bench = new Workbench("asking-window").add("card", put(board(0.98, 0.86, 0.05, 0.03), 0, 0, 0)).add("paint", put(board(0.98, 0.13, 0.065, 0.025), 0, 0.37, 0.005), PAINT.red, 0.2).add("paint", put(board(0.84, 0.55, 0.02, 0.02), 0, 0.01, 0.028), "#fff6df", 0);
  for (const [i, color] of ["#ffd35c", "#8fd0a8", "#f4a9a0"].entries()) ball(bench, [0.03, 0.03, 0.02], color, -0.4 + i * 0.085, 0.37, 0.045, 14);
  face(bench, 0, 0.09, 0.045, 0.22, false);
  bench.add("paint", put(board(0.5, 0.1, 0.03, 0.02), 0, -0.16, 0.04), PAINT.yellow, 0).add("matt", put(board(0.4, 0.034, 0.012, 0.005), 0, -0.16, 0.056), "#4a3a34");
  const flap = new Workbench("shutter");
  for (let i = 0; i < 5; i++) flap.add("paint", put(board(0.9, 0.158, 0.035, 0.03), 0, -0.08 - i * 0.15, 0), i % 2 ? "#6fb6b0" : "#83c7bf", 0.2);
  flap.add("paint", put(board(0.3, 0.05, 0.05, 0.024), 0, -0.7, 0.03), PAINT.orange, 0.2);
  const behind = new Workbench("wall");
  for (let row = 0; row < 5; row++) for (let i = 0; i < 4; i++) behind.add("paint", put(board(0.215, 0.15, 0.06, 0.03), (i - 1.5) * 0.225 + (row % 2 ? 0.05 : -0.05), (row - 2) * 0.16, 0), ["#e79a7a", "#eea98a", "#dd8c70"][(row + i) % 3]!, 0.2);
  face(behind, 0, 0.02, 0.045, 0.2);
  const [group, shutter, wall] = [await bench.glue(), await flap.glue(), await behind.glue()];
  shutter.position.set(0, 0.36, 0.075);
  wall.visible = false;
  const root = new THREE.Group().add(group, shutter, wall);
  return { group: root, shutter, wall, slot: new THREE.Vector3(0, -0.16, 0.07) };
}

const SCRIBBLE = { width: 256, height: 180 };
/** A paper with something on it that nobody can read: loops. There is not one word on it, nor will there ever be. */
export function secretPaper(): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [SCRIBBLE.width, SCRIBBLE.height];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fffaf0";
  context.fillRect(0, 0, SCRIBBLE.width, SCRIBBLE.height);
  context.fillStyle = "#e9dcc0";
  context.fillRect(SCRIBBLE.width / 2 - 2, 0, 4, SCRIBBLE.height);
  context.lineWidth = 7;
  context.lineCap = "round";
  for (let i = 0; i < 6; i++) {
    context.strokeStyle = ["#c93c2c", "#2f8a8c", "#4a82bd"][i % 3]!;
    context.beginPath();
    for (let t = 0; t <= 30; t++) context.lineTo((i % 2 ? 148 : 22) + t * 2.6 + Math.sin(t * 1.4) * 6, 38 + Math.floor(i / 2) * 50 + Math.cos(t * 1.4) * 11);
    context.stroke();
  }
  const map = canvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.9, side: THREE.DoubleSide, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.25 });
  litByHalls(material);
  readable(material);
  const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.436), material);
  paper.castShadow = true;
  return paper;
}
/** The same one, folded and put on somebody's head. */
export async function paperHat(): Promise<THREE.Group> {
  const side = new THREE.Shape([new THREE.Vector2(-0.4, 0), new THREE.Vector2(0.4, 0), new THREE.Vector2(0, 0.42)]);
  const brim = new THREE.Shape([new THREE.Vector2(-0.46, -0.05), new THREE.Vector2(0.46, -0.05), new THREE.Vector2(0.4, 0.09), new THREE.Vector2(-0.4, 0.09)]);
  const bench = new Workbench("hat");
  for (const tilt of [-0.3, 0.3]) bench.add("matt", put(cutOut(side, 0.02, 0.004), 0, 0, tilt * -0.45, { tilt }), "#fffaf0").add("matt", put(cutOut(brim, 0.02, 0.004), 0, 0, tilt * -0.62, { tilt }), "#f4e6c8");
  bench.add("matt", cord([[-0.12, 0.16, 0.1], [-0.05, 0.22, 0.09], [0.02, 0.15, 0.1], [0.1, 0.2, 0.09]], 0.012, 14), PAINT.red);
  return bench.glue();
}

export type PlaceId = "telephone" | "window-sill" | "tin" | "grandma";
export interface HidingPlace {
  group: THREE.Group;
  /** Where the paper ends up. */
  mouth: THREE.Vector3;
  /** What moves when something has been put there: 0 to 1. */
  move(share: number): void;
}
const still = () => {};
export const HIDING_PLACES: Record<PlaceId, () => Promise<HidingPlace>> = {
  telephone: async () => {
    const bench = new Workbench("telephone").add("paint", put(board(0.5, 0.82, 0.12, 0.09), 0, 0, 0), PAINT.pink, 0.1).add("paint", put(board(0.4, 0.58, 0.02, 0.04), 0, 0.03, 0.058), "#bfe6ee", 0);
    face(bench, 0, 0.05, 0.07, 0.2);
    ball(bench, [0.04, 0.04, 0.02], PAINT.cream, 0, -0.33, 0.06, 14);
    bench.add("paint", put(turned(0.085, 0.085, 0.07, 20), 0.16, 0.42, 0.02, { tilt: Math.PI / 2 }), PAINT.navy, 0).add("gloss", put(plain(new THREE.SphereGeometry(0.052, 16, 10)), 0.16, 0.42, 0.045), "#a9d8f0");
    return { group: await bench.glue(), mouth: new THREE.Vector3(0, 0, 0.2), move: still };
  },
  "window-sill": async () => {
    const bench = new Workbench("sill").add("paint", put(board(0.8, 0.8, 0.03, 0.02), 0, 0.03, -0.06), "#a7dcf2", 0);
    for (const side of [-1, 1]) bench.add("paint", put(board(0.09, 0.86, 0.09, 0.03), side * 0.4, 0.03, 0), PAINT.cream, 0.3).add("paint", put(board(0.89, 0.09, 0.09, 0.03), 0, 0.03 + side * 0.4, 0), PAINT.cream, 0.3);
    bench.add("paint", put(board(0.98, 0.07, 0.28, 0.03), 0, -0.4, 0.08), PAINT.orange, 0.3);
    ball(bench, [0.13, 0.13, 0.02], "#ffd35c", 0.2, 0.22, -0.04);
    for (const x of [-0.24, -0.1]) ball(bench, [0.12, 0.07, 0.02], "#ffffff", x, 0.2 - x * 0.1, -0.03, 14);
    const bird = new Workbench("pigeon");
    ball(bird, [0.17, 0.16, 0.13], "#93a7c4", 0, 0, 0);
    ball(bird, [0.12, 0.115, 0.11], "#a9bbd4", 0.03, 0.17, 0.02);
    ball(bird, [0.1, 0.035, 0.09], "#7fc2a8", 0.02, 0.09, 0.03, 14);
    face(bird, 0.03, 0.19, 0.12, 0.105);
    bird.add("paint", put(plain(new THREE.ConeGeometry(0.026, 0.07, 10)), 0.03, 0.165, 0.15, { tilt: Math.PI / 2 }), PAINT.orange, 0);
    const pigeon = await bird.glue();
    pigeon.position.set(0.12, -0.9, 0.1);
    const group = new THREE.Group().add(await bench.glue(), pigeon);
    return {
      group, mouth: new THREE.Vector3(-0.14, -0.2, 0.14),
      move: (share) => {
        const up = Math.min(1, share * 5, (1 - share) * 6);
        pigeon.visible = share > 0 && share < 1;
        pigeon.position.y = -0.62 + up * 0.42;
        pigeon.rotation.z = Math.sin(share * 40) * 0.09 * up;
        pigeon.rotation.x = Math.sin(share * 26) * 0.12 * up;
      },
    };
  },
  tin: async () => {
    const bench = new Workbench("tin").add("paint", put(turned(0.36, 0.34, 0.42, 34, 0.05), 0, -0.13, 0), PAINT.red, 0.1).add("paint", put(plain(new THREE.TorusGeometry(0.352, 0.022, 8, 34)), 0, 0.06, 0, { tilt: Math.PI / 2 }), PAINT.cream, 0).add("matt", put(turned(0.31, 0.31, 0.02, 30), 0, 0.079, 0), "#7d3a30");
    face(bench, 0, -0.1, 0.345, 0.2);
    const lid = await new Workbench("lid").add("paint", put(turned(0.375, 0.385, 0.09, 34, 0.035), 0, 0, 0), PAINT.yellow, 0.1).add("paint", put(plain(new THREE.SphereGeometry(0.06, 16, 12)), 0, 0.07, 0), PAINT.red, 0).glue();
    const group = new THREE.Group().add(await bench.glue(), lid);
    const move = (share: number) => {
      const shut = Math.min(1, share * 2);
      lid.position.set(0.42 * (1 - shut), 0.1 - 0.2 * (1 - shut) + Math.sin(shut * Math.PI) * 0.3, -0.12 * (1 - shut));
      lid.rotation.z = -1.1 * (1 - shut);
    };
    move(0);
    return { group, mouth: new THREE.Vector3(0, 0.05, 0.02), move };
  },
  grandma: async () => {
    // A chest of drawers with a round one on top: her cardigan, her glasses, her bun.
    const bench = new Workbench("grandma").add("wood", put(board(0.8, 0.42, 0.34, 0.04), 0, -0.26, 0)).add("paint", put(board(0.7, 0.13, 0.03, 0.02), 0, -0.375, 0.17), PAINT.cream, 0.2);
    ball(bench, [0.03, 0.03, 0.03], PAINT.orange, 0, -0.375, 0.2, 12);
    ball(bench, [0.23, 0.18, 0.15], "#b088c4", 0, 0.05, -0.03);
    ball(bench, [0.2, 0.19, 0.17], "#f3c7a2", 0, 0.24, 0);
    ball(bench, [0.215, 0.14, 0.17], "#f1ede6", 0, 0.33, -0.05);
    ball(bench, [0.09, 0.08, 0.08], "#f1ede6", 0, 0.46, -0.04, 14);
    face(bench, 0, 0.23, 0.165, 0.17);
    for (const side of [-1, 1]) bench.add("gold", put(plain(new THREE.TorusGeometry(0.056, 0.009, 7, 20)), side * 0.071, 0.232, 0.18), "#e0b23c");
    const drawer = await new Workbench("drawer").add("paint", put(board(0.7, 0.15, 0.03, 0.02), 0, 0, 0.16), PAINT.yellow, 0.2).add("paint", put(plain(new THREE.SphereGeometry(0.032, 12, 10)), 0, 0, 0.19), PAINT.orange, 0).add("wood", put(board(0.64, 0.02, 0.3, 0.005), 0, -0.05, 0)).glue();
    drawer.position.y = -0.18;
    const group = new THREE.Group().add(await bench.glue(), drawer);
    const move = (share: number) => void (drawer.position.z = 0.24 * (1 - Math.min(1, share * 2.2)));
    move(0);
    return { group, mouth: new THREE.Vector3(0, -0.16, 0.3), move };
  },
};

/** The duck. She stands on y = 0, and is one high. */
export async function theDuck(): Promise<THREE.Group> {
  await document.fonts.load(`400 40px ${FONTS.hand}`);
  return new THREE.Group().add(await place("rubber_duck_toy", { height: 1 }));
}

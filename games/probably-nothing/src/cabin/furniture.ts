import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { FONTS } from "../engine/text.ts";
import { type ChapterId, CHAPTERS } from "../../shared/chapters.ts";
import { place } from "../world/assets.ts";
import { toyMaterial } from "../world/toys.ts";
import { ON_THE_TIN } from "../story/collapse-lines.ts";
import { PAGES } from "../story/pages.ts";
import { board, buttonShape, cord, cutOut, glassMaterial, Label, PAINT, plain, put, roundedShape, turned, Workbench } from "../world/workshop.ts";
import { BACK, CEILING, FRONT, HALF, TEAR, WINDOW } from "./floor-plan.ts";

const PAPER = { background: "#fbf0d4", ink: "#33271d" } as const;
const hand = (text: string, size: number) => ({ text, size, font: FONTS.hand, weight: 400 });

// ---- The room itself ----

/** Floor, walls and skirting. The wall behind the desk is a piece of its own, for it doesn't always stand. */
export async function shell(): Promise<{ group: THREE.Group; backWall: THREE.Group }> {
  const [room, wallBehindDesk] = [new Workbench("room"), new Workbench("back wall")];
  const depth = FRONT - BACK;
  const middle = (FRONT + BACK) / 2;
  for (let i = 0; i < 22; i++) room.add("oak", put(board((HALF * 2) / 22 - 0.004, 0.03, depth, 0.005, 1.3), -HALF + ((i + 0.5) * HALF * 2) / 22, -0.015 + Math.sin(i * 7) * 0.0015, middle));

  // Whoever painted it ran out of teal at about the height of a small arm.
  const walls = [
    { length: HALF * 2, at: (along: number) => [along, BACK - 0.02] as const, turn: 0 },
    { length: HALF * 2, at: (along: number) => [along, FRONT + 0.02] as const, turn: 0 },
    { length: depth, at: (along: number) => [-HALF - 0.02, middle + along] as const, turn: Math.PI / 2 },
    { length: depth, at: (along: number) => [HALF + 0.02, middle + along] as const, turn: Math.PI / 2 },
  ];
  const upper = ["#f6dfa9", "#f8e6b9", "#f4d99c", "#f7e2b0"];
  const lower = ["#4d9c98", "#438f8c", "#56a5a0"];
  for (const [w, { length, at, turn }] of walls.entries()) {
    const bench = w === 0 ? wallBehindDesk : room;
    const count = Math.round(length / 0.21);
    const width = length / count;
    for (let i = 0; i < count; i++) {
      const [x, z] = at((i + 0.5) * width - length / 2);
      const seed = i * 13 + w * 7;
      const dado = 0.93 + Math.sin(seed) * 0.012;
      bench.add("paint", put(board(width - 0.004, dado, 0.04, 0.008), x, dado / 2, z, { turn }), lower[seed % 3]!, -0.6);
      const plank = (from: number, to: number, low: number, high: number) => {
        if (to - from > 0.01) bench.add("paint", put(board(to - from, high - low, 0.034, 0.007), w < 2 ? (from + to) / 2 : x, (low + high) / 2, z, { turn }), upper[(seed * 3) % 4]!, -0.8);
      };
      const [left, right] = w < 2 ? [x - width / 2 + 0.002, x + width / 2 - 0.002] : [0, width - 0.004];
      const [from, to] = [Math.max(left, WINDOW.x - WINDOW.width / 2), Math.min(right, WINDOW.x + WINDOW.width / 2)];
      if (w > 0 || from >= to) {
        plank(left, right, 0.9, CEILING);
        continue;
      }
      // Sawn round the window.
      plank(left, from, 0.9, CEILING);
      plank(to, right, 0.9, CEILING);
      plank(from, to, 0.9, WINDOW.y - WINDOW.height / 2);
      plank(from, to, WINDOW.y + WINDOW.height / 2, CEILING);
    }
    const [x, z] = at(0);
    const inward = w === 0 ? [0, 0.026] : w === 1 ? [0, -0.026] : w === 2 ? [0.026, 0] : [-0.026, 0];
    bench.add("paint", put(board(length, 0.055, 0.03, 0.01), x + inward[0]!, 0.94, z + inward[1]!, { turn }), PAINT.cream, 0.6);
    bench.add("paint", put(board(length, 0.12, 0.03, 0.01), x + inward[0]!, 0.06, z + inward[1]!, { turn }), PAINT.navy, 0.6);
  }
  const [group, backWall] = await Promise.all([room.glue(), wallBehindDesk.glue()]);
  group.add(backWall);
  return { group, backWall };
}
/** The bed that is the roof: its slats, with the mattress sagging between them. */
export async function ceiling(): Promise<THREE.Group> {
  const bench = new Workbench("ceiling");
  const depth = FRONT - BACK;
  const middle = (FRONT + BACK) / 2;
  const slat = (from: number, to: number, i: number, lean = 0) => bench.add("wood", put(board(to - from, 0.045, 0.24, 0.012, 1.1), (from + to) / 2, CEILING + 0.02, BACK + ((i + 0.5) * depth) / 11, { turn: Math.sin(i * 5) * 0.006, lean }));
  for (let i = 0; i < 11; i++) {
    if (i !== 1) {
      slat(-HALF, HALF, i);
      continue;
    }
    // Snapped, and what is left of it hangs down a little.
    slat(-HALF, TEAR.x - TEAR.along / 2, i, -0.03);
    slat(TEAR.x + TEAR.along / 2, HALF, i, 0.012);
  }
  for (const x of [-1.6, 1.6]) bench.add("paint", put(board(0.14, 0.15, depth, 0.02), x, CEILING - 0.075, middle), PAINT.red, 0.7);
  const bed = await bench.glue();
  const mattress = new THREE.PlaneGeometry(HALF * 2, depth, 30, 88).rotateX(Math.PI / 2);
  const position = mattress.getAttribute("position");
  for (let i = 0; i < position.count; i++) position.setY(i, -0.035 * Math.max(0, Math.cos(((position.getZ(i) + depth / 2) / depth) * 11 * Math.PI * 2)) + 0.01 * Math.sin(position.getX(i) * 4));
  const corners = Array.from(mattress.getIndex()!.array);
  const isTorn = (corner: number) => Math.abs(position.getX(corner) - TEAR.x) < TEAR.along / 2 + 0.02 && Math.abs(position.getZ(corner) + middle - TEAR.z) < TEAR.deep / 2;
  mattress.setIndex(corners.filter((_, i) => !corners.slice(i - (i % 3), i - (i % 3) + 3).every(isTorn)));
  mattress.computeVertexNormals();
  const ticking = new THREE.Mesh(plain(mattress, 0.5), await toyMaterial("gingham"));
  ticking.position.set(0, CEILING + 0.085, middle);
  ticking.castShadow = ticking.receiveShadow = true;
  bed.add(ticking, roofLining());
  return bed;
}

/** Plaited out of old jumpers, from the middle outwards. */
export async function rug(): Promise<THREE.Group> {
  const bench = new Workbench("rug");
  const colors = [PAINT.red, PAINT.cream, PAINT.teal, PAINT.yellow, PAINT.cream, PAINT.navy, PAINT.pink, PAINT.cream, PAINT.orange, PAINT.green, PAINT.cream, PAINT.red];
  for (const [i, color] of colors.entries()) {
    const radius = 0.045 + i * 0.078;
    bench.add("knit", put(plain(new THREE.TorusGeometry(radius, 0.043, 8, 40 + i * 5).rotateX(Math.PI / 2).scale(1.55, 0.42, 1), 0.35), 0, 0.012, 0), color);
  }
  return bench.glue();
}

const LINED = { thick: 0.03, behind: 0.07, wide: HALF * 2 + 0.6, deep: FRONT - BACK + 0.6, middle: (FRONT + BACK) / 2, top: CEILING + 0.16 };
function lined(parts: THREE.BufferGeometry[]): THREE.Mesh {
  const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ color: "#3b2530", roughness: 1 }));
  mesh.castShadow = true;
  return mesh;
}
/** What is behind the planks. They never meet quite, and without it the sun would come in between them. */
export function lining(): THREE.Mesh {
  const { thick, behind, wide, deep, middle, top } = LINED;
  const hole = { left: WINDOW.x - WINDOW.width / 2 - 0.12, right: WINDOW.x + WINDOW.width / 2 + 0.05, low: WINDOW.y - WINDOW.height / 2 - 0.05, high: WINDOW.y + WINDOW.height / 2 + 0.12 };
  const back = (left: number, right: number, low: number, high: number) => new THREE.BoxGeometry(right - left, high - low, thick).translate((left + right) / 2, (low + high) / 2, BACK - behind - thick / 2);
  return lined([
    back(-wide / 2, hole.left, 0, top), back(hole.right, wide / 2, 0, top), back(hole.left, hole.right, 0, hole.low), back(hole.left, hole.right, hole.high, top),
    new THREE.BoxGeometry(wide, top, thick).translate(0, top / 2, FRONT + behind + thick / 2),
    ...[-1, 1].map((side) => new THREE.BoxGeometry(thick, top, deep).translate(side * (HALF + behind + thick / 2), top / 2, middle)),
  ]);
}
/** And over the slats, but for the tear. */
function roofLining(): THREE.Mesh {
  const { thick, wide, deep, middle, top } = LINED;
  const roof = (left: number, right: number, far: number, near: number) => new THREE.BoxGeometry(right - left, thick, near - far).translate((left + right) / 2, top, (far + near) / 2);
  const roofRound = (left: number, right: number, far: number, near: number) => [
    roof(-wide / 2, left, middle - deep / 2, middle + deep / 2), roof(right, wide / 2, middle - deep / 2, middle + deep / 2), roof(left, right, middle - deep / 2, far), roof(left, right, near, middle + deep / 2),
  ];
  return lined(roofRound(TEAR.x - TEAR.along / 2 - 0.1, TEAR.x + TEAR.along / 2 + 0.1, TEAR.z - TEAR.deep / 2 - 0.1, TEAR.z + TEAR.deep / 2 + 0.1));
}

/** The window. What is behind its glass is the wood. */
export async function windowFrame(width: number, height: number): Promise<THREE.Group> {
  const bench = new Workbench("window");
  const [w, h] = [width / 2, height / 2];
  for (const side of [-1, 1]) {
    bench.add("paint", put(board(0.08, height + 0.12, 0.08, 0.014), side * (w + 0.03), 0, 0), PAINT.cream, 0.6);
    bench.add("paint", put(board(width + 0.14, 0.08, side < 0 ? 0.16 : 0.08, 0.014), 0, side * (h + 0.03), side < 0 ? 0.04 : 0), PAINT.cream, 0.6);
    const folds = new THREE.PlaneGeometry(0.3, height + 0.2, 36, 12);
    const position = folds.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      const down = 0.5 - position.getY(i) / (height + 0.2);
      // Tied back with a bit of wool, two thirds of the way down.
      const waist = 1 - 0.55 * Math.exp(-(((down - 0.66) / 0.16) ** 2));
      const across = position.getX(i);
      position.setXYZ(i, side * (w + 0.13) + (across + side * 0.12) * waist - side * 0.12, position.getY(i) + 0.03, 0.085 + Math.sin(across * 95) * 0.022 * waist);
    }
    folds.computeVertexNormals();
    bench.add("gingham", plain(folds, 0.32));
    bench.add("knit", put(plain(new THREE.TorusGeometry(0.075, 0.014, 8, 20).rotateX(Math.PI / 2).scale(1, 1, 0.55), 0.2), side * (w + 0.12), -0.16 * height - 0.0, 0.085), PAINT.red);
  }
  bench.add("paint", put(board(0.035, height, 0.045, 0.006), 0, 0, 0), PAINT.cream, 0.5).add("paint", put(board(width, 0.035, 0.045, 0.006), 0, 0.03, 0), PAINT.cream, 0.5);
  bench.add("wood", put(turned(0.014, 0.014, width + 0.62, 12), 0, h + 0.14, 0.085, { lean: Math.PI / 2 }));
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.032, 16, 12)), side * (w + 0.33), h + 0.14, 0.085), PAINT.red);
  return bench.glue();
}

/** On the left wall. Somebody has brought the stove to reason. */
export const POSTER = {
  width: 930, height: 690, look: { background: "#ffe27a", ink: "#b8331f", border: "#b8331f" },
  lines: [hand("HAVE YOU TRIED", 96), hand("TURNING IT OFF?", 122), hand("The stove, yes. A blockchain, no.", 58)],
};

// ---- What stands in it ----

/** Where the top drawer on the right goes, from the middle of the desk. */
export const SOCK_DRAWER_AT = { x: 0.74, y: 0.61 };
/** A plank on two chests of drawers. It stands on y = 0, with its top at `height`. */
export async function desk(height: number): Promise<THREE.Group> {
  const bench = new Workbench("desk");
  for (let i = 0; i < 4; i++) bench.add("oak", put(board(2.04, 0.04, 0.236, 0.01, 1), 0, height - 0.02 + Math.sin(i * 3) * 0.0008, -0.357 + i * 0.238));
  const colors = [[PAINT.pink, PAINT.cream, PAINT.yellow], [PAINT.yellow, PAINT.pink, PAINT.cream]];
  for (const [c, side] of [-1, 1].entries()) {
    bench.add("paint", put(board(0.46, height - 0.1, 0.84, 0.014), side * 0.74, (height - 0.04) / 2 + 0.03, 0), side < 0 ? PAINT.red : PAINT.blue, 0.6);
    for (let i = 0; i < 3; i++) {
      // That one moves, and somebody lives in it.
      if (side > 0 && i === 2) continue;
      const y = 0.18 + i * 0.215;
      bench.add("paint", put(board(0.4, 0.19, 0.03, 0.012), side * 0.74, y, 0.425), colors[c]![i]!, 0.55);
      bench.add("gloss", put(buttonShape().scale(0.06, 0.09, 0.06), side * 0.74, y, 0.44, { tilt: Math.PI / 2 }), [PAINT.teal, PAINT.red, PAINT.navy][(i + c) % 3]!);
    }
    for (const z of [-0.36, 0.36]) for (const x of [-0.17, 0.17]) bench.add("wood", put(turned(0.03, 0.024, 0.06, 14), side * 0.74 + x, 0.03, z));
  }
  return bench.glue();
}

/** A red telephone, made of one block and most of a rolling pin. The receiver lifts off. */
export async function telephone(): Promise<{ group: THREE.Group; receiver: THREE.Group }> {
  const base = new Workbench("telephone");
  const side = new THREE.Shape().moveTo(-0.15, 0).lineTo(0.16, 0).lineTo(0.15, 0.06).lineTo(0.02, 0.23).lineTo(-0.14, 0.23).closePath();
  base.add("paint", put(plain(new THREE.ExtrudeGeometry(side, { depth: 0.27, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 3 }).translate(0, 0, -0.135)).rotateY(-Math.PI / 2), 0, 0.012, 0), PAINT.red, 0.6);
  // The dial leans back with the front of the block.
  const lean = Math.atan2(0.13, 0.17);
  const dial = (geometry: THREE.BufferGeometry) => geometry.rotateX(Math.PI / 2 - lean).translate(0, 0.157, 0.1);
  base.add("paint", dial(turned(0.092, 0.092, 0.016, 40, 0.004)), PAINT.cream, 0.4);
  base.add("paint", dial(turned(0.034, 0.034, 0.03, 24, 0.005)), PAINT.yellow, 0.4);
  for (let i = 0; i < 10; i++) {
    const angle = -0.9 + (i / 11) * Math.PI * 2;
    base.add("gloss", dial(plain(new THREE.CylinderGeometry(0.0135, 0.0135, 0.004, 16)).translate(Math.cos(angle) * 0.066, 0.0085, Math.sin(angle) * 0.066)), "#3a2a22");
  }
  for (const x of [-0.07, 0.07]) base.add("wood", put(turned(0.016, 0.02, 0.05, 14), x, 0.262, -0.055));
  for (const x of [-1, 1]) for (const z of [-0.09, 0.09]) base.add("wood", put(turned(0.035, 0.035, 0.03, 20, 0.006), x * 0.155, 0.03, z, { lean: Math.PI / 2 }));
  const coil: [number, number, number][] = [];
  for (let i = 0; i <= 110; i++) {
    const t = i / 110;
    const middle = [-0.17 - Math.sin(t * Math.PI) * 0.13, 0.05 + t * 0.2 - Math.sin(t * Math.PI) * 0.09, -0.05] as const;
    coil.push([middle[0] + Math.cos(i * 0.9) * 0.014, middle[1] + Math.sin(i * 0.9) * 0.014, middle[2] + Math.sin(i * 0.9 + 1) * 0.008]);
  }
  base.add("gloss", cord(coil, 0.0035, 420), PAINT.navy);
  const top = new Workbench("receiver");
  top.add("paint", put(turned(0.026, 0.026, 0.27, 20, 0.01), 0, 0.045, 0, { lean: Math.PI / 2 }), PAINT.blue, 0.6);
  for (const x of [-1, 1]) top.add("paint", put(turned(0.04, 0.052, 0.07, 24, 0.012), x * 0.145, 0.02, 0), PAINT.blue, 0.5).add("gloss", put(plain(new THREE.CylinderGeometry(0.03, 0.03, 0.004, 20)), x * 0.145, -0.0165, 0), "#1d2a44");
  const receiver = await top.glue();
  receiver.position.set(0, 0.287, -0.055);
  const group = new THREE.Group();
  group.add(await base.glue(), receiver);
  return { group, receiver };
}

/** What is written on the pig's tag while there is nothing in it, and since there is something in it again. */
export const PIG_SAYS = { empty: ["GM-9", "EMPTY"], mended: ["NEW WORDS", "told to nobody"] } as const;
const PIG = {
  skin: "#e8705a", darker: "#d2543f", dark: "#2b1510", plaster: "#fbf0d4", middle: [0.006, 0.078, 0], ear: [-0.045, 0.141, 0.034],
  /** Radians that it lies on its side while it is empty, and from its side down to where it was opened: seen from the room either way. */
  lies: -THREE.MathUtils.degToRad(70), opensAt: 0.5,
} as const;
/** GM-9's piggy bank, 20 cm long, with its nose to the left and its tag before that. It lies there with its cork out, or stands on y = 0 with a plaster and a lock where that was. */
export async function piggyBank(isMended: boolean): Promise<THREE.Group> {
  const { skin, darker, dark, plaster, middle, ear, lies, opensAt } = PIG;
  const bench = new Workbench("piggy bank");
  const stands = isMended ? new THREE.Matrix4() : new THREE.Matrix4().makeRotationX(lies).setPosition(0, 0.041, 0.06);
  const add = (geometry: THREE.BufferGeometry, color: string) => bench.add("gloss", geometry.applyMatrix4(stands), color);
  const ball = (radius: number, [x, y, z]: readonly [number, number, number], [wide, high, deep]: readonly [number, number, number] = [1, 1, 1], [round, up]: readonly [number, number] = [8, 6]) => put(plain(new THREE.SphereGeometry(radius, round, up).scale(wide, high, deep)), x, y, z);
  const block = (width: number, height: number, depth: number) => plain(new THREE.BoxGeometry(width, height, depth));
  add(ball(0.06, middle, [1.42, 1.02, 1.06], [20, 13]), skin);
  add(put(turned(0.024, 0.029, 0.03, 16, 0.005), -0.085, 0.08, 0, { lean: Math.PI / 2 }), darker);
  for (const side of [-1, 1]) {
    add(ball(0.0045, [-0.1, 0.081, side * 0.009], [0.6, 1.4, 1]), dark);
    add(ball(0.0075, [-0.066, 0.102, side * 0.032]), dark);
    add(put(plain(new THREE.ConeGeometry(0.021, 0.04, 8).scale(0.5, 1, 1)), ear[0], ear[1], side * ear[2], { tilt: side * 0.35, lean: 0.3 }), darker);
    for (const x of [-0.042, 0.05]) add(put(turned(0.015, 0.014, 0.034, 10, 0.003), x, 0.017, side * 0.026), darker);
  }
  add(put(block(0.042, 0.005, 0.007), 0.012, 0.138, 0), dark);
  add(cord(Array.from({ length: 12 }, (_, i) => [0.088 + i * 0.0012, 0.088 + Math.sin(i * 0.9) * 0.011, Math.cos(i * 0.9) * 0.011] as const), 0.003, 12), darker);
  /** `out` is from its skin. */
  const onBelly = (geometry: THREE.BufferGeometry, out: number, color: string, up = 0) => add(geometry.translate(0, up, 0.0625 + out).rotateX(opensAt).translate(...middle), color);
  if (isMended) {
    for (const lean of [-0.75, 0.75]) onBelly(put(block(0.066, 0.017, 0.008), 0, 0, 0, { lean }), 0, plaster);
    onBelly(block(0.03, 0.025, 0.011), 0.008, "#e2b23c", -0.004);
    onBelly(plain(new THREE.TorusGeometry(0.0095, 0.0028, 6, 10, Math.PI)), 0.008, "#e2b23c", 0.008);
    onBelly(ball(0.003, [0, 0, 0]), 0.0135, dark, -0.004);
  } else {
    onBelly(put(turned(0.014, 0.014, 0.004, 14, 0.001), 0, 0, 0, { tilt: Math.PI / 2 }), -0.001, dark);
    bench.add("gloss", put(turned(0.013, 0.01, 0.026, 12, 0.002), 0.006, 0.013, 0.078, { lean: Math.PI / 2, turn: 0.4 }), "#c99a62");
  }
  const [large, small] = PIG_SAYS[isMended ? "mended" : "empty"];
  const tag = new Label([hand(large, isMended ? 31 : 40), hand(small, isMended ? 27 : 44)], 0.16, 0.09, { background: "#f2dca8", ink: "#33271d" });
  tag.mesh.position.set(-0.2, 0.047, 0.03);
  tag.mesh.rotation.x = -0.25;
  const tiedTo = new THREE.Vector3(ear[0], ear[1] + 0.012, ear[2]).applyMatrix4(stands);
  bench.add("gloss", cord([[-0.135, 0.084, 0.021], [-0.105, 0.1, 0.03], tiedTo.toArray()], 0.0018, 8), "#fbf0d4");
  return (await bench.glue()).add(tag.mesh);
}

/** A machine for guessing numbers. It is warm, it hums, and it makes toast. Its fans turn about z. */
export async function miningRig(glow: THREE.Material): Promise<{ group: THREE.Group; fans: THREE.Group[] }> {
  const bench = new Workbench("rig");
  const face = roundedShape(0.5, 0.74, 0.03);
  const FANS = [[-0.115, 0.2], [0.115, 0.2], [-0.115, 0.44], [0.115, 0.44]] as const;
  for (const [x, y] of FANS) face.holes.push(new THREE.Path().absarc(x, y - 0.32, 0.096, 0, Math.PI * 2, true) as THREE.Path);
  bench.add("paint", put(cutOut(face, 0.03), 0, 0.37, 0.2), PAINT.navy, 0.7);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.03, 0.74, 0.4, 0.012), side * 0.235, 0.37, 0), PAINT.navy, 0.7);
  bench.add("paint", put(board(0.5, 0.035, 0.44, 0.014), 0, 0.745, 0), PAINT.yellow, 0.7).add("paint", put(board(0.5, 0.74, 0.03, 0.012), 0, 0.37, -0.2), PAINT.navy);
  for (const [i, [x, y]] of FANS.entries()) bench.add("paint", put(plain(new THREE.TorusGeometry(0.101, 0.011, 10, 32)), x, y + 0.05, 0.232), [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.orange][i]!);
  // Its chimney is the middle of a roll of kitchen paper, twice.
  bench.add("card", put(turned(0.062, 0.062, 0.95, 26, 0.003), -0.13, 1.23, -0.1)).add("card", put(turned(0.069, 0.069, 1.0, 26, 0.003), -0.13, 2.15, -0.1)).add("matt", put(turned(0.071, 0.071, 0.07, 26, 0.002), -0.13, 1.68, -0.1), "#e9d9a6");
  // The toaster.
  bench.add("gloss", put(board(0.27, 0.15, 0.17, 0.045), 0.09, 0.835, 0.04), "#dfe6e4").add("matt", put(board(0.2, 0.006, 0.026, 0.002), 0.09, 0.909, 0.005), "#241c18").add("matt", put(board(0.2, 0.006, 0.026, 0.002), 0.09, 0.909, 0.07), "#241c18");
  bench.add("gloss", put(board(0.02, 0.018, 0.045, 0.006), 0.233, 0.86, 0.04), PAINT.red);
  const slice = roundedShape(0.145, 0.13, 0.03);
  for (const [i, z] of [0.005, 0.07].entries()) bench.add("felt", put(cutOut(slice, 0.02, 0.004), 0.09, 0.94 + i * 0.015, z - 0.01, { lean: i * 0.05 }), "#c98a4b").add("felt", put(cutOut(roundedShape(0.12, 0.105, 0.025), 0.023, 0.003), 0.09, 0.94 + i * 0.015, z - 0.0115, { lean: i * 0.05 }), "#f0cf94");
  const group = await bench.glue();
  const embers = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.5), glow);
  embers.position.set(0, 0.37, 0.12);
  group.add(embers);
  const fans = await Promise.all(FANS.map(async ([x, y], i) => {
    const fan = new Workbench(`fan-${i}`);
    for (let blade = 0; blade < 5; blade++) {
      const petal = new THREE.Shape().moveTo(0, 0.014).quadraticCurveTo(0.05, 0.055, 0.085, 0.022).quadraticCurveTo(0.085, -0.02, 0, -0.012);
      fan.add("gloss", cutOut(petal, 0.007, 0.0015).rotateX(0.45).rotateZ((blade / 5) * Math.PI * 2), PAINT.cream);
    }
    fan.add("gloss", put(turned(0.022, 0.022, 0.03, 18), 0, 0, 0.004, { tilt: Math.PI / 2 }), [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.orange][i]!);
    const made = await fan.glue();
    made.position.set(x, y + 0.05, 0.19);
    return made;
  }));
  group.add(...fans);
  const sign = new Label([hand("STOVE", 44)], 0.24, 0.055, PAPER);
  sign.mesh.position.set(-0.02, 0.69, 0.2325);
  sign.mesh.rotation.z = 0.02;
  group.add(sign.mesh);
  return { group, fans };
}

/** A toy chest with its lid up, too full to shut. About a metre wide. */
export async function toyChest(): Promise<THREE.Group> {
  const bench = new Workbench("chest");
  bench.add("paint", put(board(0.96, 0.3, 0.035, 0.012), 0, 0.17, 0.27), PAINT.green, 0.8).add("paint", put(board(0.96, 0.3, 0.035, 0.012), 0, 0.17, -0.27), PAINT.green, 0.8);
  for (const side of [-1, 1]) bench.add("paint", put(board(0.035, 0.3, 0.54, 0.012), side * 0.465, 0.17, 0), PAINT.green, 0.8).add("wood", put(board(0.05, 0.31, 0.05, 0.01), side * 0.46, 0.17, 0.275));
  bench.add("paint", put(board(0.98, 0.035, 0.58, 0.014), 0, 0.56, -0.36, { tilt: -1.25 }), PAINT.yellow, 0.7).add("matt", put(board(0.92, 0.02, 0.52, 0.004), 0, 0.2, 0), "#3c2c20");
  const things: [THREE.BufferGeometry, number, number, number, string][] = [
    [board(0.15, 0.15, 0.15, 0.016), -0.34, 0.31, 0.12, PAINT.red], [board(0.13, 0.13, 0.13, 0.016), -0.12, 0.33, 0.14, PAINT.yellow], [board(0.15, 0.15, 0.15, 0.016), 0.33, 0.3, -0.1, PAINT.blue],
    [board(0.11, 0.24, 0.11, 0.016), -0.3, 0.36, -0.12, PAINT.pink], [board(0.12, 0.12, 0.12, 0.016), 0.1, 0.29, 0.16, PAINT.teal],
  ];
  for (const [i, [geometry, x, y, z, color]] of things.entries()) bench.add("paint", put(geometry, x, y, z, { turn: i * 1.3, lean: Math.sin(i * 4) * 0.35, tilt: Math.cos(i * 3) * 0.3 }), color, 0.6);
  bench.add("knit", put(plain(new THREE.SphereGeometry(0.12, 24, 18), 0.5), 0.05, 0.33, -0.08), PAINT.orange).add("gloss", put(plain(new THREE.SphereGeometry(0.07, 24, 18)), 0.25, 0.32, 0.13), PAINT.teal);
  bench.add("wood", put(turned(0.012, 0.012, 0.62, 12), 0.36, 0.42, 0.08, { lean: -0.5, tilt: 0.3 })).add("felt", put(plain(new THREE.SphereGeometry(0.04, 16, 12)), 0.505, 0.69, 0.165), PAINT.red);
  return bench.glue();
}

/** A clock on a paper plate. Its hands have only ever been drawn for one time. */
export async function plateClock(): Promise<THREE.Group> {
  const bench = new Workbench("clock");
  bench.add("matt", put(turned(0.17, 0.15, 0.022, 44, 0.008), 0, 0, 0.012, { tilt: Math.PI / 2 }), "#fdf8ec").add("matt", put(plain(new THREE.TorusGeometry(0.152, 0.007, 8, 48)), 0, 0, 0.024), PAINT.blue);
  for (const [angle, length, width] of [[Math.PI / 3, 0.1, 0.022], [-Math.PI / 3, 0.075, 0.026]] as const) bench.add("card", put(cutOut(roundedShape(width, length, 0.008), 0.006, 0.001).translate(0, length / 2 - 0.012, 0).rotateZ(-angle), 0, 0, angle > 0 ? 0.032 : 0.027), PAINT.red);
  bench.add("gold", put(turned(0.01, 0.01, 0.012, 14), 0, 0, 0.041, { tilt: Math.PI / 2 }), "#d9b04a");
  const group = await bench.glue();
  const face = new Label([hand("12", 60)], 0.05, 0.04, { background: "#fdf8ec", ink: "#2f4a80" }, 0.08);
  for (const [i, text] of ["12", "3", "6", "9"].entries()) {
    const number = i === 0 ? face : new Label([hand(text, 60)], 0.05, 0.04, { background: "#fdf8ec", ink: "#2f4a80" }, 0.08);
    const angle = (i * Math.PI) / 2;
    number.mesh.position.set(Math.sin(angle) * 0.122, Math.cos(angle) * 0.122, 0.0245);
    group.add(number.mesh);
  }
  return group;
}

/** A biscuit tin with the radio's place on top. */
export async function biscuitTin(): Promise<THREE.Group> {
  const bench = new Workbench("tin");
  bench.add("gloss", put(turned(0.2, 0.2, 0.1, 44, 0.006), 0, 0.05, 0), PAINT.red).add("gloss", put(turned(0.206, 0.206, 0.03, 44, 0.008), 0, 0.107, 0), "#a92c20");
  for (let i = 0; i < 14; i++) bench.add("gloss", put(plain(new THREE.CylinderGeometry(0.012, 0.012, 0.004, 12)), Math.cos((i / 14) * Math.PI * 2) * 0.2, 0.05, Math.sin((i / 14) * Math.PI * 2) * 0.2), PAINT.cream);
  const group = await bench.glue();
  const label = new Label([hand("BISCUITS", 40), hand("keep it safe", 26)], 0.2, 0.075, PAPER);
  label.mesh.position.set(0, 0.05, 0.2025);
  const tag = new Label([hand(ON_THE_TIN, 64)], 0.25, 0.085, { background: "#ffe27a", ink: "#b8331f" }, 0.16);
  tag.mesh.position.set(0.17, 0.03, 0.225);
  tag.mesh.rotation.set(-0.1, 0.12, -0.13);
  group.add(label.mesh, tag.mesh);
  return group;
}

/** The coats of the last lot, on pegs. */
export async function coats(): Promise<THREE.Group> {
  const bench = new Workbench("coats");
  bench.add("paint", put(board(1.02, 0.12, 0.03, 0.012), 0, 0, 0.015), PAINT.cream, 0.6);
  const group = new THREE.Group();
  for (const [i, [name, color, stuff]] of ([["NOT MINE", PAINT.yellow, "matt"], ["NOT MINE", PAINT.teal, "felt"], ["NOT YOURS", PAINT.red, "felt"], ["", "", "felt"]] as const).entries()) {
    const x = -0.37 + i * 0.245;
    bench.add("wood", put(turned(0.013, 0.016, 0.1, 14), x, 0, 0.07, { tilt: Math.PI / 2 - 0.2 }));
    if (!name) continue;
    bench.add(stuff, put(plain(coatShape(i), 0.4), x, -0.02, 0.085), color);
    const label = new Label([hand(name, 30)], 0.15, 0.04, PAPER);
    label.mesh.position.set(x, 0.09, 0.034);
    label.mesh.rotation.z = Math.sin(i * 5) * 0.05;
    group.add(label.mesh);
  }
  // A hard hat is half a tennis ball.
  bench.add("felt", put(plain(new THREE.SphereGeometry(0.1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.8, 1.15), 0.3), -0.37, 0.005, 0.1), "#cfe04a").add("matt", put(turned(0.118, 0.122, 0.008, 28, 0.002), -0.37, 0.005, 0.105), "#cfe04a");
  group.add(await bench.glue());
  return group;
}
/** Something with a hood, hanging from one point. */
function coatShape(seed: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(1, 1, 40, 22);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const angle = (position.getX(i) + 0.5) * Math.PI * 2;
    const t = 0.5 - position.getY(i);
    const shoulders = Math.min(1, t * 6) ** 0.55;
    const width = 0.02 + shoulders * (0.095 + t * 0.045);
    const fold = 1 + 0.13 * Math.sin(angle * 7 + seed * 2) * t + 0.08 * Math.sin(angle * 3 + seed + t * 5) * t;
    position.setXYZ(i, Math.cos(angle) * width * fold + Math.sin(t * 7 + seed) * 0.006, -t * (0.8 + seed * 0.06), -Math.sin(angle) * width * 0.46 * fold);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** A door that hangs on its left edge, a metre wide. */
/** What the door says: the first line as large as it goes. */
export type DoorWords = readonly [large: string, small: string];
const onTheDoor = ([large, small]: DoorWords) => [hand(large, Math.min(230, 900 / large.length)), hand(small, 60)];
export async function doorPanel(words: DoorWords): Promise<{ group: THREE.Group; says(words: DoorWords): void }> {
  const bench = new Workbench("door");
  for (let i = 0; i < 5; i++) bench.add("paint", put(board(0.194, 2.06, 0.045, 0.01), 0.1 + i * 0.196, 1.03, 0), i === 3 ? "#6aa86b" : PAINT.green, 0.7);
  for (const y of [0.3, 1.03, 1.8]) bench.add("paint", put(board(0.94, 0.12, 0.03, 0.01), 0.49, y, 0.035), PAINT.cream, 0.7);
  bench.add("paint", put(plain(new THREE.SphereGeometry(0.042, 24, 18)), 0.88, 1.03, 0.115), PAINT.red).add("wood", put(turned(0.018, 0.018, 0.06, 14), 0.88, 1.03, 0.075, { tilt: Math.PI / 2 }));
  const group = await bench.glue();
  const sign = new Label(onTheDoor(words), 0.62, 0.36, PAPER);
  sign.mesh.position.set(0.47, 1.42, 0.054);
  sign.mesh.rotation.z = -0.03;
  group.add(sign.mesh);
  return { group, says: (next) => sign.write(onTheDoor(next)) };
}
/** Slides along x into the frame. Its handle is on the room's side. */
export async function doorBolt(): Promise<THREE.Group> {
  return new Workbench("bolt").add("gold", put(turned(0.018, 0.018, 0.3, 18, 0.004), 0, 0, 0, { lean: Math.PI / 2 }), "#c9b27a").add("paint", put(plain(new THREE.SphereGeometry(0.03, 20, 14)), -0.06, 0, 0.035), PAINT.cream).glue();
}
export async function doorFrame(): Promise<THREE.Group> {
  const bench = new Workbench("door-frame");
  for (const side of [-1, 1]) bench.add("paint", put(board(0.12, 2.18, 0.12, 0.02), side * 0.56, 1.09, 0.03), PAINT.yellow, 0.7);
  bench.add("paint", put(board(1.32, 0.14, 0.14, 0.02), 0, 2.17, 0.03), PAINT.red, 0.7);
  return bench.glue();
}

/** Two sockets on one board: the tape recorder's, and today's. The plug goes in one of them. */
export async function socketBoard(): Promise<{ group: THREE.Group; plug: THREE.Group; bulb: THREE.MeshBasicMaterial; jar: THREE.Group; marbles: THREE.Mesh[]; says: Label }> {
  const bench = new Workbench("sockets");
  bench.add("paint", put(board(0.34, 0.3, 0.03, 0.014), 0, 0, 0), PAINT.teal, 0.6);
  for (const x of [-0.08, 0.08]) bench.add("paint", put(turned(0.056, 0.056, 0.02, 28, 0.005), x, 0.035, 0.018, { tilt: Math.PI / 2 }), PAINT.cream, 0.4).add("matt", put(turned(0.03, 0.03, 0.006, 20, 0.001), x, 0.035, 0.027, { tilt: Math.PI / 2 }), "#2a1f1a");
  const group = await bench.glue();
  for (const [x, text] of [[-0.08, "TAPE"], [0.08, "TODAY"]] as const) {
    const label = new Label([hand(text, 34)], 0.11, 0.038, PAPER);
    label.mesh.position.set(x, 0.118, 0.0165);
    group.add(label.mesh);
  }
  const says = new Label([hand("a recording", 27)], 0.3, 0.045, PAPER);
  says.mesh.position.set(0, -0.1, 0.0165);
  group.add(says.mesh);
  const bulb = new THREE.MeshBasicMaterial({ color: "#221" });
  const light = new THREE.Mesh(new THREE.SphereGeometry(0.014, 16, 12), bulb);
  light.position.set(0.08, -0.045, 0.022);
  group.add(light);
  const plug = await new Workbench("plug").add("paint", put(turned(0.036, 0.042, 0.055, 24, 0.008), 0, 0, 0.04, { tilt: Math.PI / 2 }), PAINT.red, 0.5).add("gloss", cord([[0, 0, 0.06], [0, -0.02, 0.1], [-0.01, -0.12, 0.09], [-0.02, -0.3, 0.05], [-0.02, -0.42, 0.02]], 0.007), PAINT.navy).glue();
  group.add(plug);

  const jar = new THREE.Group();
  const glass = new THREE.Mesh(new THREE.LatheGeometry([[0, 0], [0.06, 0], [0.066, 0.012], [0.066, 0.14], [0.05, 0.165], [0.054, 0.18]].map(([x, y]) => new THREE.Vector2(x, y)), 32), glassMaterial());
  jar.add(glass);
  const colors = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.blue, PAINT.green, PAINT.orange];
  const marbles = Array.from({ length: 30 }, (_, i) => {
    const layer = Math.floor(i / 7);
    const marble = new THREE.Mesh(new THREE.SphereGeometry(0.0155, 14, 10), new THREE.MeshStandardMaterial({ color: colors[i % 6]!, roughness: 0.2 }));
    const angle = (i % 7) * 0.95 + layer * 0.5;
    const radius = i % 7 === 6 ? 0 : 0.042;
    marble.position.set(Math.cos(angle) * radius, 0.018 + layer * 0.027, Math.sin(angle) * radius);
    jar.add(marble);
    return marble;
  });
  return { group, plug, bulb, jar, marbles, says };
}

/** The block a right answer earns. It clicks into the top of the television. */
export async function pieceBlock(name: string): Promise<THREE.Group> {
  const group = await new Workbench(name).add("paint", put(board(0.2, 0.1, 0.12, 0.014), 0, 0.05, 0), PAINT.teal, 0.6).add("paint", put(turned(0.022, 0.022, 0.02, 20, 0.004), -0.05, 0.108, 0), PAINT.yellow, 0.3).add("paint", put(turned(0.022, 0.022, 0.02, 20, 0.004), 0.05, 0.108, 0), PAINT.yellow, 0.3).glue();
  const label = new Label([hand(name, Math.min(34, 330 / name.length))], 0.17, 0.06, PAPER, 0.2);
  label.mesh.position.set(0, 0.05, 0.0605);
  return group.add(label.mesh);
}

// ---- Proof of work ----

const plate = (color: string) => new Workbench("keepsake").add("paint", board(0.11, 0.11, 0.11, 0.012), color, 0.6);
/** What rides home from each chapter, if its job was done by hand. About as big as a fist, standing on y = 0. */
export const KEEPSAKES: Partial<Record<ChapterId, { make(): Promise<THREE.Object3D> }>> = {
  genesis: { make: async () => raise(await plate(PAINT.red).glue(), 0.055) },
  dao: { make: () => new Workbench("marble").add("gloss", put(plain(new THREE.SphereGeometry(0.05, 28, 20)), 0, 0.05, 0), PAINT.teal).add("gloss", put(plain(new THREE.TorusGeometry(0.0485, 0.004, 8, 36)), 0, 0.05, 0, { tilt: 0.6, lean: 0.3 }), PAINT.cream).glue() },
  kitties: { make: () => new Workbench("button").add("gloss", put(buttonShape().scale(0.12, 0.16, 0.12), 0, 0.06, 0, { tilt: Math.PI / 2 - 0.25 }), PAINT.pink).glue() },
  defi: { make: () => place("lemon", { height: 0.09 }) },
  jpegs: { make: () => new Workbench("carpet").add("knit", put(board(0.14, 0.018, 0.14, 0.005, 0.3), 0, 0.009, 0, { turn: 0.3 }), PAINT.navy).add("knit", put(board(0.07, 0.02, 0.07, 0.005, 0.3), 0, 0.011, 0, { turn: 0.3 }), PAINT.yellow).glue() },
  merge: { make: () => new Workbench("hamster").add("felt", put(plain(new THREE.SphereGeometry(0.05, 24, 18).scale(1.15, 0.95, 1), 0.2), 0, 0.046, 0), "#d79a55").add("felt", put(plain(new THREE.SphereGeometry(0.03, 18, 14), 0.2), 0, 0.04, 0.03), "#fbf0d4").add("felt", put(plain(new THREE.SphereGeometry(0.014, 14, 10)), -0.03, 0.09, 0.005), "#c27f3f").add("felt", put(plain(new THREE.SphereGeometry(0.014, 14, 10)), 0.03, 0.09, 0.005), "#c27f3f").add("gloss", put(plain(new THREE.SphereGeometry(0.006, 12, 8)), -0.017, 0.062, 0.043), "#17120f").add("gloss", put(plain(new THREE.SphereGeometry(0.006, 12, 8)), 0.017, 0.062, 0.043), "#17120f").glue() },
  peg: { make: async () => raise(await new Workbench("coin").add("gloss", put(turned(0.055, 0.055, 0.014, 32, 0.003), 0, 0, 0, { tilt: 0.9, lean: 0.5 }), "#8fb6c9").glue(), 0.05) },
  halt: { make: async () => lettered("NEXT PLEASE", "8,888", PAINT.pink) },
  weekend: { make: () => new Workbench("lunch").add("gloss", put(board(0.14, 0.09, 0.06, 0.02), 0, 0.045, 0), PAINT.blue).add("gold", put(cord([[-0.035, 0.09, 0], [-0.03, 0.12, 0], [0.03, 0.12, 0], [0.035, 0.09, 0]], 0.004), 0, 0, 0), "#d9b04a").glue() },
  letters: { make: async () => lettered("POST", "1 gwei", PAINT.yellow) },
  head: { make: async () => lettered("NEXT BLOCK", "12 seconds", PAINT.cream) },
  locks: { make: () => new Workbench("key").add("gold", put(plain(new THREE.TorusGeometry(0.03, 0.008, 10, 24)), 0, 0.115, 0), "#d9b04a").add("gold", put(board(0.014, 0.09, 0.01, 0.003), 0, 0.045, 0), "#d9b04a").add("gold", put(board(0.03, 0.012, 0.01, 0.003), 0.018, 0.008, 0), "#d9b04a").add("gold", put(board(0.022, 0.012, 0.01, 0.003), 0.014, 0.028, 0), "#d9b04a").glue() },
};
function raise(object: THREE.Object3D, height: number): THREE.Group {
  object.position.y = height;
  return new THREE.Group().add(object);
}
function lettered(title: string, text: string, background: string): THREE.Group {
  const card = new Label([hand(title, 22), hand(text, 34)], 0.13, 0.09, { background, ink: "#33271d" });
  card.mesh.position.y = 0.045;
  card.mesh.rotation.x = -0.18;
  card.mesh.castShadow = true;
  card.mesh.material.side = THREE.DoubleSide;
  return new THREE.Group().add(card.mesh);
}

/** The year on the card of a ride. The newest one is this year. */
const yearOf = (id: ChapterId): string => CHAPTERS.find((chapter) => chapter.id === id)!.era.match(/\d{4}/)?.[0] ?? "2026";

/** Metres from one place on the shelf to the next. */
export const EVIDENCE_PLACE = 0.24;
/** One place among the evidence. `keep` writes under it what it shows; until then there is only its year. */
interface EvidencePlace {
  spot: THREE.Object3D;
  keep(): void;
}
/** The evidence, one place for each year, along the line. It hangs on a wall behind it, facing +z. */
export async function keepsakeShelf(earned: ReadonlySet<ChapterId>): Promise<{ group: THREE.Group; places: Map<ChapterId, EvidencePlace> }> {
  const ids = Object.keys(KEEPSAKES) as ChapterId[];
  const [columns, cell] = [4, EVIDENCE_PLACE];
  const rows = Math.ceil(ids.length / columns);
  const bench = new Workbench("shelf");
  const [width, height] = [columns * cell + 0.03, rows * cell + 0.03];
  bench.add("paint", put(board(width, height, 0.02, 0.006), 0, height / 2, 0.01), PAINT.cream, 0.4);
  for (let row = 0; row <= rows; row++) bench.add("paint", put(board(width + 0.03, 0.025, 0.17, 0.008), 0, row * cell + 0.0125, 0.09), PAINT.red, 0.7);
  for (let column = 0; column <= columns; column++) bench.add("paint", put(board(0.025, height, 0.16, 0.008), (column - columns / 2) * cell, height / 2, 0.09), PAINT.red, 0.7);
  const group = await bench.glue();
  const title = new Label([hand("WAS IT NOTHING?", 64)], 0.62, 0.095, PAPER);
  title.mesh.position.set(0, height + 0.07, 0.02);
  title.mesh.rotation.z = 0.015;
  group.add(title.mesh);
  const places = new Map<ChapterId, EvidencePlace>();
  await Promise.all(ids.map(async (id, i) => {
    const spot = new THREE.Object3D();
    spot.position.set((i % columns - (columns - 1) / 2) * cell, (rows - 1 - Math.floor(i / columns)) * cell + 0.026, 0.09);
    group.add(spot);
    const year = hand(yearOf(id), 30);
    const label = new Label([year, hand("?", 34)], cell - 0.02, 0.075, PAPER, 0.1);
    label.mesh.position.set(0, -0.0125, 0.088);
    spot.add(label.mesh);
    const place: EvidencePlace = { spot, keep: () => label.write([year, hand(PAGES[id]!.found!, 26)]) };
    places.set(id, place);
    if (!earned.has(id)) return;
    place.keep();
    spot.add(await KEEPSAKES[id]!.make());
  }));
  return { group, places };
}

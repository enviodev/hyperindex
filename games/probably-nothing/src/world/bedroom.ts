import * as THREE from "three";
import { biscuitTin, rug, toyChest, windowFrame } from "../cabin/furniture.ts";
import { Random, smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { place } from "./assets.ts";
import { toyMaterial } from "./toys.ts";
import { board, cord, cutOut, Label, PAINT, plain, put, roundedShape, turned, Workbench } from "./workshop.ts";

/** Metres of railway to a metre of bedroom. The toys are toy sized, and so is whoever rides on them. */
export const BEDROOM_SCALE = 20;
/** How far under the bed the last of the tunnel is, in metres of bedroom. */
const UNDER = 0.4;
export const UNDER_THE_BED = UNDER * BEDROOM_SCALE;
/** In metres of bedroom. The railway comes out from under the long side of the bed, at the origin, and heads for -z. */
const ROOM = { left: -2.3, right: 2.1, back: 0.98, front: -3.5, height: 2.45 } as const;
const BED = { left: -1.12, right: 1.0, front: 0.12, back: 0.95, under: 0.52, top: 0.78 } as const;
const WINDOW = { x: 0.35, y: 1.38, width: 1.45, height: 1.2 } as const;

/** Clouds on blue, drawn by somebody who had painted a lot of walls that day. */
function wallpaper(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [1024, 1024];
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#a9cfe4";
  context.fillRect(0, 0, 1024, 1024);
  const random = new Random("wallpaper");
  for (let i = 0; i < 5200; i++) {
    context.fillStyle = `rgba(${random.next() < 0.5 ? "255,255,255" : "70,110,150"},0.045)`;
    context.fillRect(random.next() * 1024, random.next() * 1024, 2, 18 + random.next() * 50);
  }
  const cloud = (x: number, y: number, size: number) => {
    context.fillStyle = "rgba(253,249,238,0.95)";
    for (const [dx, dy, radius] of [[-0.9, 0.1, 0.5], [-0.25, -0.25, 0.72], [0.5, -0.05, 0.6], [1.05, 0.18, 0.4]] as const) {
      for (const [wx, wy] of [[0, 0], [1024, 0], [-1024, 0], [0, 1024], [0, -1024]] as const) {
        context.beginPath();
        context.arc(x + dx * size + wx, y + dy * size + wy, radius * size, 0, 7);
        context.fill();
      }
    }
    context.fillRect(x - size * 1.2, y + size * 0.12, size * 2.5, size * 0.42);
  };
  for (const [x, y, size] of [[210, 190, 74], [730, 330, 92], [330, 640, 86], [860, 820, 70], [110, 930, 56]] as const) cloud(x, y, size);
  const map = canvasTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  return map;
}

/** What is left of a night's sleep: a quilt pulled half off the bed, hanging down on the side of the railway. */
function bedspread(): THREE.BufferGeometry {
  const [across, down] = [150, 90];
  const [width, length] = [BED.right - BED.left + 0.16, 1.32];
  const geometry = new THREE.PlaneGeometry(width, length, across, down);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const along = position.getY(i) / length + 0.5;
    uv.setXY(i, x / 1.5, (along * length) / 1.5);
    // From the wall over the top, round the edge, and down. It hangs lower at one end.
    const hang = 0.24 + 0.1 * Math.sin(x * 2.1 + 0.6) + 0.05 * Math.sin(x * 5.2);
    const top = BED.back - BED.front - 0.05;
    const walked = along * (top + hang);
    const fold = Math.sin(x * 21 + Math.sin(x * 4) * 1.6);
    const over = walked - top;
    const [lift, out] = [Math.sin(x * 6 + walked * 7) * 0.014 + Math.sin(x * 13 - walked * 4) * 0.007, smoothstep(0, 0.2, over)];
    position.setXYZ(i, (BED.left + BED.right) / 2 + x, over < 0 ? BED.top + 0.035 + lift - 0.05 * smoothstep(-0.12, 0, over) ** 2 : BED.top - 0.015 - over, over < 0 ? BED.front - 0.02 - over : BED.front - 0.035 - out * (0.02 + 0.03 * fold));
  }
  geometry.computeVertexNormals();
  return geometry;
}

export interface Bedroom {
  readonly group: THREE.Group;
  /** The wall behind the bed and the floor in front of it. The railway goes right through them, so show them once it has. */
  readonly behind: THREE.Object3D;
  /** The machine of three chapters ago, which is a lampshade. Hang it here. */
  readonly lampstand: THREE.Object3D;
  readonly feet: readonly THREE.Object3D[];
  readonly mobile: THREE.Object3D;
  /** Where the sun comes from, in metres of bedroom. */
  readonly window: THREE.Vector3;
}

export async function bedroom(): Promise<Bedroom> {
  const { left, right, back, front, height } = ROOM;
  const bench = new Workbench("bedroom");
  const width = right - left;
  const middle = (left + right) / 2;
  const depth = back - front;
  // The railway comes through this part, and is still inside until it is past it.
  const farSide = new Workbench("far-side");
  for (let i = 0; i < 26; i++) {
    for (const [stuff, from, to] of [[bench, front, UNDER], [farSide, UNDER, back]] as const) stuff.add("oak", put(board(width / 26 - 0.0015, 0.02, to - from, 0.002, 0.62), left + ((i + 0.5) * width) / 26, -0.01 + Math.sin(i * 7) * 0.0004, (from + to) / 2));
  }
  for (const [x, z, long, turn, stuff] of [[middle, front + 0.012, width, 0, bench], [middle, back - 0.012, width, 0, farSide], [left + 0.012, (front + back) / 2, depth, Math.PI / 2, bench], [right - 0.012, (front + back) / 2, depth, Math.PI / 2, bench]] as const) {
    stuff.add("paint", put(board(long, 0.13, 0.022, 0.008), x, 0.065, z, { turn }), PAINT.cream, 0.1);
    stuff.add("paint", put(board(long, 0.05, 0.03, 0.01), x, height - 0.03, z, { turn }), PAINT.cream, 0.1);
  }
  // The bed.
  const [bedMiddle, bedWidth, bedDepth] = [(BED.left + BED.right) / 2, BED.right - BED.left, BED.back - BED.front];
  for (const x of [BED.left + 0.04, BED.right - 0.04]) {
    for (const z of [BED.front + 0.045, BED.back - 0.045]) {
      const tall = x < 0 ? 1.18 : 0.94;
      bench.add("paint", put(turned(0.03, 0.036, tall, 28, 0.006), x, tall / 2, z), PAINT.red, 0.8).add("paint", put(plain(new THREE.SphereGeometry(0.05, 26, 18)), x, tall + 0.03, z), PAINT.yellow, 0.5);
      for (const y of [0.09, 0.4]) bench.add("paint", put(turned(0.044, 0.044, 0.03, 28, 0.01), x, y, z), PAINT.cream, 0.6);
    }
    for (let i = 0; i < 6; i++) bench.add("paint", put(turned(0.012, 0.012, x < 0 ? 0.42 : 0.2, 14, 0.002), x, (x < 0 ? 0.97 : 0.8), BED.front + 0.13 + (i * (bedDepth - 0.26)) / 5), PAINT.cream, 0.6);
    bench.add("paint", put(board(0.045, 0.07, bedDepth - 0.06, 0.012), x, x < 0 ? 1.17 : 0.9, (BED.front + BED.back) / 2), PAINT.red, 0.8);
  }
  for (const z of [BED.front + 0.02, BED.back - 0.02]) bench.add("paint", put(board(bedWidth, 0.13, 0.03, 0.01), bedMiddle, BED.under + 0.045, z), PAINT.red, 0.8);
  for (let i = 0; i < 13; i++) bench.add("wood", put(board(0.09, 0.018, bedDepth - 0.04, 0.004, 0.6), BED.left + 0.1 + (i * (bedWidth - 0.2)) / 12, BED.under + 0.02, (BED.front + BED.back) / 2));
  bench.add("gingham", put(plain(new THREE.CapsuleGeometry(0.105, bedWidth - 0.32, 10, 24).rotateZ(Math.PI / 2).scale(1, 1, bedDepth / 0.23), 0.3), bedMiddle, BED.under + 0.14, (BED.front + BED.back) / 2));
  bench.add("cloth", put(plain(new THREE.SphereGeometry(0.2, 40, 26).scale(0.85, 0.36, 1.45), 0.3), BED.left + 0.27, BED.top + 0.085, 0.55, { lean: -0.28 }), "#fdf3e2");

  // Shelves on the left wall, and what has room on them.
  for (const y of [1.15, 1.58]) bench.add("paint", put(board(0.2, 0.025, 1.3, 0.006), left + 0.12, y, -1.75), PAINT.cream, 0.4);
  const spines = [PAINT.red, PAINT.navy, PAINT.yellow, PAINT.teal, PAINT.orange, PAINT.green, PAINT.cream, PAINT.blue, PAINT.pink];
  for (let i = 0; i < 15; i++) bench.add("cloth", put(board(0.14, 0.2 + ((i * 7) % 5) * 0.013, 0.027 + ((i * 3) % 4) * 0.005, 0.003), left + 0.12, 1.265 + ((i * 7) % 5) * 0.0065, -1.24 - i * 0.0385, { tilt: i === 14 ? -0.22 : 0 }), spines[i % spines.length]);
  // Blocks, on the floor where they were last built with.
  const blocks: [number, number, number, number, number][] = [[-0.98, 0, -1.2, 0.13, 0.4], [-0.86, 0, -1.36, 0.13, -0.2], [-0.92, 0.13, -1.28, 0.13, 0.1], [-1.16, 0, -1.32, 0.11, 0.9], [0.94, 0, -0.72, 0.1, 0.3], [1.04, 0, -0.86, 0.12, 0.8], [-1.38, 0, -0.75, 0.12, 0.2], [0.42, 0, -2.62, 0.13, 0.5], [0.6, 0, -2.68, 0.13, 0.1], [0.51, 0.13, -2.65, 0.12, 0.35], [-0.3, 0, -2.75, 0.12, 0.7]];
  for (const [i, [x, y, z, size, turn]] of blocks.entries()) bench.add("paint", put(board(size, size, size, 0.008, 0.5), x, y + size / 2, z, { turn }), spines[(i * 4) % spines.length]!, 0.9);
  for (const [i, [x, z, turn]] of ([[-0.42, -0.62, 0.7], [-0.52, -0.83, 2.2], [0.78, -1.35, 1.1], [-0.72, -1.78, 0.2], [0.35, -0.42, 2.6]] as const).entries()) {
    const color = spines[(i * 2 + 1) % spines.length]!;
    bench.add("matt", put(turned(0.0075, 0.0075, 0.085, 14, 0.001), x, 0.0075, z, { lean: Math.PI / 2, turn }), color).add("matt", put(new THREE.ConeGeometry(0.0062, 0.018, 14), x + Math.cos(turn) * 0.0515, 0.0075, z - Math.sin(turn) * 0.0515, { lean: -Math.PI / 2, turn }), color);
  }
  // Slippers, one of them looking the other way.
  for (const [x, z, turn] of [[1.16, -0.34, 0.5], [1.34, -0.46, -0.7]] as const) {
    bench.add("felt", put(board(0.1, 0.018, 0.23, 0.009, 0.3), x, 0.009, z, { turn }), "#7c4a34");
    bench.add("knit", put(plain(new THREE.SphereGeometry(0.056, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(0.96, 1.05, 1.25), 0.3), x + Math.sin(turn) * 0.045, 0.012, z + Math.cos(turn) * 0.045, { turn }), PAINT.teal);
    bench.add("knit", put(plain(new THREE.SphereGeometry(0.018, 18, 14), 0.2), x + Math.sin(turn) * 0.05, 0.077, z + Math.cos(turn) * 0.05), PAINT.yellow);
  }
  // Breakfast, on a stool.
  bench.add("matt", put(turned(0.115, 0.075, 0.012, 48, 0.004), -1.32, 0.386, -0.2), "#fdf8ec");
  for (const [i, turn] of [0.3, 0.75].entries()) bench.add("card", put(cutOut(roundedShape(0.105, 0.1, 0.022), 0.016, 0.004).rotateX(-Math.PI / 2), -1.32 + i * 0.022, 0.4 + i * 0.016, -0.17 + i * 0.01, { turn }), "#c98a48").add("gloss", put(board(0.032, 0.012, 0.032, 0.004), -1.32 + i * 0.022, 0.413 + i * 0.016, -0.21, { turn }), PAINT.yellow);

  const group = await bench.glue();
  const behind = await farSide.glue();
  group.add(behind);

  const paper = wallpaper();
  const paint = new THREE.MeshStandardMaterial({ map: paper, roughness: 0.94 });
  const wall = (long: number, x: number, z: number, turn: number, hole?: typeof WINDOW, on = group) => {
    const shape = new THREE.Shape([[-long / 2, 0], [long / 2, 0], [long / 2, height], [-long / 2, height]].map(([a, b]) => new THREE.Vector2(a, b)));
    if (hole) shape.holes.push(new THREE.Path([[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([a, b]) => new THREE.Vector2(hole.x - middle + (a! * hole.width) / 2, hole.y + (b! * hole.height) / 2))));
    const geometry = new THREE.ShapeGeometry(shape);
    const uv = geometry.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 1.05, uv.getY(i) / 1.05);
    const mesh = new THREE.Mesh(geometry, paint);
    mesh.position.set(x, 0, z);
    mesh.rotation.y = turn;
    mesh.receiveShadow = mesh.castShadow = true;
    on.add(mesh);
  };
  wall(width, middle, front, 0, WINDOW);
  wall(width, middle, back, Math.PI, undefined, behind);
  wall(depth, left, (front + back) / 2, Math.PI / 2);
  wall(depth, right, (front + back) / 2, -Math.PI / 2);
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(width, depth).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: "#fbf1dc", roughness: 1 }));
  ceiling.position.set(middle, height, (front + back) / 2);
  group.add(ceiling);

  const [frame, mat, chest, tin, quilt, stool, nightstand, tea, duck, elephant, ukulele, clock, ball, view] = await Promise.all([
    windowFrame(WINDOW.width, WINDOW.height), rug(), toyChest(), biscuitTin(), toyMaterial("quilt"),
    place("painted_wooden_stool", { height: 0.38 }), place("painted_wooden_nightstand", { height: 0.58 }), place("tea_set_01", { height: 0.12 }), place("rubber_duck_toy", { height: 0.1 }),
    place("carved_wooden_elephant", { height: 0.24 }), place("Ukulele_01", { height: 0.6 }), place("alarm_clock_01", { height: 0.13 }), place("baseball_01", { height: 0.07 }),
    new THREE.TextureLoader().loadAsync("./assets/daylight/morning.webp"),
  ]);
  const set = (object: THREE.Object3D, x: number, y: number, z: number, turn = 0, scale = 1) => {
    object.position.set(x, y, z);
    object.rotation.y = turn;
    object.scale.multiplyScalar(scale);
    group.add(object);
    return object;
  };
  set(frame, WINDOW.x, WINDOW.y, front + 0.03);
  // Trodden flat, so that the railway can cross it.
  set(mat, 0.02, 0, -1.55, 0.06, 0.92).scale.y *= 0.24;
  set(chest, 1.35, 0, -2.5, -0.55, 0.95);
  set(stool, -1.32, 0, -0.2, 0.3);
  set(nightstand, 1.42, 0, 0.62, Math.PI);
  set(tea, -1.85, 0, -2.5, 0.8);
  set(tin, -0.62, 0, -2.45, 0.4, 1.3);
  set(elephant, left + 0.13, 1.592, -1.45, 1.3);
  set(duck, left + 0.14, 1.592, -1.95, 1.7);
  set(ukulele, -1.95, 0, -3.25, 0.5).rotation.x = -0.18;
  set(clock, 1.22, 0.58, 0.5, Math.PI + 0.3);
  set(ball, 0.55, 0, -1.9);

  const cover = new THREE.Mesh(bedspread(), quilt);
  cover.castShadow = cover.receiveShadow = true;
  group.add(cover);

  // The country outside, much brighter than anything in here.
  view.colorSpace = THREE.SRGBColorSpace;
  view.repeat.set(0.5, 0.92);
  view.offset.set(0.06, 0.02);
  const country = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 2.9), new THREE.MeshBasicMaterial({ map: view, color: new THREE.Color(2.3, 2.15, 1.9), fog: false }));
  country.position.set(WINDOW.x - 0.1, WINDOW.y + 0.12, front - 0.9);
  group.add(country);

  // Drawings by the same hand as the signs down there.
  for (const [i, [text, color, x, y, turn]] of ([["MY TRAIN", "#fbf0d4", right - 0.006, 1.42, 0.03], ["GO AWAY PLEASE COME IN", "#ffd9cf", right - 0.006, 1.68, -0.04]] as const).entries()) {
    const drawing = new Label([{ text, size: 52, font: `"Patrick Hand", cursive`, weight: 400 }], 0.42, 0.24, { background: color, ink: PAINT.navy }, 0.05);
    drawing.mesh.rotation.set(0, -Math.PI / 2, 0);
    drawing.mesh.rotateZ(turn);
    set(drawing.mesh, x, y, -0.6 - i * 0.42, -Math.PI / 2);
  }

  // Paper stars, on thread.
  const mobile = new THREE.Group();
  const stars = new Workbench("mobile");
  stars.add("wood", put(turned(0.007, 0.007, 0.62, 12, 0.001), 0, 0, 0, { lean: Math.PI / 2 })).add("wood", put(turned(0.007, 0.007, 0.62, 12, 0.001), 0, 0.012, 0, { tilt: Math.PI / 2 }));
  for (const [i, [x, z]] of ([[-0.3, 0], [0.3, 0], [0, -0.3], [0, 0.3], [0, 0]] as const).entries()) {
    const long = 0.2 + ((i * 3) % 4) * 0.07;
    const star = new THREE.Shape(Array.from({ length: 10 }, (_, k) => new THREE.Vector2(Math.sin((k * Math.PI) / 5), Math.cos((k * Math.PI) / 5)).multiplyScalar(k % 2 ? 0.028 : 0.064)));
    stars.add("matt", put(cutOut(star, 0.008, 0.002), x, -long - 0.05, z, { turn: i }), [PAINT.yellow, PAINT.pink, PAINT.cream, PAINT.orange, PAINT.yellow][i]).add("matt", put(cord([[0, 0, 0], [0, -long, 0]], 0.0015, 4), x, 0, z), "#f6ead0");
  }
  stars.add("matt", put(cord([[0, 0.34, 0], [0, 0, 0]], 0.002, 4), 0, 0, 0), "#f6ead0");
  mobile.add(await stars.glue());
  mobile.position.set(-0.75, height - 0.35, -1.4);
  group.add(mobile);

  // The feet of whoever built all this.
  const feet = await Promise.all([0, 1].map(async (side) => {
    const leg = new Workbench(`leg-${side}`);
    leg.add("gingham", put(plain(new THREE.CylinderGeometry(0.052, 0.062, 0.2, 28, 6), 0.22), 0, -0.1, 0));
    for (let i = 0; i < 6; i++) leg.add("knit", put(plain(new THREE.CylinderGeometry(0.036 + i * 0.0006, 0.036, 0.021, 26), 0.2), 0, -0.205 - i * 0.0205, 0), i % 2 ? PAINT.cream : PAINT.red);
    leg.add("knit", put(plain(new THREE.SphereGeometry(0.041, 26, 18), 0.2), 0, -0.335, 0.002), PAINT.red);
    leg.add("knit", put(plain(new THREE.CapsuleGeometry(0.036, 0.075, 8, 22).rotateX(Math.PI / 2), 0.2), 0, -0.345, -0.045), PAINT.cream).add("knit", put(plain(new THREE.SphereGeometry(0.0375, 24, 16), 0.2), 0, -0.345, -0.083), PAINT.red);
    const foot = await leg.glue();
    foot.position.set(0.5 + side * 0.15, BED.top + 0.03, BED.front - 0.09);
    group.add(foot);
    return foot;
  }));

  const lampstand = new THREE.Object3D();
  lampstand.position.set(1.52, 0.58, 0.66);
  const stand = await new Workbench("lampstand").add("paint", put(turned(0.075, 0.085, 0.03, 32, 0.008), 0, 0.015, 0), PAINT.teal, 0.6).add("paint", put(turned(0.02, 0.03, 0.2, 24, 0.004), 0, 0.12, 0), PAINT.cream, 0.6).add("gold", put(turned(0.009, 0.009, 0.36, 14, 0.001), 0, 0.36, 0), "#d9b04a").glue();
  lampstand.add(stand);
  group.add(lampstand);
  group.scale.setScalar(BEDROOM_SCALE);
  return { group, behind, lampstand, feet, mobile, window: new THREE.Vector3(WINDOW.x, WINDOW.y, front) };
}

import * as THREE from "three";
import { Random } from "../../engine/math.ts";
import { canvasTexture } from "../../engine/text.ts";
import { litByHalls } from "../../world/hall-light.ts";
import { cord, PAINT, plain, put, Workbench } from "../../world/workshop.ts";
import { duck } from "../drawn-things.ts";
import { Sheet } from "../wax.ts";
import { type Bend, hinged, PosedModel } from "./giant.ts";
import type { Poses } from "./smashes.ts";

// All that is left once everything has been rubbed out. It turns out to have a back, with the sun behind it.

/** As large as whatever anybody can see of it. Its origin is the middle of the hole. */
const SHEET = { wide: 26, high: 18 };
const HOLE = { radius: 0.56, corners: 40, petals: 9 };
/** Where paper has been rubbed twice, it is thin, and the sun comes through. */
const COLORS = { paper: "#f4ead0", thin: "#ffd873", torn: "#fff6e0", sun: "#ffc84f", finger: "#f0a04e" };
/** What the room was drawn as, round the hole: how far it goes in metres, and how many units of the drawing are one of them. */
const DRAWING = { wide: 4.6, high: 2.9, unit: 160 };
/** What has hardly any size. A size of 0 has no normals. */
const GONE = 0.001;

/** It shines a little by itself, or it would be grey against the light. Shadows are still seen on it. */
function paperColored(color: string): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, roughness: 1, envMapIntensity: 0.3, side: THREE.DoubleSide });
  litByHalls(material);
  return material;
}
const sheet = (geometry: THREE.BufferGeometry, color: string): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> => {
  const mesh = new THREE.Mesh(geometry, paperColored(color));
  mesh.receiveShadow = true;
  return mesh;
};
function drawnOn(paper: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, drawing: THREE.Texture): THREE.Mesh {
  paper.material.map = paper.material.emissiveMap = drawing;
  return paper;
}
/** Everything but the duck has been rubbed out, and can still be seen a little. Nobody rubs out the duck. */
function rubbedDrawing(): THREE.CanvasTexture {
  const { wide, high, unit } = DRAWING;
  const sheet = new Sheet({ width: wide * unit, height: high * unit, seed: "the room", paper: COLORS.paper });
  sheet.within((wide / 2) * unit, (high / 2) * unit, 1, () => {
    const thin = { width: 5, press: 0.7 };
    sheet.box(-315, -60, 110, 130, "sky", thin).line([[-260, -60], [-260, 70]], "yellow", 6).line([[-315, 5], [-205, 5]], "yellow", 6).shape([[-322, -68], [-290, -68], [-300, 0], [-325, 60]], "red", thin).shape([[-198, -68], [-230, -68], [-218, 0], [-195, 60]], "red", thin);
    sheet.line([[-340, 178], [340, 172]], "brown", 9).line([[-300, 180], [-304, 232]], "brown", 8).line([[310, 176], [312, 232]], "brown", 8);
    sheet.box(-185, 120, 62, 52, "orange", thin).ball(-170, 104, 13, 14, "white", thin).ball(-140, 104, 13, 14, "white", thin).dot(-168, 105, 7).dot(-142, 105, 7).line([[-154, 90], [-150, 66]], "red", 5);
    sheet.box(-100, 96, 120, 76, "teal", thin).box(-88, 106, 76, 54, "navy", thin).dot(8, 118, 14, "yellow").dot(8, 146, 14, "red");
    sheet.box(190, 120, 76, 50, "red", thin).line([[180, 112], [228, 98], [276, 112]], "red", 14).ball(228, 145, 15, 15, "cream", thin);
    sheet.box(190, -70, 90, 74, "cream", thin).write("2140", 235, -22, 32, "red", { align: "center" });
    for (const [left, top, right, bottom] of [[-335, -80, -185, 80], [-330, 62, -110, 186], [-116, 80, 34, 186], [170, 86, 300, 186], [176, -84, 296, 16], [-345, 165, 345, 186]] as const) sheet.rub([[left, top], [right, top], [right, bottom], [left, bottom]], { hard: 0.72 });
    duck(sheet, 92, 146, 36);
  });
  const texture = canvasTexture(sheet.canvas());
  // The paper is larger than the drawing.
  texture.repeat.set(1 / wide, 1 / high);
  texture.offset.set(0.5, 0.5);
  return texture;
}
/** The flat side of something that was cut from top to bottom. It looks to +x. */
const cut = (radius: number, from: number, to: number, y: number): THREE.BufferGeometry => {
  const edge = Array.from({ length: 13 }, (_, i) => from + ((to - from) * i) / 12).map((angle) => new THREE.Vector2(Math.sin(angle) * radius, Math.cos(angle) * radius + y));
  return plain(new THREE.ShapeGeometry(new THREE.Shape(edge)).rotateY(Math.PI / 2));
};
/** Half a lamp: the rubber had got that far. It hangs from its cord, and its cut side is to the right. */
async function halfLamp(): Promise<THREE.Group> {
  const bench = new Workbench("half a lamp");
  const [shade, open, bulb] = [0.42, Math.PI * 0.48, { radius: 0.2, y: -0.6 }];
  const half = [16, 8, -Math.PI / 2, Math.PI] as const;
  bench.add("paint", plain(new THREE.SphereGeometry(shade, ...half, 0, open).translate(0, -0.52, 0)), PAINT.red, 0);
  bench.add("paint", cut(shade, -open, open, -0.52), "#ffc2b0", 0);
  bench.add("paint", plain(new THREE.CylinderGeometry(shade + 0.02, shade + 0.05, 0.08, 16, 1, false, Math.PI, Math.PI).translate(0, -0.51, 0)), PAINT.cream, 0);
  bench.add("gloss", plain(new THREE.SphereGeometry(bulb.radius, ...half).translate(0, bulb.y, 0)), "#ffc93c").add("gloss", cut(bulb.radius, -Math.PI, Math.PI, bulb.y), "#ffedb0");
  bench.add("paint", put(plain(new THREE.CylinderGeometry(0.06, 0.085, 0.14, 10)), 0, -0.07, 0), PAINT.teal, 0);
  bench.add("matt", cord([[0, 0, 0], [0.01, 0.5, 0], [0, 1, 0]], 0.022, 6), PAINT.teal);
  // Its other half is these.
  for (const [i, y] of [-0.2, -0.34, -0.5, -0.66].entries()) bench.add("felt", put(plain(new THREE.CapsuleGeometry(0.03, 0.07, 3, 7)), 0.07 + (i % 2) * 0.05, y, 0.06, { lean: 0.8 + i }), PAINT.pink);
  // Turned to whoever is looking.
  return new THREE.Group().add((await bench.glue()).rotateY(0.3));
}
/** What comes off a rubber: soft pink rolls. */
function crumbs(): Promise<THREE.Group> {
  const [bench, random] = [new Workbench("crumbs of a rubber"), new Random("rolls")];
  for (let i = 0; i < 14; i++) bench.add("felt", put(plain(new THREE.CapsuleGeometry(random.range(0.025, 0.045), random.range(0.05, 0.13), 3, 7)), random.range(-0.55, 0.55), random.range(-0.3, 0.3), random.range(0.05, 0.2), { lean: random.range(0, 3), turn: random.range(-0.6, 0.6) }), PAINT.pink);
  return bench.glue();
}

export async function paper(): Promise<PosedModel<Poses["paper"]>> {
  const random = new Random("worn through");
  const rim = Array.from({ length: HOLE.corners }, (_, i) => {
    const angle = (i / HOLE.corners) * Math.PI * 2;
    const radius = HOLE.radius * (1 + 0.09 * Math.sin(angle * 3 + 1) + random.range(-0.05, 0.05));
    return new THREE.Vector2(Math.cos(angle) * radius, Math.sin(angle) * radius);
  });
  const whole = new THREE.Shape([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => new THREE.Vector2((x! * SHEET.wide) / 2, (y! * SHEET.high) / 2)));
  whole.holes.push(new THREE.Path(rim.toReversed()));
  const object = new THREE.Group().add(drawnOn(sheet(new THREE.ShapeGeometry(whole), "#ffffff"), rubbedDrawing()));
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(9, 9).translate(0, 0, -1.6), new THREE.MeshBasicMaterial({ color: new THREE.Color(COLORS.sun).multiplyScalar(0.95), fog: false }));
  object.add(sun);

  const joints: Record<string, THREE.Object3D> = {};
  type Held = Readonly<Record<string, Bend>>;
  const poses: Record<Poses["paper"], Record<string, Bend>> = { whole: {}, rubbed: {}, thin: {}, bulges: {}, torn: {}, plinks: {}, empty: {} };
  const holds = (name: string, joint: THREE.Object3D, held: Readonly<Record<Poses["paper"], Bend>>) => {
    joints[name] = joint;
    for (const [pose, bend] of Object.entries(held) as [Poses["paper"], Bend][]) poses[pose][name] = bend;
  };
  const gone: Bend = { size: [GONE, GONE, GONE] };

  // What is left of the paper where it was thin: it is pushed open from behind, and rolls back.
  const each = HOLE.corners / HOLE.petals;
  for (let i = 0; i < HOLE.petals; i++) {
    const [from, to] = [Math.round(i * each), Math.round((i + 1) * each)];
    const base = Array.from({ length: to - from + 1 }, (_, k) => rim[(from + k) % HOLE.corners]!);
    const [first, last] = [base[0]!, base.at(-1)!];
    const middle = first.clone().add(last).multiplyScalar(0.5);
    const inwards = Math.atan2(last.y - first.y, last.x - first.x);
    const flat = new THREE.Shape([...base, new THREE.Vector2(0, 0)]);
    const petal = sheet(new THREE.ShapeGeometry(flat).translate(-middle.x, -middle.y, 0).rotateZ(-inwards), COLORS.thin);
    petal.castShadow = true;
    const hinge = hinged(object, new THREE.Group(), middle.x, middle.y, 0);
    hinge.rotation.z = inwards;
    hinge.add(petal);
    // The tip of each points away from its hinge: up, in the hinge's own way of seeing it.
    const open: Bend = { tilt: random.range(1.9, 2.5), turn: random.range(-0.15, 0.15), size: [1, random.range(0.72, 0.95), 1] };
    holds(`petal ${i}`, hinge, { whole: {}, rubbed: {}, thin: {}, bulges: { tilt: 0.42 }, torn: open, plinks: open, empty: { ...open, tilt: open.tilt! - 0.25 } });
  }
  // Paper that hasn't been rubbed yet: two strips, and the rubber takes one after the other.
  for (const [i, { y, from }] of [{ y: 0.31, from: -1 }, { y: -0.31, from: 1 }].entries()) {
    const edge = Array.from({ length: 9 }, (_, k) => new THREE.Vector2(from * -1.6 * (k / 8), 0.36 + random.range(-0.03, 0.03)));
    const strip = sheet(new THREE.ShapeGeometry(new THREE.Shape([...edge, ...edge.toReversed().map(({ x }) => new THREE.Vector2(x, -0.36))])), COLORS.paper);
    const hinge = hinged(object, new THREE.Group().add(strip), from * 0.8, y, 0.008 + i * 0.002);
    const rubbed: Bend = { size: [GONE, 1, 1] };
    holds(`strip ${i}`, hinge, { whole: {}, rubbed: i === 0 ? rubbed : {}, thin: rubbed, bulges: rubbed, torn: rubbed, plinks: rubbed, empty: rubbed });
  }
  // Somebody is behind it.
  const shadow = hinged(object, sheet(new THREE.CircleGeometry(0.25, 20), COLORS.finger), 0, 0, 0.012);
  holds("shadow", shadow, { whole: gone, rubbed: gone, thin: gone, bulges: { by: [0, 0, 0.27] }, torn: gone, plinks: gone, empty: gone });

  const rolls = hinged(object, await crumbs(), 0, 0.1, 0.02);
  const fallen: Bend = { by: [0, -6, 0.6] };
  holds("crumbs", rolls, { whole: gone, rubbed: { size: [0.8, 0.6, 1], by: [0.15, 0.1, 0] }, thin: { by: [0, -0.62, 0.1] }, bulges: fallen, torn: fallen, plinks: fallen, empty: fallen });

  const lamp = hinged(object, await halfLamp(), LAMP.x, LAMP.y, LAMP.z);
  holds("lamp", lamp, { whole: {}, rubbed: {}, thin: {}, bulges: {}, torn: {}, plinks: { by: [-0.12, 0.05, 0], lean: -0.5 }, empty: { by: [-0.4, -5, 0.2], lean: -1.4 } });
  return new PosedModel({ object, carries: hinged(object, new THREE.Group(), 0, 0, 0), joints, poses: poses satisfies Record<Poses["paper"], Held> });
}
/** Where the lamp's cord is held, from the hole. */
const LAMP = { x: -1.02, y: 0.94, z: 0.62 };

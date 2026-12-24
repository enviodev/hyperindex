import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import type { Place, Services } from "../services.ts";
import { place } from "../world/assets.ts";
import { Daylight, type Gap } from "../world/daylight.ts";
import { BLOCK, blockwork, type Laid } from "../world/den.ts";
import { Dust } from "../world/dust.ts";
import { hallLamps } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { SplashLights } from "../world/splash-lights.ts";
import { metreUv, placePart, toyMaterial } from "../world/toys.ts";
import { board, cord, Label, PAINT, plain, put, scrap, turned, Workbench } from "../world/workshop.ts";

const PAPER = { background: "#fbf0d4", ink: "#33271d" } as const;
const hand = (text: string, size: number) => ({ text, size, font: FONTS.hand, weight: 400 });
const COLORS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.cream, PAINT.orange, PAINT.blue, PAINT.pink, PAINT.green];
/** Half as wide as the way in is, and where its round top starts. */
const [HOLE, SPRING] = [1.75, 1.35];
const FAIRY = ["#ffb648", "#ff6a4a", "#7fd4ff", "#ffd98a", "#ff9ac0"];

/** The den that the way in stands in, from its front wall at z = 0 to behind whoever looks at it. */
const DEN = { half: 5.9, rows: 8, deep: 25 };
const WALL = DEN.rows * BLOCK;
/** How high the blankets hang. */
const roof = (x: number, z: number) => WALL + 0.15 + 1.5 * Math.exp(-Math.hypot(x - 1.4, (z - 4.4) * 0.7) / 3.2) * smoothstep(0, 2.5, z) * smoothstep(DEN.half, DEN.half - 2, Math.abs(x)) + 0.07 * Math.sin(x * 1.9 + z * 0.8);
/** Between the first blanket and the wall. It lights the name. */
const SLIT = { x: -2.6, z: 1.95, along: 5.2, deep: 1 };
/** Where the blocks ran out, on the left. The sun comes in there. */
const LEFT_HOLE = { y: BLOCK * 6, z: 5.2, along: BLOCK * 4, high: BLOCK * 2 };
/** Nobody hung a blanket here, and there is the house. */
const HOUSE = { x: 4.35, y: 2.75, width: 1.7, height: 1.35 };
const HOLES: Omit<Gap, "hall">[] = [
  { side: 0, x: SLIT.x, y: WALL + 0.2, z: SLIT.z, width: SLIT.deep, height: SLIT.along, bars: [0, 0] },
  { side: -1, x: -DEN.half, y: LEFT_HOLE.y, z: LEFT_HOLE.z, width: LEFT_HOLE.along, height: LEFT_HOLE.high, bars: [0, 0] },
  { side: "ahead", x: HOUSE.x, y: HOUSE.y, z: -0.25, width: HOUSE.width, height: HOUSE.height, bars: [0, 0] },
];
const INSIDE = new THREE.Box3(new THREE.Vector3(-DEN.half, 0, 0), new THREE.Vector3(DEN.half, WALL + 1.6, DEN.deep));
/** As far as the sun has to be kept out, which is to the end of what can be seen of the tunnel. */
const SHADED = new THREE.Box3(new THREE.Vector3(-DEN.half, 0, -16), INSIDE.max);
/** Degrees. From behind the left shoulder of whoever stands there, onto the name. */
const SUN_SIDE = -114;

function sheet(width: number, depth: number, columns: number, rows: number, at: (across: number, along: number) => readonly [number, number, number], metres: number): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(width, depth, columns, rows);
  const [position, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / metres, position.getY(i) / metres);
    position.setXYZ(i, ...at(position.getX(i), position.getY(i)));
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** Without the triangles that have all of their corners in a hole. */
function tear(geometry: THREE.BufferGeometry, isInHole: (x: number, y: number, z: number) => boolean): THREE.BufferGeometry {
  const position = geometry.getAttribute("position");
  const corners = Array.from(geometry.getIndex()!.array);
  const isOut = (corner: number) => isInHole(position.getX(corner), position.getY(corner), position.getZ(corner));
  return geometry.setIndex(corners.filter((_, i) => !corners.slice(i - (i % 3), i - (i % 3) + 3).every(isOut)));
}
/** The walls beside whoever stands there. */
function sideWalls(): Promise<THREE.InstancedMesh> {
  const random = new Random("the first den");
  const places: Laid[] = [];
  for (let row = 0; row < DEN.rows; row++) {
    const y = (row + 0.5) * BLOCK;
    for (const side of [-1, 1]) for (let z = BLOCK * (1 + (row % 2)); z < DEN.deep; z += BLOCK * 2) {
      const isInHole = side < 0 && Math.abs(z - LEFT_HOLE.z) < LEFT_HOLE.along / 2 + BLOCK * 0.6 && Math.abs(y - LEFT_HOLE.y) < LEFT_HOLE.high / 2;
      if (!isInHole) places.push({ at: new THREE.Vector3(side * (DEN.half + 0.32 + random.range(-0.05, 0.03)), y, z), turn: 0 });
    }
  }
  return blockwork(places, random);
}

/** Where the game begins: a railway that goes in under a blanket, a lamp, and a name in blocks. */
export class Mouth implements Place {
  readonly scene: THREE.Scene;
  private readonly services: Services;
  private readonly lamp = new THREE.Group();
  private readonly sign: THREE.Mesh[];
  private readonly daylight: Daylight;
  private readonly splashes = new SplashLights("#e0a878");
  private readonly dust = new Dust();
  private time = 0;
  private entering = 0;
  private readonly look = { yaw: 0, pitch: 0 };
  private entered: (() => void) | null = null;

  static async load(services: Services): Promise<Mouth> {
    const scene = new THREE.Scene();
    line.off();
    const [daylight, walls, felt, quilt, knit, tartan, mint, oak, track, shade, gnome, duck, blocks, arch, props, pressSign] = await Promise.all([
      Daylight.forWindow(services.gfx, scene, HOLES, "afternoon", SHADED), sideWalls(), toyMaterial("felt"), toyMaterial("quilt"), toyMaterial("knit"), toyMaterial("tartan"), toyMaterial("mint"), toyMaterial("oak"), placePart("track"), placePart("lampshade", PAINT.red),
      place("garden_gnome", { height: 0.62 }), place("rubber_duck_toy", { height: 0.42 }),
      Mouth.nameInBlocks(), Mouth.arch(), Mouth.props(), Mouth.signs(),
    ]);
    daylight.sunSide = SUN_SIDE;
    return new Mouth(services, { scene, daylight }, { felt, quilt, knit, tartan, mint, oak }, { walls, track, shade, gnome, duck, blocks, arch, props, pressSign });
  }

  /** Sixteen letters, a cube each. Not one of them is quite straight. */
  private static async nameInBlocks(): Promise<THREE.Mesh[]> {
    const cubes: THREE.Mesh[] = [];
    const random = new Random("the-name");
    for (const [row, word] of ["PROBABLY", "NOTHING"].entries()) {
      for (const [i, letter] of [...word].entries()) {
        const color = COLORS[(i * 3 + row * 2) % COLORS.length]!;
        const group = await new Workbench(`letter-${row}-${i}`).add("paint", put(board(0.6, 0.6, 0.6, 0.045, 0.9), 0, 0, 0), color, 1).glue();
        const cube = group.children[0] as THREE.Mesh;
        const face = new Label([{ text: letter, size: 430, font: FONTS.hand, weight: 700 }], 0.47, 0.47, { background: color === PAINT.cream ? "#fbf3dd" : "#f7e8c6", ink: color === PAINT.cream ? "#2f4a80" : "#4a2a1a", wear: 0.12 }, 0.3);
        face.mesh.position.z = 0.302;
        cube.add(face.mesh);
        cube.position.set((i - (word.length - 1) / 2) * 0.645 + (random.next() - 0.5) * 0.03, 4.28 - row * 0.62 + 0.62, 0.72 + (random.next() - 0.5) * 0.07);
        cube.rotation.set((random.next() - 0.5) * 0.05, (random.next() - 0.5) * 0.2, (random.next() - 0.5) * 0.07);
        cubes.push(cube);
      }
    }
    // The last one has had enough.
    cubes.at(-1)!.rotation.z = -0.2;
    cubes.at(-1)!.position.x += 0.07;
    return cubes;
  }
  private static arch(): Promise<THREE.Group> {
    const bench = new Workbench("way-in");
    for (const side of [-1, 1]) for (let i = 0; i < 3; i++) bench.add("paint", put(board(0.62, 0.5, 0.86, 0.035), side * (HOLE + 0.33), 0.25 + i * 0.5, 0.35, { turn: Math.sin(i * 9 + side) * 0.05 }), COLORS[(i * 2 + (side > 0 ? 3 : 0)) % COLORS.length]!, 0.9);
    const stones = 11;
    for (let i = 0; i < stones; i++) {
      const angle = ((i + 0.5) / stones) * Math.PI;
      bench.add("paint", put(board(0.6, 0.57, 0.86, 0.035), Math.cos(angle) * (HOLE + 0.33), SPRING + 0.15 + Math.sin(angle) * (HOLE + 0.33), 0.35 + Math.sin(i * 5) * 0.03, { lean: angle }), COLORS[(i * 3 + 1) % COLORS.length]!, 0.9);
    }
    // The shelf that the name stands on.
    bench.add("paint", put(board(5.6, 0.2, 0.8, 0.03), 0, 3.88, 0.72), PAINT.navy, 0.6);
    for (const side of [-1, 1]) bench.add("paint", put(turned(0.13, 0.16, 3.78, 24, 0.02), side * 2.66, 1.89, 0.78), PAINT.cream, 0.9).add("paint", put(turned(0.24, 0.24, 0.14, 24, 0.03), side * 2.66, 3.72, 0.78), PAINT.red, 0.7);
    return bench.glue();
  }
  private static props(): Promise<THREE.Group> {
    const bench = new Workbench("by-the-line");
    // Where they are, how high above the floor, and how big.
    const blocks: [number, number, number, number, number, string][] = [
      [3.55, 0, 1.7, 0.62, 0.4, PAINT.yellow], [4.25, 0, 1.15, 0.7, -0.3, PAINT.blue], [3.8, 0.64, 1.42, 0.55, 0.9, PAINT.red],
      [-4.5, 0, 0.7, 0.66, 0.5, PAINT.green], [-5.2, 0, 1.3, 0.6, -0.2, PAINT.orange], [-1.95, 0, 5.2, 0.4, 0.7, PAINT.pink], [2.5, 0, 4.7, 0.36, 0.2, PAINT.teal],
    ];
    for (const [x, above, z, size, turn, color] of blocks) bench.add("paint", put(board(size, size, size, 0.04), x, above + size / 2 - 0.05, z, { turn }), color, 0.9);
    bench.add("knit", put(plain(new THREE.SphereGeometry(0.36, 32, 24), 0.6), -3.6, 0.3, 2.6), PAINT.orange).add("knit", put(cord([[-3.35, 2.8], [-2.7, 3.3], [-2.2, 3.0], [-1.7, 3.7], [-1.2, 4.4]].map(([x, z]) => [x!, 0.02, z!] as const), 0.032, 60), 0, 0, 0), PAINT.orange);
    for (const [x, z, size] of [[-4.9, 0.9, 1.5], [5.2, 2.2, 1.1]] as const) {
      // Felt fir trees, three cones and a cotton reel.
      const y = 0;
      bench.add("wood", put(turned(0.13, 0.13, 0.5, 16), x, y + 0.2, z));
      for (let i = 0; i < 3; i++) bench.add("felt", put(plain(new THREE.ConeGeometry(size * (0.5 - i * 0.11), size * 0.62, 22, 3), 0.6), x, y + 0.55 + size * (0.26 + i * 0.36), z), ["#3f7c62", "#4b8d6c", "#5a9d78"][i]!);
      bench.add("gloss", put(plain(new THREE.SphereGeometry(0.07, 16, 12)), x, y + 0.58 + size * 1.28, z), PAINT.yellow);
    }
    return bench.glue();
  }
  private static async signs(): Promise<THREE.Group> {
    const bench = new Workbench("signs");
    const group = new THREE.Group();
    const signs: [string[], number, number, number, number, number, string][] = [
      [["PRESS", "THE LAMP"], 1.12, 0.78, 2.62, 1.55, 2.1, PAINT.red],
      [["MIND YOUR HEAD", "and do your own research"], 1.75, 0.56, -3.55, 1.72, 1.25, PAINT.teal],
    ];
    for (const [text, width, height, x, y, z, color] of signs) {
      const turn = x > 0 ? -0.22 : 0.24;
      bench.add("paint", put(board(width, height, 0.07, 0.025), x, y, z, { turn }), color, 0.8).add("wood", put(turned(0.045, 0.045, y + 0.1, 14), x - Math.sin(turn) * 0.06, y / 2, z - 0.06));
      const label = new Label(text.map((line, i) => hand(line, text[1]!.length > 10 && i > 0 ? 128 : text[1]!.length > 10 ? 190 : 250)), width - 0.12, height - 0.12, PAPER, 0.25);
      label.mesh.position.set(x + Math.sin(turn) * 0.04, y, z + 0.04);
      label.mesh.rotation.y = turn;
      group.add(label.mesh);
    }
    return group.add(await bench.glue());
  }

  private constructor(
    services: Services,
    { scene, daylight }: { scene: THREE.Scene; daylight: Daylight },
    cloth: Record<"felt" | "quilt" | "knit" | "tartan" | "mint" | "oak", THREE.Material>,
    parts: { walls: THREE.InstancedMesh; track: THREE.InstancedMesh; shade: THREE.InstancedMesh; gnome: THREE.Group; duck: THREE.Group; blocks: THREE.Mesh[]; arch: THREE.Group; props: THREE.Group; pressSign: THREE.Group },
  ) {
    this.services = services;
    this.sign = parts.blocks;
    this.scene = scene;
    this.daylight = daylight;
    this.dust.room = INSIDE;
    scene.add(this.dust.points, this.splashes.group, parts.walls);
    hallLamps.on = false;
    scene.background = new THREE.Color("#120c14");
    scene.environment = services.environment;
    scene.environmentIntensity = 0.04;
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };
    solid(metreUv(new THREE.PlaneGeometry(DEN.half * 2 + 1.4, DEN.deep).rotateX(-Math.PI / 2).translate(0, 0, DEN.deep / 2), 3.4), cloth.oak);
    // A quilt over the arch, down to the floor on both sides of the way in. It has slipped on the right.
    const front = sheet(DEN.half * 2 + 1.2, 7, 260, 110, (x, y) => {
      const outside = Math.abs(x) > HOLE + 0.2 ? 0 : SPRING + Math.sqrt(Math.max(0, (HOLE + 0.25) ** 2 - x * x));
      const t = y / 7 + 0.5;
      return [x, outside + (WALL + 0.3 - outside) * t, 0.1 + Math.sin(x * 4.4 + t) * 0.09 * (1 - t * 0.6)];
    }, 6.2);
    solid(tear(front, (x, y) => ((x - HOUSE.x) / (HOUSE.width / 2)) ** 4 + ((y - HOUSE.y) / (HOUSE.height / 2)) ** 4 < 1), cloth.quilt);
    const over = (near: number, far: number, layer: number, metres: number) => sheet(DEN.half * 2 + 1.6, far - near, 200, Math.round((far - near) * 18), (x, y) => [x, roof(x, y + (near + far) / 2) + layer * 0.06, y + (near + far) / 2], metres);
    const isInSlit = (x: number, _: number, z: number) => Math.abs(x - SLIT.x) < SLIT.along / 2 && Math.abs(z - SLIT.z + 0.1 * Math.sin(x * 3)) < SLIT.deep / 2;
    solid(tear(over(-0.3, 6.6, 0, 3.4), isInSlit), cloth.tartan);
    solid(over(6, 14, 1, 3.6), cloth.mint);
    solid(over(13.4, DEN.deep + 0.3, 0, 6), cloth.quilt);
    // What nobody looks at only keeps the sun out.
    const dark = new THREE.MeshStandardMaterial({ color: "#3a2433", roughness: 1, side: THREE.DoubleSide });
    solid(new THREE.PlaneGeometry(DEN.half * 2 + 2, WALL + 1).translate(0, WALL / 2, DEN.deep), dark);
    solid(new THREE.PlaneGeometry(DEN.deep, WALL).rotateY(-Math.PI / 2).translate(DEN.half + 0.7, WALL / 2, DEN.deep / 2), dark);
    const left = new THREE.Shape([[0, 0], [DEN.deep, 0], [DEN.deep, WALL], [0, WALL]].map(([z, y]) => new THREE.Vector2(z, y)));
    const [near, far, low, high] = [LEFT_HOLE.z - LEFT_HOLE.along / 2 - 0.1, LEFT_HOLE.z + LEFT_HOLE.along / 2 + 0.9, LEFT_HOLE.y - LEFT_HOLE.high / 2 - 0.1, LEFT_HOLE.y + LEFT_HOLE.high / 2 + 0.6];
    left.holes.push(new THREE.Path([[near, low], [near, high], [far, high], [far, low]].map(([z, y]) => new THREE.Vector2(z, y))));
    solid(new THREE.ShapeGeometry(left).rotateY(-Math.PI / 2).translate(-DEN.half - 0.7, 0, 0), dark);
    // Inside it is warm, and goes on for longer than it should.
    solid(new THREE.CylinderGeometry(HOLE + 0.3, HOLE + 0.3, 16, 40, 12, true, Math.PI / 2, Math.PI).rotateX(-Math.PI / 2).rotateZ(Math.PI).translate(0, SPRING + 0.1, -8), cloth.quilt);
    for (const side of [-1, 1]) solid(new THREE.PlaneGeometry(16, SPRING + 0.2).rotateY(-side * Math.PI / 2).translate(side * (HOLE + 0.3), SPRING / 2, -8), cloth.felt);

    solid(new THREE.PlaneGeometry(HOLE * 2 + 0.6, 16).rotateX(-Math.PI / 2).translate(0, 0.02, -8), cloth.knit);
    const end = solid(new THREE.CircleGeometry(HOLE + 0.4, 40).translate(0, SPRING, 0), new THREE.MeshStandardMaterial({ color: "#a8543a", roughness: 1 }));
    end.position.z = -15.5;

    const pieces: THREE.Matrix4[] = Array.from({ length: 12 }, (_, i) => new THREE.Matrix4().makeTranslation(0, 0.02, -14 + i * 3.25));
    const { track } = parts;
    track.count = 0;
    const rails = new THREE.InstancedMesh(track.geometry, track.material, pieces.length);
    for (const [i, matrix] of pieces.entries()) {
      rails.setMatrixAt(i, matrix);
      rails.setColorAt(i, new THREE.Color("#fff"));
    }
    rails.castShadow = rails.receiveShadow = true;
    scene.add(rails, parts.arch, parts.props, parts.pressSign, ...parts.blocks);

    for (const [i, z] of [-3, -7.5, -12].entries()) {
      const glow = new THREE.PointLight(["#ffb45e", "#ff9a6a", "#ffcf80"][i]!, 2.4, 8, 1.8);
      glow.position.set(0, 2.5, z);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color("#ffc983").multiplyScalar(3.4) }));
      bulb.position.copy(glow.position);
      scene.add(glow, bulb);
    }
    // Fairy lights along the front of the shelf.
    const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.062, 14, 10).scale(1, 1.35, 1), new THREE.MeshBasicMaterial(), 25);
    const string: [number, number, number][] = [];
    for (let i = 0; i < 25; i++) {
      const across = (i / 24) * 2 - 1;
      const [x, y, z] = [across * 5.6, 4.02 - 0.17 * Math.abs(Math.sin(across * Math.PI * 2.5)) + Math.max(0, Math.abs(across) - 0.5) * 1.6, 1.16 - Math.max(0, Math.abs(across) - 0.5) * 1.5];
      string.push([x, y, z]);
      bulbs.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, y - 0.1, z));
      bulbs.setColorAt(i, new THREE.Color(FAIRY[i % FAIRY.length]!).multiplyScalar(2.6));
    }
    scene.add(bulbs);
    solid(cord(string, 0.014, 160), new THREE.MeshStandardMaterial({ color: "#2f4a3a", roughness: 0.8 }));

    parts.gnome.position.set(4.3, 0.63, 1.15);
    parts.gnome.rotation.y = -0.4;
    parts.duck.position.set(1.62, 0, 3);
    parts.duck.rotation.y = -0.7;
    scene.add(parts.gnome, parts.duck);

    // The lamp, in the middle of the way in.
    const { shade } = parts;
    shade.geometry.computeBoundingBox();
    const box = shade.geometry.boundingBox!;
    const size = 0.92 / (box.max.x - box.min.x);
    const cover = new THREE.Mesh(shade.geometry, new THREE.MeshStandardMaterial({ color: PAINT.red, roughness: 0.32, side: THREE.DoubleSide }));
    cover.castShadow = true;
    cover.scale.setScalar(size);
    cover.position.y = -0.62 - box.max.y * size;
    this.lamp.add(cover);
    this.lamp.position.set(0, 3.76, 0.95);
    const flex = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.7, 8).translate(0, -0.35, 0), new THREE.MeshStandardMaterial({ color: "#3a2a20" }));
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.15, 22, 16), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 3.3, 1.7) }));
    const under = cover.position.y + box.min.y * size;
    bulb.position.y = under + 0.05;
    const light = new THREE.SpotLight("#ffc27a", 9, 26, 1.22, 0.85, 2);
    light.position.set(0, under + 0.02, 0.05);
    light.target.position.set(0, -5, 2.6);
    light.castShadow = true;
    light.shadow.mapSize.setScalar(services.gfx.shadowSize);
    light.shadow.camera.near = 0.3;
    light.shadow.normalBias = 0.03;
    this.lamp.add(flex, bulb, light, light.target);
    scene.add(this.lamp);
    services.gfx.exposure = 0.52;
    services.gfx.camera.fov = 44;
    services.gfx.camera.updateProjectionMatrix();
    services.gfx.focus = 9.5;
    services.audio.setSpace(0.1);
    services.audio.setWind(0.1);
  }

  /** Resolves once the player has walked in. */
  enter(): Promise<void> {
    return new Promise((done) => (this.entered = done));
  }

  update(dt: number): void {
    const { gfx, input, audio } = this.services;
    this.time += dt;
    this.lamp.rotation.set(Math.sin(this.time * 1.1) * 0.03, 0, Math.sin(this.time * 0.83 + 1) * 0.055);
    const last = this.sign.at(-1)!;
    last.rotation.z = -0.2 + Math.sin(this.time * 1.7) * 0.02 * Math.max(0, Math.sin(this.time * 0.4));
    if ((input.justPressed("press") || input.justPressed("fast") || input.justPressed("skip")) && this.entering === 0 && this.entered) {
      this.entering = 0.001;
      audio.confirm();
      void gfx.fadeTo(0, 2.6).then(() => this.entered?.());
    }
    if (this.entering > 0) this.entering += dt;
    const walk = smoothstep(0, 3, this.entering);
    this.look.yaw = approach(this.look.yaw, -input.aim.x * 0.1, 2, dt);
    this.look.pitch = approach(this.look.pitch, input.aim.y * 0.05, 2, dt);
    const { camera } = gfx;
    const narrow = clamp(1.4 / camera.aspect, 1, 1.68);
    const step = gfx.reducedMotion ? 0 : Math.abs(Math.sin(this.entering * 4.6)) * 0.035 * (walk > 0 ? 1 : 0);
    // On a phone held upright the sign has to fit beside the way in.
    const aside = (narrow > 1.2 ? 0.35 : 1) * (1 - walk);
    camera.position.set(1.2 * aside + Math.sin(this.time * 0.21) * 0.06, 1.95 - walk * 0.3 + step, (10.4 - walk * 8) * narrow);
    camera.rotation.set(0.075 + this.look.pitch - walk * 0.06, 0.11 * aside * (narrow > 1.2 ? -0.6 : 1) + this.look.yaw, 0, "YXZ");
    camera.updateMatrixWorld();
    gfx.focus = Math.hypot(camera.position.x, camera.position.z - 0.8);
    this.daylight.update(dt, 0, camera);
    this.splashes.update(dt, this.daylight, camera.position);
    this.dust.update(dt, camera.position, null, gfx.renderer.domElement.height);
  }
  dispose(): void {
    scrap(this.scene);
    this.daylight.dispose();
    this.splashes.dispose();
  }
}

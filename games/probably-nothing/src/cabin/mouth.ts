import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { gradientSky } from "../engine/sky.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Place, Services } from "../services.ts";
import { place } from "../world/assets.ts";
import { hallLamps } from "../world/hall-light.ts";
import { placePart, toyMaterial } from "../world/toys.ts";
import { board, cord, Label, PAINT, plain, put, scrap, turned, Workbench } from "../world/workshop.ts";

const FLAKES = 900;
const PAPER = { background: "#fbf0d4", ink: "#33271d" } as const;
const hand = (text: string, size: number) => ({ text, size, font: FONTS.hand, weight: 400 });
const COLORS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.cream, PAINT.orange, PAINT.blue, PAINT.pink, PAINT.green];
/** Half as wide as the way in is, and where its round top starts. */
const [HOLE, SPRING] = [1.75, 1.35];
const FAIRY = ["#ffb648", "#ff6a4a", "#7fd4ff", "#ffd98a", "#ff9ac0"];

/** The hill of cushions that the railway goes into, with a blanket over it. */
const hill = (x: number, z: number) => 5.15 + Math.sin(x * 0.5 + 0.8) * 0.42 + Math.sin(x * 1.35) * 0.12 + smoothstep(3.5, 13, Math.abs(x)) * 1.5 * (1 + 0.3 * Math.sin(x)) - smoothstep(14, 24, Math.abs(x)) * 2 + smoothstep(0, -9, z) * 1.6 + Math.sin(z * 0.8 + x) * 0.18;
/** Cotton wool lies deeper away from the line. */
const ground = (x: number, z: number) => 0.02 + smoothstep(1.35, 3.2, Math.abs(x)) * (0.34 + Math.sin(x * 1.1 + z * 0.4) * 0.13 + Math.sin(x * 0.37 - z * 0.9) * 0.16) + smoothstep(6, 20, Math.abs(x)) * 1.7;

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

/** A night sky somebody has sewn: stars in wool, and a moon with a patch on it. */
function sewnSky(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [2048, 1024];
  const context = canvas.getContext("2d")!;
  const shade = context.createLinearGradient(0, 0, 0, 1024);
  shade.addColorStop(0, "#1c2b5e");
  shade.addColorStop(0.62, "#33498c");
  shade.addColorStop(1, "#5b6bb0");
  context.fillStyle = shade;
  context.fillRect(0, 0, 2048, 1024);
  const random = new Random("sewn-sky");
  context.lineCap = "round";
  for (let i = 0; i < 9000; i++) {
    context.strokeStyle = `rgba(${random.next() < 0.5 ? "10,16,50" : "150,170,235"},0.07)`;
    context.lineWidth = 1.5;
    const [x, y] = [random.next() * 2048, random.next() * 1024];
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + 7, y + (i % 2 ? 5 : -5));
    context.stroke();
  }
  for (let i = 0; i < 120; i++) {
    const [x, y, size] = [random.next() * 2048, random.next() * 760, 4 + random.next() ** 3 * 17];
    const points = size > 11 ? 5 : 2;
    context.strokeStyle = random.next() < 0.7 ? "#ffe9b0" : "#ffd0a0";
    context.lineWidth = Math.max(2.2, size * 0.24);
    const turn = random.next() * 3;
    for (let k = 0; k < points; k++) {
      const angle = turn + (k * Math.PI) / points;
      context.beginPath();
      context.moveTo(x - Math.cos(angle) * size, y - Math.sin(angle) * size);
      context.lineTo(x + Math.cos(angle) * size, y + Math.sin(angle) * size);
      context.stroke();
    }
  }
  const [x, y, radius] = [1310, 250, 84];
  context.fillStyle = "#ffe7ab";
  context.beginPath();
  context.arc(x, y, radius, 0, 7);
  context.arc(x + 38, y - 22, radius * 0.86, 0, 7, true);
  context.fill("evenodd");
  context.fillStyle = shade;
  context.beginPath();
  context.arc(x + 40, y - 24, radius * 0.95, 0, 7);
  context.fill();
  context.setLineDash([11, 9]);
  context.strokeStyle = "#c98f45";
  context.lineWidth = 4;
  context.beginPath();
  context.arc(x, y, radius - 9, 0.95, 4.2);
  context.stroke();
  return canvasTexture(canvas);
}

/** Where the game begins: a railway that goes in under a blanket, a lamp, and a name in blocks. */
export class Mouth implements Place {
  readonly scene = new THREE.Scene();
  private readonly services: Services;
  private readonly lamp = new THREE.Group();
  private readonly sign: THREE.Mesh[];
  private readonly flakes: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private time = 0;
  private entering = 0;
  private readonly look = { yaw: 0, pitch: 0 };
  private entered: (() => void) | null = null;

  static async load(services: Services): Promise<Mouth> {
    const [felt, plush, quilt, knit, track, shade, gnome, duck, blocks, arch, props, pressSign] = await Promise.all([
      toyMaterial("felt"), toyMaterial("plush"), toyMaterial("quilt"), toyMaterial("knit"), placePart("track"), placePart("lampshade", PAINT.red),
      place("garden_gnome", { height: 0.62 }), place("rubber_duck_toy", { height: 0.42 }),
      Mouth.nameInBlocks(), Mouth.arch(), Mouth.props(), Mouth.signs(),
    ]);
    return new Mouth(services, { felt, plush, quilt, knit }, { track, shade, gnome, duck, blocks, arch, props, pressSign });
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
    // Where they are, how high above the snow, and how big.
    const blocks: [number, number, number, number, number, string][] = [
      [3.55, 0, 1.7, 0.62, 0.4, PAINT.yellow], [4.25, 0, 1.15, 0.7, -0.3, PAINT.blue], [3.8, 0.64, 1.42, 0.55, 0.9, PAINT.red],
      [-4.5, 0, 0.7, 0.66, 0.5, PAINT.green], [-5.2, 0, 1.3, 0.6, -0.2, PAINT.orange], [-1.95, 0, 5.2, 0.4, 0.7, PAINT.pink], [2.5, 0, 4.7, 0.36, 0.2, PAINT.teal],
    ];
    for (const [x, above, z, size, turn, color] of blocks) bench.add("paint", put(board(size, size, size, 0.04), x, ground(x, z) + above + size / 2 - 0.05, z, { turn }), color, 0.9);
    bench.add("knit", put(plain(new THREE.SphereGeometry(0.36, 32, 24), 0.6), -3.6, ground(-3.6, 2.6) + 0.3, 2.6), PAINT.orange).add("knit", put(cord([[-3.35, 2.8], [-2.7, 3.3], [-2.2, 3.0], [-1.7, 3.7], [-1.2, 4.4]].map(([x, z]) => [x!, ground(x!, z!) + 0.02, z!] as const), 0.032, 60), 0, 0, 0), PAINT.orange);
    for (const [x, z, size] of [[-6.4, -0.2, 1.5], [6.2, 0.4, 1.8], [7.9, -0.5, 1.3], [-8.2, 0.7, 1.2]] as const) {
      // Felt fir trees, three cones and a cotton reel.
      const y = ground(x, z);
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
    cloth: Record<"felt" | "plush" | "quilt" | "knit", THREE.Material>,
    parts: { track: THREE.InstancedMesh; shade: THREE.InstancedMesh; gnome: THREE.Group; duck: THREE.Group; blocks: THREE.Mesh[]; arch: THREE.Group; props: THREE.Group; pressSign: THREE.Group },
  ) {
    this.services = services;
    this.sign = parts.blocks;
    const { scene } = this;
    hallLamps.on = false;
    scene.background = new THREE.Color("#1a2550");
    scene.environment = gradientSky([[-1, "#5a4a66", 0.5], [0, "#6a78c0", 0.7], [1, "#22336e", 0.8]], { color: "#ffb870", power: 2.4, turn: 0.25, height: 0.1 });
    scene.environmentIntensity = 0.42;
    scene.fog = new THREE.FogExp2("#2a3870", 0.013);
    const solid = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };
    const night = new THREE.DirectionalLight("#a9bcff", 0.95);
    night.position.set(12, 16, 15);
    night.castShadow = true;
    night.shadow.mapSize.setScalar(services.gfx.shadowSize);
    Object.assign(night.shadow.camera, { left: -14, right: 14, top: 13, bottom: -8, near: 1, far: 60 });
    night.shadow.normalBias = 0.05;
    scene.add(night);

    const sky = new THREE.Mesh(new THREE.CylinderGeometry(34, 34, 34, 48, 1, true, Math.PI * 0.55, Math.PI * 0.9).scale(-1, 1, 1), new THREE.MeshBasicMaterial({ map: sewnSky(), color: new THREE.Color(0.62, 0.62, 0.7), fog: false, side: THREE.DoubleSide }));
    sky.position.set(0, 9, 8);
    scene.add(sky);

    solid(sheet(60, 34, 120, 68, (x, y) => [x, ground(x, 14 - y) + Math.sin(x * 5.1) * Math.sin(y * 4.3) * 0.022, 14 - y], 1.6), cloth.plush);
    // Over the arch, back up the hill, and down to the floor on both sides of the way in.
    const front = sheet(44, 7, 150, 40, (x, y) => {
      const top = hill(x, 0);
      const outside = Math.abs(x) > HOLE + 0.2 ? 0 : SPRING + Math.sqrt(Math.max(0, (HOLE + 0.25) ** 2 - x * x));
      const t = y / 7 + 0.5;
      return [x, outside + (top - outside) * t, 0.1 + Math.sin(x * 2.2 + t) * 0.1 * (1 - t) - t * t * 0.55];
    }, 6.2);
    solid(front, cloth.quilt);
    solid(sheet(44, 13, 120, 30, (x, y) => [x, hill(x, y - 6.5), y - 6.9], 6.2), cloth.quilt);
    solid(sheet(44, 3, 200, 14, (x, y) => [x, hill(x, 0) + 0.05 + Math.sin((y / 3 + 0.5) * Math.PI) * 0.26 * (0.7 + 0.3 * Math.sin(x * 2.7)), y - 1.2 + Math.sin(x * 1.9) * 0.16], 1.6), cloth.plush);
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
      const glow = new THREE.PointLight(["#ffb45e", "#ff9a6a", "#ffcf80"][i]!, 5, 8, 1.8);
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

    parts.gnome.position.set(4.3, ground(4.25, 1.15) + 0.63, 1.15);
    parts.gnome.rotation.y = -0.4;
    parts.duck.position.set(1.62, ground(1.62, 3) - 0.02, 3);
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
    const light = new THREE.SpotLight("#ffc27a", 62, 26, 1.22, 0.85, 2);
    light.position.set(0, under + 0.02, 0.05);
    light.target.position.set(0, -5, 2.6);
    light.castShadow = true;
    light.shadow.mapSize.setScalar(services.gfx.shadowSize);
    light.shadow.camera.near = 0.3;
    light.shadow.normalBias = 0.03;
    this.lamp.add(flex, bulb, light, light.target);
    scene.add(this.lamp);
    // What the snow sends back up, which is all that lights the name.
    const spill = new THREE.PointLight("#ffd2a0", 30, 16, 1.6);
    spill.position.set(-0.6, 3.6, 7);
    scene.add(spill);

    const seeds = new Float32Array(FLAKES * 3).map(() => Math.random());
    this.flakes = new THREE.Points(
      new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(seeds, 3)),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: { value: 0 }, uScale: { value: 700 }, uLamp: { value: new THREE.Vector3(0, 2.8, 1.4) } },
        vertexShader: /* glsl */ `
          uniform float uTime, uScale; uniform vec3 uLamp; varying vec3 vLight;
          void main() {
            vec3 p = vec3((position.x - 0.5) * 24.0, 0.0, position.z * 11.0 + 1.1);
            p.y = mod(position.y * 10.0 - uTime * (0.3 + position.x * 0.3), 10.0);
            p.x += sin(uTime * 0.7 + position.z * 40.0) * 0.45;
            vec4 view = viewMatrix * vec4(p, 1.0);
            float d = distance(p, uLamp);
            vLight = vec3(0.32, 0.37, 0.55) + vec3(1.0, 0.72, 0.42) * 5.0 / (1.0 + d * d);
            gl_Position = projectionMatrix * view;
            gl_PointSize = clamp(uScale * 0.05 / max(0.4, -view.z), 1.0, 16.0);
          }
        `,
        fragmentShader: /* glsl */ `varying vec3 vLight; void main() { float r = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vLight, smoothstep(1.0, 0.25, r) * 0.75); }`,
      }),
    );
    this.flakes.frustumCulled = false;
    scene.add(this.flakes);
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
    const uniforms = this.flakes.material.uniforms;
    uniforms["uTime"]!.value = this.time;
    uniforms["uScale"]!.value = gfx.renderer.domElement.height;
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
    const narrow = clamp(1.4 / camera.aspect, 1, 2.1);
    const step = gfx.reducedMotion ? 0 : Math.abs(Math.sin(this.entering * 4.6)) * 0.035 * (walk > 0 ? 1 : 0);
    // On a phone held upright the sign has to fit beside the way in.
    const aside = (narrow > 1.2 ? 0.35 : 1) * (1 - walk);
    camera.position.set(1.2 * aside + Math.sin(this.time * 0.21) * 0.06, 1.95 - walk * 0.3 + step, (10.4 - walk * 8) * narrow);
    camera.rotation.set(0.075 + this.look.pitch - walk * 0.06, 0.11 * aside * (narrow > 1.2 ? -0.6 : 1) + this.look.yaw, 0, "YXZ");
    camera.updateMatrixWorld();
    gfx.focus = Math.hypot(camera.position.x, camera.position.z - 0.8);
  }
  dispose(): void {
    scrap(this.scene);
    this.flakes.geometry.dispose();
    this.flakes.material.dispose();
    this.scene.environment?.dispose();
  }
}

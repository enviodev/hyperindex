import * as THREE from "three";
import { cardLettering } from "../collapse/draw-card.ts";
import { Sheet } from "../collapse/wax.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { sharePicture } from "../together/sharing.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import { board, cord, PAINT, plain, put, scrap, scrapWithPictures, turned, Workbench } from "../world/workshop.ts";
import { Aloud, BeforeEyes, type Holding } from "./before-eyes.ts";
import type { MaskId, PlaythingId } from "./masks.ts";
import { PaperTags } from "./paper-tags.ts";
import { theDuck } from "./secret-props.ts";
import { loadToy, MASK_EYES, TOY_SIZE, type ToyModel } from "./toy-model.ts";
import { type ToyId, TOYS } from "./toys.ts";

/** Whether to play it. Nobody is told that there is such a thing: it is for whoever has them all anyway. A toy that is switched off isn't missed. */
export const hasThemAll = (found: ReadonlySet<PlaythingId>): boolean => TOYS.every(({ id, isOn }) => !isOn || found.has(id));

export const ON_THE_PHOTO = { title: "Everybody.", save: "Keep the picture", close: "Goodnight, everybody", aloud: "The sock has been mended with orange wool. All the toys go by on a train, and the duck drives. Then they stand still for a picture." } as const;

const SECONDS = { goesBy: 15, standsUp: 1.4, photo: 0.9 };
/** From one wagon to the next. */
const PITCH = 0.31;
/** Metres a second, and where the train starts so that nobody has to wait for it. */
const TRACK = { y: 0.03, z: -1.05 };
const DECK = 0.075;
/** Eyes of a duck that is one high, for a mask to look out of. */
const DUCK_EYES = { y: 0.68, z: 0.2, size: 2.9 };
const SETTLES = 8;

/** Rows for the photograph, from the front, as many in each as fit. */
export function rowsFor(count: number, isTall: boolean): number[] {
  const most = isTall ? 4 : 6;
  const rows = Math.ceil(count / most);
  return Array.from({ length: rows }, (_, row) => Math.floor(count / rows) + Number(row < count % rows));
}

interface Rider {
  id: ToyId | "duck";
  model: ToyModel;
  wagon: THREE.Group;
  tall: number;
}

/** Everybody rides round the room, and then there is a photograph. A place of its own: whoever shows it calls `gfx.setScene(set.scene)` and has the camera back afterwards. */
export class FullSet {
  readonly scene = new THREE.Scene();
  private readonly holding: Holding;
  private readonly riders: readonly Rider[];
  private readonly props: readonly THREE.Object3D[];
  private readonly before: BeforeEyes;
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly isStill: boolean;
  private readonly sun: THREE.DirectionalLight;
  private age = 0;
  private settled = 0;
  private photo: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private photoFor = 0;
  private file: File | null = null;
  private wheels = 0;
  private isPosed = false;
  private isOut = false;

  static async load({ holding, worn }: { holding: Holding; /** The mask that somebody wore last. */ worn: MaskId }): Promise<FullSet> {
    const isStill = holding.gfx.reducedMotion;
    const toys = TOYS.filter(({ isOn }) => isOn);
    const [duck, mask, wool, engine, room, ...models] = await Promise.all([theDuck(), loadToy(worn, isStill), darn(), locomotive(), nursery(), ...toys.map(({ id }) => loadToy(id, isStill)), cardLettering()]);
    const wagons = await Promise.all(toys.map((_, i) => flatWagon(i)));
    duck.scale.setScalar(0.17);
    mask.group.scale.setScalar(DUCK_EYES.size);
    mask.group.position.set(0, DUCK_EYES.y - MASK_EYES.y * DUCK_EYES.size, DUCK_EYES.z);
    duck.add(mask.group);
    const riders = toys.map(({ id }, i): Rider => ({ id, model: models[i] as ToyModel, wagon: wagons[i]!, tall: new THREE.Box3().setFromObject((models[i] as ToyModel).group).max.y }));
    const sock = riders.find(({ id }) => id === "sock");
    if (sock) mend(sock.model.group, wool);
    return new FullSet(holding, [{ id: "duck", model: { group: new THREE.Group().add(duck) }, wagon: engine, tall: 0.2 }, ...riders], room);
  }
  private constructor(holding: Holding, riders: readonly Rider[], room: readonly THREE.Object3D[]) {
    [this.holding, this.riders, this.props] = [holding, riders, room];
    const { scene } = this;
    this.isStill = holding.gfx.reducedMotion;
    scene.background = new THREE.Color("#f3cf94");
    this.sun = new THREE.DirectionalLight("#ffe2b0", 3.2);
    this.sun.position.set(-1, 2.2, 1);
    this.sun.target.position.set(0, 0.1, TRACK.z);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(1024);
    Object.assign(this.sun.shadow.camera, { left: -1.3, right: 1.3, top: 1, bottom: -0.6, near: 0.1, far: 5 });
    this.sun.shadow.normalBias = 0.004;
    scene.add(this.sun, this.sun.target, new THREE.HemisphereLight("#ffe9cf", "#a8693f", 0.95), ...room);
    for (const { wagon, model } of riders) {
      wagon.add(model.group);
      scene.add(wagon);
    }
    this.before = new BeforeEyes({ ...holding, scene, eyes: holding.gfx.camera, fov: () => holding.gfx.camera.fov });
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: ON_THE_PHOTO.title });
    this.aloud.say(ON_THE_PHOTO.aloud);
    holding.audio.toot();
    this.ride(0);
  }

  get isOver(): boolean {
    return this.isOut;
  }
  update(dt: number): void {
    const { holding: { gfx, input, audio }, isStill } = this;
    const { camera } = gfx;
    const isTall = camera.aspect < 0.8;
    // High enough for a photograph an arm's length away not to be in the rug.
    camera.position.set(0, isTall ? 0.58 : 0.45, isTall ? 0.38 : 0.12);
    camera.lookAt(0, 0.15, TRACK.z);
    // Everybody has to fit in.
    camera.fov = clamp(2 * THREE.MathUtils.radToDeg(Math.atan((isTall ? 0.31 : 0.76) / camera.aspect / (camera.position.z - TRACK.z))), 30, 54);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    this.age += dt;
    // Whoever has seen enough of the train presses it on to the photograph.
    if (this.age > 1 && this.age < SECONDS.goesBy && (isStill || input.justPressed("press") || input.justPressed("skip"))) this.age = SECONDS.goesBy;
    for (const { model } of this.riders) model.update?.(dt);
    if (this.age < SECONDS.goesBy) {
      this.ride(this.age / SECONDS.goesBy);
      this.wheels += dt;
      if (this.wheels > 0.62) {
        this.wheels = 0;
        audio.railJoint(4);
      }
      return;
    }
    if (!this.isPosed) this.standStill();
    // Once lines and shadows have settled, in the same turn as a picture was drawn: afterwards the canvas is empty.
    if (!this.photo && ++this.settled === SETTLES) requestAnimationFrame(() => this.takePhoto());
    this.before.update();
    if (this.photo) {
      this.photoFor += dt;
      this.showPhoto();
    }
    this.tags.update(dt);
    gfx.focus = this.photo ? 0.72 : 1.2;
  }
  /** `along` is 0 as the engine comes in on the left, and 1 when the last wagon has gone. */
  private ride(along: number): void {
    const [from, to] = [-1.5, 1.5 + this.riders.length * PITCH];
    for (const [i, { wagon, id, model, tall }] of this.riders.entries()) {
      const x = from + (to - from) * along - i * PITCH;
      // The rug isn't flat, and one of them is very heavy.
      wagon.position.set(x, TRACK.y + Math.sin(x * 9) * 0.004 - (id === "cube" ? 0.016 : 0), TRACK.z + Math.cos(x * 1.5) * 0.08);
      wagon.rotation.set(id === "cube" ? 0.05 : 0, Math.sin(x * 1.5) * 0.12, Math.sin(x * 11 + i) * 0.02);
      wagon.visible = Math.abs(x) < 1.6;
      model.group.position.set(0, id === "duck" ? 0.12 : DECK, 0);
      model.group.scale.setScalar(id === "duck" ? 1 : Math.min(1, 0.19 / Math.max(0.05, tall)));
      model.group.rotation.set(0, id === "duck" ? 0.7 : 0.1, id === "cube" ? 0 : Math.sin(this.age * 5 + i * 1.7) * 0.05);
    }
  }
  private standStill(): void {
    this.isPosed = true;
    const { camera } = this.holding.gfx;
    const isTall = camera.aspect < 0.8;
    const rows = rowsFor(this.riders.length, isTall);
    const apart = isTall ? 0.135 : 0.23;
    // Small ones in front, or nobody sees them.
    const inOrder = [...this.riders].sort((one, other) => one.tall - other.tall);
    let i = 0;
    for (const [row, count] of rows.entries()) {
      for (let place = 0; place < count; place++) {
        const { model, wagon, tall } = inOrder[i++]!;
        wagon.visible = false;
        this.scene.add(model.group);
        const size = (isTall ? 0.72 : 1) * Math.min(1, 0.19 / Math.max(0.05, tall));
        model.group.scale.setScalar(size);
        model.group.position.set((place - (count - 1) / 2) * apart, row * (isTall ? 0.115 : 0.105), TRACK.z - 0.02 - row * 0.13);
        model.group.rotation.set(0, -model.group.position.x * 0.4, 0);
      }
    }
    for (const prop of this.props) if (prop.name.startsWith("step-")) prop.visible = Number(prop.name.slice(5)) < rows.length;
    this.holding.audio.tock(4);
  }
  private takePhoto(): void {
    if (this.isOut) return;
    const { holding: { gfx, audio }, before } = this;
    gfx.render(0);
    const canvas = gfx.renderer.domElement;
    const isTall = gfx.camera.aspect < 0.8;
    const [width, height] = isTall ? [800, 1000] : [1200, 800];
    const sheet = new Sheet({ width, height, seed: "everybody" });
    const window = { x: 46, y: 46, width: width - 92, height: height - 190 };
    const { x, y } = window;
    sheet.line([[x, y], [x + window.width, y + 4], [x + window.width - 3, y + window.height], [x + 2, y + window.height + 3], [x, y]], "red", 12);
    sheet.write(ON_THE_PHOTO.title, width / 2, height - 46, 92, "blue", { align: "center", press: 1 });
    const picture = sheet.canvas();
    // As much of the picture as has that shape, from its middle.
    const share = Math.min(canvas.width / window.width, canvas.height / window.height);
    const [wide, high] = [window.width * share, window.height * share];
    picture.getContext("2d")!.drawImage(canvas, (canvas.width - wide) / 2, (canvas.height - high) / 2, wide, high, x + 9, y + 11, window.width - 20, window.height - 20);
    picture.toBlob((blob) => blob && (this.file = new File([blob], "probably-nothing-everybody.png", { type: "image/png" })), "image/png");
    const map = canvasTexture(picture);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.35, envMapIntensity: 0.2, color: "#c0c0c0" });
    litByHalls(material);
    readable(material);
    this.photo = new THREE.Mesh(new THREE.PlaneGeometry(1, height / width), material);
    before.group.add(this.photo);
    audio.clunk(0.5);
    audio.bell(0.6);
    const { aspect } = gfx.camera;
    const each = isTall ? aspect * 0.9 : 0.5;
    this.tags.hang([
      { text: ON_THE_PHOTO.close, isFirst: true, at: isTall ? { x: 0, y: -0.33, width: each, height: 0.078, letters: 0.042 } : { x: -0.27, y: -0.415, width: each, height: 0.09, letters: 0.05 }, press: () => (this.isOut = true) },
      { text: ON_THE_PHOTO.save, at: isTall ? { x: 0, y: -0.425, width: each * 0.8, height: 0.068, letters: 0.036 } : { x: 0.27, y: -0.415, width: each * 0.85, height: 0.078, letters: 0.042 }, press: () => this.keepPhoto() },
    ]);
    this.showPhoto();
  }
  private keepPhoto(): void {
    const { file, holding: { address } } = this;
    if (file) void sharePicture({ file, url: new URL(`https://${address}`).href, text: ON_THE_PHOTO.title });
  }
  private showPhoto(): void {
    const { photo, before } = this;
    if (!photo) return;
    const here = this.isStill ? 1 : smoothstep(0, 1, this.photoFor / SECONDS.photo);
    const { height } = photo.geometry.parameters;
    const size = Math.min(before.aspect * 0.94, 0.8 / height);
    photo.scale.setScalar(size * (0.9 + here * 0.1));
    photo.position.set(0, clamp(0.5 - 0.03 - (size * height) / 2, 0, 0.3) + (1 - here) * 1.1, 0);
    photo.rotation.z = -0.012 - (1 - here) * 0.4;
  }
  dispose(): void {
    this.isOut = true;
    for (const { model, wagon } of this.riders) {
      scrapWithPictures(model.group);
      scrap(wagon);
    }
    for (const prop of this.props) scrap(prop);
    this.sun.dispose();
    if (this.photo) {
      this.photo.geometry.dispose();
      this.photo.material.map?.dispose();
      this.photo.material.dispose();
    }
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}

/** Orange wool from the cat's ball, over and under, as somebody does who has never done it before. */
async function darn(): Promise<THREE.Group> {
  const bench = new Workbench("darn");
  for (let i = 0; i < 5; i++) {
    const at = (i - 2) * 0.0085;
    bench.add("knit", cord([[-0.024, at, 0], [-0.01, at + 0.002, 0.006], [0.01, at - 0.002, 0.003], [0.026, at + 0.001, 0]], 0.0036, 8), PAINT.orange);
    bench.add("knit", cord([[at, -0.025, 0.002], [at + 0.002, -0.008, 0.003], [at - 0.001, 0.01, 0.007], [at, 0.024, 0.001]], 0.0036, 8), "#ef9447");
  }
  return bench.add("knit", cord([[0.024, 0.017, 0], [0.036, 0.026, 0.008], [0.04, 0.014, 0.012]], 0.0032, 8), PAINT.orange).glue();
}
/** Put where the toe is, wherever the hole of this sock is: on what is furthest out at the height of a foot. */
function mend(sock: THREE.Group, wool: THREE.Group): void {
  sock.updateMatrixWorld(true);
  const [out, corner] = [new THREE.Vector3(0, 0.05, -Infinity), new THREE.Vector3()];
  let furthest = 0;
  sock.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const position = node.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      corner.fromBufferAttribute(position, i).applyMatrix4(node.matrixWorld);
      const reach = Math.hypot(corner.x, Math.max(0, corner.z));
      if (corner.z <= 0 || corner.y > TOY_SIZE * 0.4 || reach <= furthest) continue;
      furthest = reach;
      out.copy(corner);
    }
  });
  if (furthest === 0) return;
  wool.position.set(out.x * 0.97, Math.max(0.03, out.y), out.z * 0.97);
  wool.rotation.y = Math.atan2(out.x, out.z);
  sock.add(wool);
}
async function wheels(bench: Workbench): Promise<void> {
  for (const x of [-0.08, 0.08]) for (const z of [-0.07, 0.07]) bench.add("paint", put(turned(0.028, 0.028, 0.018, 18, 0.005), x, 0.028, z, { tilt: Math.PI / 2 }), PAINT.yellow, 0.3);
}
async function flatWagon(i: number): Promise<THREE.Group> {
  const bench = new Workbench(`flat-${i}`).add("paint", put(board(0.25, 0.026, 0.16, 0.012), 0, 0.06, 0), [PAINT.red, PAINT.teal, PAINT.pink, PAINT.green, PAINT.blue][i % 5]!, 0.4).add("knit", cord([[0.12, 0.055, 0], [0.15, 0.047, 0], [0.19, 0.055, 0]], 0.005, 8), PAINT.cream);
  await wheels(bench);
  return bench.glue();
}
async function locomotive(): Promise<THREE.Group> {
  const bench = new Workbench("small-engine").add("paint", put(board(0.27, 0.03, 0.17, 0.012), 0, 0.06, 0), PAINT.red, 0.4).add("paint", put(turned(0.058, 0.058, 0.13, 26, 0.02), 0.075, 0.125, 0, { lean: Math.PI / 2 }), PAINT.green, 0.2);
  bench.add("paint", put(turned(0.03, 0.018, 0.06, 18), 0.1, 0.2, 0), PAINT.yellow, 0.2).add("paint", put(board(0.12, 0.05, 0.15, 0.016), -0.07, 0.1, 0), PAINT.orange, 0.3);
  for (const side of [-1, 1]) bench.add("paint", put(plain(new THREE.SphereGeometry(0.013, 12, 9)), 0.137, 0.14, side * 0.024), "#2b2430", 0);
  bench.add("matt", cord([[0.142, 0.112, -0.018], [0.143, 0.104, 0], [0.142, 0.112, 0.018]], 0.0032, 8), "#2b2430");
  await wheels(bench);
  return bench.glue();
}
/** A rug, a wall and the steps to stand on. */
async function nursery(): Promise<readonly THREE.Object3D[]> {
  const room = new Workbench("nursery").add("rug", put(board(4, 0.03, 1.6, 0.01), 0, 0.0, -1.2), "#e08d6d").add("paint", put(plain(new THREE.PlaneGeometry(8, 4)), 0, 1.2, -2.1), "#f6d9a3", 0).add("paint", put(board(8, 0.16, 0.05, 0.02), 0, 0.07, -2.06), PAINT.cream, 0.3);
  for (let i = 0; i < 46; i++) room.add("wood", put(board(0.03, 0.012, 0.2, 0.004), -2.2 + i * 0.1, 0.018, TRACK.z));
  for (const [i, color] of [PAINT.pink, PAINT.teal, PAINT.yellow, PAINT.red].entries()) room.add("paint", put(board(0.2, 0.2, 0.2, 0.025), [-0.95, -0.72, 0.78, 1.02][i]!, 0.115 + (i === 1 ? 0 : 0), -1.75, { turn: i * 0.5 }), color, 0.3);
  const steps = await Promise.all([1, 2, 3].map(async (row) => {
    const step = await new Workbench(`step-${row}`).add("paint", put(board(1.7, row * 0.105, 0.14, 0.012), 0, (row * 0.105) / 2, TRACK.z - 0.02 - row * 0.13), [PAINT.blue, PAINT.yellow, PAINT.pink][row - 1]!, 0.3).glue();
    [step.name, step.visible] = [`step-${row}`, false];
    return step;
  }));
  return [await room.glue(), ...steps];
}

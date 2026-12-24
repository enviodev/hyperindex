import * as THREE from "three";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS, plateTexture } from "../engine/text.ts";
import { Hands } from "../play/hands.ts";
import { type Loose, Physics } from "../play/physics.ts";
import type { Place, Services } from "../services.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { place } from "../world/assets.ts";
import { hallLamps, litByHalls } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { metreUv, toyMaterial, toySurface } from "../world/toys.ts";
import { board, Label, PAINT, put, scrapWithPictures, Workbench } from "../world/workshop.ts";
import { CardInHand, CARD_DISTANCE } from "./card-in-hand.ts";
import type { CardId } from "./cards.ts";
import type { Marked } from "./score.ts";

/** Sitting on the floor. */
const EYE = new THREE.Vector3(0, 0.62, 0.55);
const CLOTH = { width: 5.4, near: 1.9, far: -3.1 };
const BLOCKS = [["E", PAINT.red], ["N", PAINT.yellow], ["V", PAINT.teal], ["I", PAINT.cream], ["O", PAINT.orange], ["A", PAINT.blue], ["B", PAINT.pink], ["C", PAINT.green], ["1", PAINT.red], ["2", PAINT.teal], ["3", PAINT.yellow], ["4", PAINT.blue]] as const;
const CUBE = 0.3;
/** What still holds the cloth up: where, how high, and how fast it slopes away from there. */
const PEAKS: readonly [x: number, z: number, height: number, slope: number][] = [[0, 0.75, 1.32, 0.2], [-1.25, -1.35, 0.98, 0.5], [1.3, -1.0, 0.86, 0.5], [0.35, -2.2, 0.95, 0.55]];
/** Seconds after the cloth has settled. */
const TORCH_AT = 0.15;
/** First there is something to see: blocks, a duck, and the notebook, which is fine. */
const CARD_AT = 1.5;
/** Where the notebook lies. On a tall screen the card covers everything but the floor before it. */
const BOOK_AT = { wide: new THREE.Vector3(0.62, 0, -0.62), tall: new THREE.Vector3(-0.04, 0, -0.2) };
/** The last block to come to rest stays in sight as well. */
const NEAR_BLOCK = { at: new THREE.Vector3(0.33, 0.15, -0.66), turn: 0.6 };

const clothHeight = (x: number, z: number): number => {
  let sum = 0;
  for (const [px, pz, height, slope] of PEAKS) sum += Math.exp(((height - slope * Math.hypot(x - px, z - pz)) * 9));
  const folds = Math.sin(x * 6 + Math.sin(z * 2.3) * 1.4) * 0.035 + Math.sin(z * 5 - x * 3) * 0.02;
  return Math.max(0.015, Math.log(sum) / 9 + folds);
};

/** The sun on the other side: the shape of a window, soft, and the threads in front of it. */
function weave(): THREE.CanvasTexture {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1024, height: 1024 });
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#1b0d12";
  context.fillRect(0, 0, 1024, 1024);
  context.filter = "blur(22px)";
  context.fillStyle = "#ffb368";
  context.save();
  context.translate(560, 560);
  context.transform(1, 0.18, -0.35, 1, 0, 0);
  for (const [x, y] of [[-190, -200], [20, -200], [-190, 20], [20, 20]] as const) context.fillRect(x, y, 170, 180);
  context.restore();
  context.filter = "none";
  context.globalCompositeOperation = "multiply";
  // The same checks as the cloth has: where they are red, less gets through.
  const checks = 60;
  for (let i = 0; i < checks; i += 2) {
    context.fillStyle = "rgba(214, 70, 50, 0.55)";
    context.fillRect((i / checks) * 1024, 0, 1024 / checks, 1024);
    context.fillRect(0, (i / checks) * 1024, 1024, 1024 / checks);
  }
  return canvasTexture(canvas);
}

function cloth(isBack: boolean): THREE.BufferGeometry {
  const { width, near, far } = CLOTH;
  const geometry = new THREE.PlaneGeometry(width, near - far, 110, 100).rotateX(-Math.PI / 2).translate(0, 0, (near + far) / 2);
  const [at, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  geometry.setAttribute("uv1", uv.clone());
  for (let i = 0; i < at.count; i++) {
    let [x, z] = [at.getX(i), at.getZ(i)];
    uv.setXY(i, x / 0.72, z / 0.72);
    let y = clothHeight(x, z);
    if (isBack) {
      // Folded back on itself, in a heap behind the blocks that are standing.
      const t = (z - far) / (near - far);
      z = -2.9 + Math.sin(t * Math.PI * 5) * 0.16 - t * 0.2;
      y = 0.06 + t * 0.62 + Math.sin(x * 5 + t * 9) * 0.05 + Math.max(0, 0.5 - Math.abs(x + 0.2) * 0.3) * t;
    }
    at.setXYZ(i, x, y, z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

async function toyBlock(letter: string, color: string): Promise<THREE.Group> {
  const block = await new Workbench(`fallen-${letter}`).add("paint", put(board(CUBE, CUBE, CUBE, 0.022, 0.9), 0, 0, 0), color, 1).glue();
  // One picture and one piece of paper for every side of it.
  const map = plateTexture([{ text: letter, size: 218, font: FONTS.hand, weight: 700 }], 256, 256, { background: "#f7e8c6", ink: "#4a2a1a", wear: 0.12 }, letter.charCodeAt(0));
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.85, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.06, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  litByHalls(material);
  const paper = new THREE.PlaneGeometry(0.225, 0.225);
  for (const [turn, tilt] of [[0, 0], [Math.PI / 2, 0], [Math.PI, 0], [-Math.PI / 2, 0], [0, -Math.PI / 2]] as const) {
    const side = new THREE.Group();
    const face = new THREE.Mesh(paper, material);
    face.receiveShadow = true;
    face.position.z = CUBE / 2 + 0.001;
    side.rotation.set(tilt, turn, 0);
    side.add(face);
    block.add(side);
  }
  block.userData["box"] = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(CUBE, CUBE, CUBE));
  block.userData["madeOf"] = "wood";
  return block;
}

export interface Shown {
  card: CardId;
  score: Marked;
  /** They are only visiting, from a link or off the string: their own story hasn't been touched, so there is nothing to give up. What leads back to it is the biggest tag. */
  home: string | null;
}
/** Back to shortly before, from the beginning, or on with their own story. */
export type Way = "back" | "again" | "home";

/** What is left when it has all come down: a cloth, blocks, a torch, and somebody who has drawn a card about it. */
export class UnderCloth implements Place {
  readonly scene = new THREE.Scene();
  readonly chosen: Promise<Way>;
  private choose!: (way: Way) => void;
  private readonly services: Services;
  private readonly hands: Hands;
  private readonly physics = new Physics({ floorY: 0, halfWidth: 2.1, limit: 24 });
  private readonly torch = new THREE.SpotLight("#ffe9c4", 0, 8, 0.62, 0.7, 2);
  private readonly sun = new THREE.PointLight("#ff9b58", 0, 6, 2);
  private readonly look = { yaw: 0, pitch: 0 };
  private readonly isUp: boolean;
  private readonly book: THREE.Object3D;
  private card!: CardInHand;
  private time = 0;
  /** The cloth over the eyes has been lifted, and the clock starts. */
  private isSeen = false;
  private readonly loose: Loose[] = [];

  static async load(services: Services, { card, score, home }: Shown): Promise<UnderCloth> {
    line.off();
    const isUp = card === "stayed-up";
    const [oak, blocks, duck, book] = await Promise.all([
      toyMaterial("oak"),
      Promise.all(BLOCKS.map(([letter, color]) => toyBlock(letter, color))),
      place("rubber_duck_toy", { height: 0.24 }),
      new Workbench("notebook").add("card", put(board(0.4, 0.014, 0.3, 0.005), 0, 0.007, 0), PAINT.blue).add("paper", put(board(0.385, 0.02, 0.285, 0.004), 0, 0.023, 0)).add("card", put(board(0.4, 0.008, 0.3, 0.004), 0, 0.037, 0), PAINT.blue).glue(),
    ]);
    const under = new UnderCloth(services, isUp, { oak, blocks, duck, book });
    under.card = await CardInHand.make({
      services, scene: under.scene, hands: under.hands, card, score, settles: "fallen",
      tags: home
        ? [{ text: home, onPress: () => under.choose("home") }, "show", { text: WAYS_BACK.back, onPress: () => under.choose("back") }]
        : [{ text: isUp ? WAYS_BACK.backToTheRoom : WAYS_BACK.back, onPress: () => under.choose("back") }, "show", { text: WAYS_BACK.again, asks: WAYS_BACK.areYouSure, onPress: () => under.choose("again") }],
    });
    return under;
  }
  private constructor(services: Services, isUp: boolean, parts: { oak: THREE.Material; blocks: THREE.Group[]; duck: THREE.Group; book: THREE.Group }) {
    this.services = services;
    this.isUp = isUp;
    this.chosen = new Promise((done) => (this.choose = done));
    const { scene } = this;
    const { gfx, input, audio, talk } = services;
    hallLamps.on = false;
    scene.background = new THREE.Color(isUp ? "#f3b469" : "#160b0d");
    scene.environment = services.environment;
    scene.environmentIntensity = isUp ? 0.35 : 0.05;
    this.hands = new Hands({ scene, camera: gfx.camera, input, audio });
    const floor = new THREE.Mesh(metreUv(new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2), 2.2), parts.oak);
    floor.receiveShadow = true;
    const material = toySurface("gingham", { fuzz: 0.3 });
    material.side = THREE.DoubleSide;
    if (!isUp) {
      material.emissive = new THREE.Color("#fff");
      material.emissiveMap = weave();
      material.emissiveMap.channel = 1;
      material.emissiveIntensity = 0.85;
    }
    const sheet = new THREE.Mesh(cloth(isUp), material);
    sheet.castShadow = isUp;
    sheet.receiveShadow = true;
    scene.add(floor, sheet, this.torch, this.torch.target, this.sun, new THREE.HemisphereLight(isUp ? "#ffe9c4" : "#d9744f", "#7a4a30", isUp ? 1.1 : 0.32));
    this.torch.castShadow = true;
    this.torch.shadow.mapSize.setScalar(gfx.shadowSize);
    this.torch.shadow.camera.near = 0.2;
    this.torch.shadow.normalBias = 0.012;
    this.sun.position.set(0.3, 0.9, -1.4);
    const isTall = gfx.camera.aspect < 0.8;
    this.book = parts.book;
    this.lay(parts.blocks, isTall);
    parts.duck.position.set(isUp ? 0.95 : -0.78, 0, isUp ? -1.25 : -0.95);
    parts.duck.rotation.set(0, isUp ? -0.5 : 0.7, 0);
    parts.book.position.copy(isTall ? BOOK_AT.tall : BOOK_AT.wide);
    parts.book.rotation.y = isTall ? 0.12 : -0.35;
    const title = new Label([{ text: "NOTEBOOK", size: 46, font: FONTS.hand, weight: 400 }], 0.21, 0.075, { background: "#f4ead0", ink: "#33271d", border: "#33271d" }, 0.08);
    title.mesh.rotation.x = -Math.PI / 2;
    title.mesh.position.set(0, 0.0425, 0.01);
    parts.book.add(title.mesh);
    scene.add(parts.duck, parts.book);
    this.physics.onImpact = ({ object, body }, speed) => this.isSeen && audio.impact(body.mass, speed, object.userData["madeOf"], body.position.x / 2);
    talk.printer = null;
    talk.pan = { radio: -0.3, telephone: 0.2, intercom: 0, air: 0 };
    gfx.grey = 0;
    gfx.exposure = isUp ? 1.05 : 1;
    gfx.aperture = 0.12;
    gfx.focus = CARD_DISTANCE;
    audio.setSpace(0.05);
    audio.setWind(0.02);
    input.aim.x = input.aim.y = 0;
    this.moveCamera(1);
  }

  /** Standing up in a wall with a way through, or lying where they fell. */
  private lay(blocks: THREE.Group[], isTall: boolean): void {
    const random = new Random("it fell down");
    for (const [i, block] of blocks.entries()) {
      this.scene.add(block);
      if (this.isUp) {
        const [x, row] = i < 8 ? [(i % 2 ? 1 : -1) * 0.62, Math.floor(i / 2)] : [-0.46 + (i - 8) * 0.306, 4];
        block.position.set(x + random.range(-0.012, 0.012), CUBE / 2 + row * CUBE, -1.85);
        block.rotation.y = random.range(-0.07, 0.07);
        continue;
      }
      const side = i % 2 ? 1 : -1;
      block.position.set(side * random.range(0.35, 1.25), 0.35 + i * 0.16, random.range(-1.9, -0.75));
      block.rotation.set(random.range(-1, 1), random.range(0, 6), random.range(-1, 1));
      this.loose.push(this.physics.add(block, "box", 0.4, new THREE.Vector3(side * 0.6, -1, random.range(-0.4, 0.4))));
    }
    if (this.isUp) return;
    if (isTall) {
      const { object, body } = this.loose.at(-1)!;
      object.position.copy(NEAR_BLOCK.at);
      object.rotation.set(0, NEAR_BLOCK.turn, 0);
      body.position.set(...NEAR_BLOCK.at.toArray());
      body.quaternion.setFromEuler(0, NEAR_BLOCK.turn, 0);
      body.velocity.setZero();
      body.angularVelocity.setZero();
    }
    // Most of the noise has been made by the time anybody can see. Where things shouldn't move, all of it.
    const seconds = this.services.gfx.reducedMotion ? 7 : 0.85;
    for (let t = 0; t < seconds; t += 1 / 60) this.physics.update(1 / 60, 50);
    if (this.services.gfx.reducedMotion) for (const loose of this.loose.splice(0)) this.physics.remove(loose);
  }

  /** For tests: as if somebody had pressed the tag. */
  goBack(): void {
    if (this.card.isHere) this.choose("back");
  }
  /** The cloth over the eyes is going: it can all begin. */
  open(): void {
    this.isSeen = true;
  }

  update(dt: number): void {
    const { audio, talk, input } = this.services;
    this.moveCamera(dt);
    if (this.isSeen) {
      const before = this.time;
      this.time += dt;
      const isAt = (when: number) => before < when && this.time >= when;
      if (isAt(TORCH_AT) && !this.isUp) audio.clunk(0.5);
      if (isAt(CARD_AT)) this.card.arrive();
      if (!this.services.gfx.reducedMotion) this.physics.update(dt, 50);
    }
    const isOn = this.time > TORCH_AT;
    this.torch.intensity = approach(this.torch.intensity, isOn ? (this.isUp ? 16 : 5.5) : 0, 7, dt);
    this.sun.intensity = this.isUp ? 0 : 0.5 + 0.05 * Math.sin(this.time * 0.7);
    this.hands.update(dt);
    this.card.update(dt);
    this.services.gfx.renderer.domElement.style.cursor = this.hands.hovered ? "pointer" : "default";
    if (input.justPressed("skip")) talk.skip();
  }
  private moveCamera(dt: number): void {
    const { input, gfx } = this.services;
    const { camera } = gfx;
    this.look.yaw = approach(this.look.yaw, -input.aim.x * 0.05, 4, dt);
    this.look.pitch = approach(this.look.pitch, input.aim.y * 0.035 - 0.1, 4, dt);
    camera.fov = clamp(58 + (1.5 - camera.aspect) * 14, 58, 74);
    camera.updateProjectionMatrix();
    camera.position.copy(EYE);
    if (!gfx.reducedMotion) camera.position.y += Math.sin(this.time * 1.3) * 0.004;
    camera.quaternion.setFromEuler(new THREE.Euler(this.look.pitch, this.look.yaw, 0, "YXZ"));
    camera.updateMatrixWorld();
    // Held in the other hand, or the sun, when there is one.
    const [x, y, z] = this.isUp ? [-1.7, 2.6, 1.9] : [0.34, 0.95, 0.75];
    this.torch.position.set(x, y, z);
    // It rests on the notebook first.
    const onBook = this.isUp ? 0 : 1 - smoothstep(CARD_AT + 0.4, CARD_AT + 1.4, this.time);
    this.torch.target.position.set(input.aim.x * 0.25, 0.28 + input.aim.y * 0.15, -1.15).lerp(this.book.position, onBook * 0.75);
    this.torch.angle = this.isUp ? 0.9 : 0.62 + 0.1 * smoothstep(0, 2, this.time);
  }

  dispose(): void {
    const { gfx, audio } = this.services;
    gfx.renderer.domElement.style.cursor = "";
    this.card.dispose();
    this.hands.dispose();
    this.torch.shadow.map?.dispose();
    scrapWithPictures(this.scene);
    audio.setWind(0);
  }
}

import * as THREE from "three";
import { type Card, type CardId, CARDS } from "../collapse/cards.ts";
import { SMALL, smallOf } from "../cards/front.ts";
import { Sheet } from "../collapse/wax.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { cord, Label, PAINT, put, board, Workbench } from "../world/workshop.ts";

/** Two strings, always. When there are more cards than they have room for, the cards get smaller. */
const ROWS = 2;
const LONG = 2.25;
const ROW = 0.31;
const PER_ROW = Math.max(6, Math.ceil(CARDS.length / ROWS));
const HIGH = Math.min(0.25, ((LONG / PER_ROW) * 0.94 * SMALL.height) / SMALL.width);
const CARD = { width: (HIGH * SMALL.width) / SMALL.height, height: HIGH };
/** Seconds that a card which has only just been hung up goes on swinging. */
const NEW_FOR = 4;
/** As it happened, then what never has, and the good one last. */
const BY_YEAR = [...CARDS].sort((one, other) => yearIn(one) - yearIn(other));
const SLIP = { width: 0.15, height: 0.1 };
const PEGS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.blue, PAINT.orange];

/** Fetched once for as long as the page is open. */
const small = new Map<CardId, THREE.Texture>();
async function fetchSmall(id: CardId): Promise<void> {
  if (small.has(id)) return;
  try {
    const texture = await new THREE.TextureLoader().loadAsync(smallOf(id));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    small.set(id, texture);
  } catch (error) {
    console.warn(`The card "${id}" hangs there without its picture.`, error);
  }
}
/** The last clip has no year. Somebody has drawn what it is waiting for. */
function smallSun(): THREE.Mesh {
  const sheet = new Sheet({ width: 150, height: 100, seed: "small sun", paper: "#f4ead0" });
  sheet.ball(75, 52, 21, 21, "pencil", { edge: "pencil", press: 0.35, width: 5 });
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2;
    sheet.line([[75 + Math.cos(angle) * 30, 52 + Math.sin(angle) * 28], [75 + Math.cos(angle) * 43, 52 + Math.sin(angle) * 40]], "pencil", 5);
  }
  const material = new THREE.MeshStandardMaterial({ map: canvasTexture(sheet.canvas()), roughness: 0.95 });
  litByHalls(material);
  return new THREE.Mesh(new THREE.PlaneGeometry(SLIP.width, SLIP.height), material);
}

export interface Hanging {
  id: CardId;
  object: THREE.Object3D;
  /** Only a year, in pencil: nothing has been hung there yet. */
  isEmpty: boolean;
}

/** A clip for every card there is, on a string across the wall. Its middle is at the origin and it looks along +z. */
export class CardString {
  readonly group = new THREE.Group();
  readonly hanging: Hanging[] = [];
  private readonly swings: { object: THREE.Object3D; seed: number; newFor: number }[] = [];
  private time = 0;

  static async load(found: readonly CardId[]): Promise<CardString> {
    const bench = new Workbench("card-string");
    const pictures = Promise.all(found.map(fetchSmall));
    const places = BY_YEAR.map((card, i) => {
      const [row, along] = [Math.floor(i / PER_ROW), (i % PER_ROW) + 0.5];
      const x = (along / PER_ROW - 0.5) * LONG;
      return { card, x, y: -row * ROW - sagAt(x) };
    });
    for (let row = 0; row < ROWS; row++) {
      const points = Array.from({ length: 13 }, (_, i) => (i / 12 - 0.5) * (LONG + 0.2));
      bench.add("matt", cord(points.map((x) => [x, -row * ROW - sagAt(x), 0.012] as const), 0.0045, 40), "#e9dcc0");
      for (const side of [-1, 1]) bench.add("gloss", put(board(0.03, 0.03, 0.024, 0.008), (side * (LONG + 0.2)) / 2, -row * ROW, 0.008), PAINT.navy);
    }
    for (const [i, { x, y }] of places.entries()) bench.add("paint", put(board(0.016, 0.062, 0.02, 0.004), x, y - 0.006, 0.02, { lean: Math.sin(i * 5) * 0.09 }), PEGS[i % PEGS.length]!, 0.9);
    const strings = await bench.glue();
    await pictures;
    return new CardString(strings, places, found);
  }
  private constructor(strings: THREE.Group, places: { card: Card; x: number; y: number }[], found: readonly CardId[]) {
    this.group.add(strings);
    for (const [i, { card, x, y }] of places.entries()) {
      const { id, year } = card;
      const isFound = found.includes(id);
      const object = new THREE.Group();
      object.position.set(x, y - 0.012, 0.014);
      const mesh = isFound ? this.card(id) : year ? this.year(year) : smallSun();
      const { height } = mesh.geometry instanceof THREE.PlaneGeometry ? mesh.geometry.parameters : SLIP;
      mesh.position.y = -height / 2;
      mesh.castShadow = mesh.receiveShadow = true;
      object.add(mesh);
      this.group.add(object);
      this.hanging.push({ id, object, isEmpty: !isFound });
      this.swings.push({ object, seed: i * 1.9, newFor: 0 });
    }
  }
  private card(id: CardId): THREE.Mesh {
    const map = small.get(id) ?? null;
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.42, side: THREE.DoubleSide });
    litByHalls(material);
    return new THREE.Mesh(new THREE.PlaneGeometry(CARD.width, CARD.height), material);
  }
  private year(year: string): THREE.Mesh {
    return new Label([{ text: year, size: 62, font: FONTS.hand, weight: 400 }], SLIP.width, SLIP.height, { background: "#f4ead0", ink: "#6b6358" }, 0.05).mesh;
  }
  /** On the page, in pixels: the middle of a card and how wide it is there. Null if that can't be seen. */
  placeOf(id: CardId, camera: THREE.Camera): { x: number; y: number; width: number } | null {
    const { object } = this.hanging.find((hanging) => hanging.id === id)!;
    const [middle, side] = [0, CARD.width / 2].map((x) => object.localToWorld(new THREE.Vector3(x, -CARD.height / 2, 0)).project(camera)) as [THREE.Vector3, THREE.Vector3];
    if (middle.z > 1 || Math.abs(middle.x) > 1 || Math.abs(middle.y) > 1) return null;
    return { x: ((middle.x + 1) / 2) * innerWidth, y: ((1 - middle.y) / 2) * innerHeight, width: Math.abs(side.x - middle.x) * innerWidth };
  }
  /** Somebody has only just let go of it. */
  swing(id: CardId): void {
    this.swings[this.hanging.findIndex((hanging) => hanging.id === id)]!.newFor = NEW_FOR;
  }
  /** A little air, from the door. */
  update(dt: number, isStill: boolean): void {
    if (isStill) return;
    this.time += dt;
    for (const swing of this.swings) {
      const { object, seed } = swing;
      swing.newFor = Math.max(0, swing.newFor - dt);
      object.rotation.z = -0.012 + Math.sin(seed) * 0.02 + Math.sin(this.time * 0.9 + seed) * 0.012 + Math.sin((NEW_FOR - swing.newFor) * 5) * 0.3 * (swing.newFor / NEW_FOR) ** 2;
    }
  }
  dispose(): void {
    this.group.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !(node.material instanceof THREE.MeshStandardMaterial)) return;
      node.geometry.dispose();
      const { map } = node.material;
      if (map && ![...small.values()].includes(map) && node.geometry instanceof THREE.PlaneGeometry) map.dispose();
    });
  }
}
const sagAt = (x: number): number => 0.05 * (1 - (x / (LONG / 2 + 0.1)) ** 2);
function yearIn({ year, isPretend }: Card): number {
  return Number(year) || (isPretend ? 9998 : 9999);
}

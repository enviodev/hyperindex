import * as THREE from "three";
import { type Card, type CardId, CARDS } from "../collapse/cards.ts";
import { drawCard } from "../collapse/draw-card.ts";
import { Sheet } from "../collapse/wax.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { litByHalls } from "../world/hall-light.ts";
import { cord, Label, PAINT, put, board, Workbench } from "../world/workshop.ts";

/** How long a string is, and how big what hangs from it is. */
const LONG = 2.25;
const ROW = 0.31;
const CARD = { width: 0.37, height: (0.37 * 630) / 1200 };
const SLIP = { width: 0.15, height: 0.1 };
const PEGS = [PAINT.red, PAINT.yellow, PAINT.teal, PAINT.blue, PAINT.orange];

/** Small ones are drawn once for as long as the page is open. */
const small = new Map<CardId, THREE.Texture>();
function smallCard(id: CardId): THREE.Texture {
  let texture = small.get(id);
  if (!texture) small.set(id, (texture = canvasTexture(drawCard(id, "wide", { score: null, address: "" }, 0.4))));
  return texture;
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
  /** Whose it is, when a friend showed it and the player hasn't got it. */
  from: string | null;
}

/** A clip for every card there is, on a string across the wall. Its middle is at the origin and it looks along +z. */
export class CardString {
  readonly group = new THREE.Group();
  readonly hanging: Hanging[] = [];
  private readonly swings: { object: THREE.Object3D; seed: number }[] = [];
  private time = 0;

  static async load({ found, shown }: { found: readonly CardId[]; shown: ReadonlyMap<CardId, string> }): Promise<CardString> {
    const rows = Math.max(1, Math.ceil(CARDS.length / 5));
    const perRow = Math.ceil(CARDS.length / rows);
    const bench = new Workbench("card-string");
    const places = CARDS.map((card, i) => {
      const [row, along] = [Math.floor(i / perRow), (i % perRow) + 0.5];
      const x = (along / perRow - 0.5) * LONG;
      return { card, x, y: -row * ROW - sagAt(x) };
    });
    for (let row = 0; row < rows; row++) {
      const points = Array.from({ length: 13 }, (_, i) => (i / 12 - 0.5) * (LONG + 0.2));
      bench.add("matt", cord(points.map((x) => [x, -row * ROW - sagAt(x), 0.012] as const), 0.0045, 40), "#e9dcc0");
      for (const side of [-1, 1]) bench.add("gloss", put(board(0.03, 0.03, 0.024, 0.008), (side * (LONG + 0.2)) / 2, -row * ROW, 0.008), PAINT.navy);
    }
    for (const [i, { x, y }] of places.entries()) bench.add("paint", put(board(0.016, 0.062, 0.02, 0.004), x, y - 0.006, 0.02, { lean: Math.sin(i * 5) * 0.09 }), PEGS[i % PEGS.length]!, 0.9);
    return new CardString(await bench.glue(), places, found, shown);
  }
  private constructor(strings: THREE.Group, places: { card: Card; x: number; y: number }[], found: readonly CardId[], shown: ReadonlyMap<CardId, string>) {
    this.group.add(strings);
    for (const [i, { card, x, y }] of places.entries()) {
      const { id, year } = card;
      const isFound = found.includes(id);
      const from = isFound ? null : (shown.get(id) ?? null);
      const object = new THREE.Group();
      object.position.set(x, y - 0.012, 0.014);
      const mesh = isFound || from ? this.card(id) : year ? this.year(year) : smallSun();
      const { height } = mesh.geometry instanceof THREE.PlaneGeometry ? mesh.geometry.parameters : SLIP;
      mesh.position.y = -height / 2;
      mesh.castShadow = mesh.receiveShadow = true;
      object.add(mesh);
      if (from) {
        const whose = new Label([{ text: `from ${from}`, size: 30, font: FONTS.hand, weight: 400 }], 0.15, 0.042, { background: "#ffe27a", ink: "#33271d" }, 0.1);
        whose.mesh.position.set(0.1, -height + 0.01, 0.006);
        whose.mesh.rotation.z = 0.08;
        object.add(whose.mesh);
      }
      this.group.add(object);
      this.hanging.push({ id, object, isEmpty: !isFound && !from, from });
      this.swings.push({ object, seed: i * 1.9 });
    }
  }
  private card(id: CardId): THREE.Mesh {
    const map = smallCard(id);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.1, side: THREE.DoubleSide });
    litByHalls(material);
    return new THREE.Mesh(new THREE.PlaneGeometry(CARD.width, CARD.height), material);
  }
  private year(year: string): THREE.Mesh {
    return new Label([{ text: year, size: 62, font: FONTS.hand, weight: 400 }], SLIP.width, SLIP.height, { background: "#f4ead0", ink: "#8b8378" }, 0.05).mesh;
  }
  /** A little air, from the door. */
  update(dt: number, isStill: boolean): void {
    if (isStill) return;
    this.time += dt;
    for (const { object, seed } of this.swings) object.rotation.z = -0.012 + Math.sin(seed) * 0.02 + Math.sin(this.time * 0.9 + seed) * 0.012;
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

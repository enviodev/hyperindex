import * as THREE from "three";
import { canvasTexture, FONTS, type TextLine } from "../engine/text.ts";
import { clamp } from "../engine/math.ts";
import { SLIPS } from "../story/together-lines.ts";
import type { Lamp } from "./lamp-code.ts";
import { nameOf, type Ranked } from "./lamps.ts";
import { Lantern, paperTag, rewrite, tagLines, toyMaterial } from "./lantern.ts";
import { POSTCARD_SIZE } from "./postcard.ts";

/** Something to press. */
export interface Thing {
  id: string;
  object: THREE.Object3D;
  /** Metres. */
  radius: number;
  /** Whether pressing it does anything now. */
  isThere(): boolean;
  press(): void;
}
export interface ShelfEvents {
  light(): void;
  rename(): void;
  canRename(): boolean;
  card(): void;
  /** Null when there is no relay, and then there is no whistle on the shelf either. */
  party: (() => void) | null;
}

const WIDTH = 1.24;
const hand = { font: FONTS.hand, weight: 400 };
const SIGN_HEIGHT = 0.082;
/** As large as the sign is high, on one line or on two. */
function signText(text: string, width: number): TextLine[] {
  const size = (640 * SIGN_HEIGHT) / width;
  const words = text.split(" ");
  const half = Math.ceil(words.length / 2);
  return text.length < 30 ? [{ text, size: size * 0.8, ...hand }] : [words.slice(0, half), words.slice(half)].map((line) => ({ text: line.join(" "), size: size * 0.4, ...hand }));
}
const sign = (text: string, width: number) => paperTag(signText(text, width), width, SIGN_HEIGHT / width);

/**
 * A shelf on the wall of the room: the player's own lamp, the last postcard, the lamps they were given, and
 * a whistle to ride with somebody. Its back is at z = 0 and it looks along +z.
 */
export class LampShelf {
  readonly group = new THREE.Group();
  readonly things: Thing[] = [];
  private readonly own: Lantern;
  private readonly ownTag: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly note: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly card: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly cardNote: THREE.Mesh;
  private readonly rack = new THREE.Group();
  private given: Lantern[] = [];
  private time = 0;
  /** Seconds that the note still says something else. */
  private newsFor = 0;

  constructor({ wood, own, given, events }: { wood?: THREE.Material; own: Lamp; given: readonly Ranked[]; events: ShelfEvents }) {
    const planks = wood ?? toyMaterial({ color: "#a8703a", roughness: 0.8 });
    const solid = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, material: THREE.Material = planks) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    solid(new THREE.BoxGeometry(WIDTH, 0.026, 0.2), 0, 0, 0.1);
    solid(new THREE.BoxGeometry(WIDTH, 0.022, 0.13), 0, 0.36, 0.065);
    for (const side of [-1, 1]) solid(new THREE.BoxGeometry(0.026, 0.6, 0.15), side * (WIDTH / 2 - 0.013), 0.19, 0.075);

    this.own = new Lantern(own);
    this.own.group.scale.setScalar(1.25);
    this.own.group.position.set(-0.44, 0.013, 0.1);
    this.ownTag = paperTag(this.ownLines(own), 0.25);
    this.ownTag.position.set(-0.27, 0.075, 0.13);
    this.ownTag.rotation.set(-0.12, -0.16, 0.04);

    this.card = new THREE.Mesh(new THREE.PlaneGeometry(0.4, (0.4 * POSTCARD_SIZE.height) / POSTCARD_SIZE.width), toyMaterial({ roughness: 0.9, side: THREE.DoubleSide, emissive: "#ffffff", emissiveIntensity: 0 }));
    this.card.position.set(0.12, 0.125, 0.09);
    this.card.rotation.set(-0.2, 0, -0.02);
    this.card.castShadow = this.card.receiveShadow = true;
    this.cardNote = sign(SLIPS.postcard, 0.34);
    this.cardNote.position.set(0.09, -0.035, 0.204);
    this.card.visible = this.cardNote.visible = false;

    this.note = sign(SLIPS.ownLamp, 0.48);
    this.note.position.set(-0.35, -0.035, 0.204);
    this.rack.position.set(0, 0.371, 0.065);
    this.group.add(this.own.group, this.ownTag, this.card, this.cardNote, this.note, this.rack);

    this.things.push(
      { id: "own-lamp", object: this.own.group, radius: 0.13, isThere: () => true, press: events.light },
      { id: "own-tag", object: this.ownTag, radius: 0.12, isThere: () => events.canRename(), press: events.rename },
      { id: "postcard", object: this.card, radius: 0.2, isThere: () => this.card.visible, press: events.card },
    );
    if (events.party) {
      const whistle = new THREE.Group();
      const brass = toyMaterial({ color: "#f0b93a", roughness: 0.3 });
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.13, 18), brass);
      pipe.position.y = 0.095;
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.03, 18), toyMaterial({ color: "#c0392b", roughness: 0.45 }));
      foot.position.y = 0.015;
      const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.012), toyMaterial({ color: "#17130f" }));
      mouth.position.set(0, 0.075, 0.02);
      const top = new THREE.Mesh(new THREE.SphereGeometry(0.026, 16, 10), brass);
      top.position.y = 0.162;
      for (const part of [pipe, foot, mouth, top]) part.castShadow = part.receiveShadow = true;
      whistle.add(pipe, foot, mouth, top);
      whistle.position.set(0.46, 0.013, 0.1);
      const whistleNote = sign(SLIPS.whistle, 0.3);
      whistleNote.position.set(0.44, -0.035, 0.204);
      this.group.add(whistle, whistleNote);
      this.things.push({ id: "party", object: whistle, radius: 0.13, isThere: () => true, press: events.party });
    }
    this.setGiven(given);
  }
  private ownLines(own: Lamp): TextLine[] {
    return [{ text: nameOf(own), size: 104, ...hand }, { text: `your lamp, no. ${own.serial}`, size: 50, ...hand }];
  }
  setOwn(own: Lamp): void {
    this.own.paint(own);
    rewrite(this.ownTag, this.ownLines(own));
  }
  setGiven(ranked: readonly Ranked[]): void {
    for (const lantern of this.given) lantern.dispose();
    this.rack.clear();
    const apart = Math.min(0.147, (WIDTH - 0.2) / Math.max(1, ranked.length - 1));
    this.given = ranked.map(({ lamp, standing, isOwn }, i) => {
      const lantern = new Lantern(lamp);
      const x = -WIDTH / 2 + 0.1 + i * apart;
      lantern.group.position.x = x;
      lantern.group.scale.setScalar(isOwn ? 0.95 : 0.8);
      const under = standing ? `${standing.score}, ${standing.cards} ${standing.cards === 1 ? "card" : "cards"}` : lamp.hands <= 1 ? "from its owner" : `${lamp.hands} pairs of hands`;
      const tag = paperTag([{ text: isOwn ? `${nameOf(lamp)}, you` : nameOf(lamp), size: isOwn ? 110 : 130, ...hand }, { text: under, size: standing ? 96 : 74, ...hand }], 0.135, 0.4);
      tag.position.set(x, -0.03, 0.068);
      this.rack.add(lantern.group, tag);
      return lantern;
    });
  }
  /** Shows a card that was drawn. */
  setCard(canvas: HTMLCanvasElement): void {
    const { material } = this.card;
    material.map?.dispose();
    material.map = material.emissiveMap = canvasTexture(canvas);
    material.emissiveIntensity = 0.16;
    material.needsUpdate = true;
    this.card.visible = this.cardNote.visible = true;
  }
  /** Says for a while what has just happened, where the player is looking. */
  tell(text: string): void {
    rewrite(this.note, signText(text, 0.48));
    this.newsFor = 6;
  }
  update(dt: number): void {
    this.time += dt;
    this.own.brighten(1 + Math.sin(this.time * 2.3) * 0.08);
    for (const [i, lantern] of this.given.entries()) lantern.brighten(0.85 + Math.sin(this.time * 1.7 + i * 1.3) * 0.12);
    if (this.newsFor <= 0) return;
    this.newsFor = clamp(this.newsFor - dt, 0, 99);
    if (this.newsFor === 0) rewrite(this.note, signText(SLIPS.ownLamp, 0.48));
  }
  dispose(): void {
    for (const lantern of [this.own, ...this.given]) lantern.dispose();
    this.card.material.map?.dispose();
  }
}
/** The whole tag of a lamp somebody gave, for a closer look. */
export const readTag = (lamp: Lamp): string => tagLines(lamp).map(({ text }) => text).join(". ").concat(".");

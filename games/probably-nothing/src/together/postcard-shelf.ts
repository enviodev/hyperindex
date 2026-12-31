import * as THREE from "three";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { SLIPS } from "../story/together-lines.ts";
import { litByHalls } from "../world/hall-light.ts";
import { Label } from "../world/workshop.ts";
import type { RideId } from "./rides.ts";
import { measure } from "./measure.ts";
import { drawPostcard, POSTCARD_SIZE } from "./postcard.ts";
import { wordsFor } from "./postcard-words.ts";
import { sharePicture } from "./sharing.ts";

/** A ride that there is a postcard of. */
export interface Ridden {
  ride: RideId;
  /** They did something themselves, so there is a thing to draw that came home. */
  byHand: boolean;
  /** The last one they passed. Unknown after the page was opened again. */
  block?: { number: number; time: number };
}

const WIDTH = 0.62;
const CARD_WIDTH = 0.44;
const NOTE = { width: 0.4, height: 0.082 };
/** Seconds that the note says what has just happened. */
const NEWS_FOR = 6;
const TEXT = "From a trip through time:";

/** A shelf on the wall of the room, with the postcard of the last ride on it. Its back is at z = 0 and it looks along +z. */
export class PostcardShelf {
  readonly group = new THREE.Group();
  private readonly card: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly note = new Label(noteText(SLIPS.postcard), NOTE.width, NOTE.height, { background: "#e9d6ab", ink: "#2b2320", border: "#c9a86a", wear: 0.15 });
  private readonly address: string;
  private file: File | null = null;
  private newsFor = 0;

  /** Without a ride there is nothing to show, and no shelf. */
  constructor({ ridden, address }: { ridden: Ridden | null; address: string }) {
    this.address = address;
    const wood = new THREE.MeshStandardMaterial({ color: "#a8703a", roughness: 0.8 });
    litByHalls(wood);
    const plank = (geometry: THREE.BufferGeometry, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(geometry, wood);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    plank(new THREE.BoxGeometry(WIDTH, 0.026, 0.16), 0, 0, 0.08);
    for (const side of [-1, 1]) plank(new THREE.BoxGeometry(0.024, 0.08, 0.12), side * (WIDTH / 2 - 0.06), -0.05, 0.06);

    const paper = new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide, emissive: "#ffffff", emissiveIntensity: 0.16 });
    litByHalls(paper);
    this.card = new THREE.Mesh(new THREE.PlaneGeometry(CARD_WIDTH, (CARD_WIDTH * POSTCARD_SIZE.height) / POSTCARD_SIZE.width), paper);
    this.card.position.set(0, 0.132, 0.08);
    this.card.rotation.set(-0.2, 0, -0.02);
    this.card.castShadow = this.card.receiveShadow = true;
    this.note.mesh.position.set(0, -0.035, 0.164);
    this.group.add(this.card, this.note.mesh);
    this.group.visible = false;
    if (ridden) void this.draw(ridden).catch((error) => console.warn("The postcard couldn't be drawn.", error));
  }
  private async draw({ ride, byHand, block }: Ridden): Promise<void> {
    const words = wordsFor(ride, { byHand, block });
    const canvas = await drawPostcard({ words, address: this.address });
    const { material } = this.card;
    material.map = material.emissiveMap = canvasTexture(canvas);
    material.needsUpdate = true;
    this.group.visible = true;
    canvas.toBlob((blob) => blob && (this.file = new File([blob], `postcard-from-page-${words.block}.png`, { type: "image/png" })), "image/png");
  }

  /** For the hands of the room. `on` is its scene, and `print` tells whoever is reading along. */
  grip(on: THREE.Object3D, print: (text: string) => void): Grip {
    const hasPicture = () => this.file !== null;
    return {
      id: "postcard", verb: "press", clicks: "key", on, object: this.card, radius: 0.2, onPress: () => void this.send(print),
      get enabled() {
        return hasPicture();
      },
    };
  }
  private async send(print: (text: string) => void): Promise<void> {
    if (!this.file) return;
    measure({ what: "kept-postcard" });
    const outcome = await sharePicture({ file: this.file, words: { url: this.address, text: TEXT } });
    const news = outcome === "cancelled" ? SLIPS.notSent : outcome === "shared" ? SLIPS.shared : SLIPS.cardSaved;
    this.note.write(noteText(news));
    this.newsFor = NEWS_FOR;
    print(news);
  }
  update(dt: number): void {
    if (this.newsFor <= 0) return;
    this.newsFor -= dt;
    if (this.newsFor <= 0) this.note.write(noteText(SLIPS.postcard));
  }
  dispose(): void {
    this.card.material.map?.dispose();
    this.note.dispose();
  }
}
const noteText = (text: string) => [{ text, size: 44, font: FONTS.hand, weight: 400 }];

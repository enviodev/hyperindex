import * as THREE from "three";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Grip, Hands } from "../play/hands.ts";
import type { Services } from "../services.ts";
import { POST_STAYED_UP, WAYS_BACK } from "../story/collapse-lines.ts";
import { measure } from "../together/measure.ts";
import { shareLink, sharePicture } from "../together/sharing.ts";
import { litByHalls } from "../world/hall-light.ts";
import { cord, Label, scrap, Workbench } from "../world/workshop.ts";
import type { CardId } from "./cards.ts";
import { CARD_SIZES, cardOf, type CardShape, drawCard, readOut } from "./draw-card.ts";
import type { Marked } from "./score.ts";

/** How far from the eyes it is held. */
export const CARD_DISTANCE = 0.72;
const ARRIVES_IN = 0.75;
const PAPER = { background: "#f6e6bf", ink: "#33271d", border: "#b98a52" } as const;
/** Everything is worked out for a card that is one metre wide, and then made to fit. */
const GAP = 0.028;

export interface Tag {
  text: string;
  /** Asked before anything happens, once. */
  asks?: string;
  onPress(): void;
}
/** Where each of three tags hangs, from the middle of the card: the first is the biggest. */
const HANGS: Record<CardShape, { x: number; row: number; width: number; height: number; size: number }[]> = {
  wide: [{ x: -0.3, row: 0, width: 0.39, height: 0.105, size: 66 }, { x: 0.085, row: 0, width: 0.32, height: 0.092, size: 50 }, { x: 0.385, row: 0, width: 0.23, height: 0.078, size: 36 }],
  tall: [{ x: 0, row: 0, width: 0.92, height: 0.17, size: 112 }, { x: -0.215, row: 1, width: 0.5, height: 0.15, size: 68 }, { x: 0.27, row: 1, width: 0.4, height: 0.15, size: 52 }],
};
const ROW = { wide: 0.1, tall: 0.2 };

const isTallPicture = (aspect: number): boolean => aspect < 0.8;

/** A card, held up to be read, with paper tags hanging from it. */
export class CardInHand {
  readonly group = new THREE.Group();
  private readonly services: Services;
  private readonly hands: Hands;
  private readonly shape: CardShape;
  private readonly face: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly tags: { label: Label; hanging: THREE.Group; grip: Grip; seed: number; button: HTMLButtonElement }[] = [];
  private readonly spoken: HTMLElement;
  private file: File | null = null;
  private age = 0;
  private leaving = false;
  private time = 0;
  /** The picture has been offered on its own, once the link was copied. */
  private hasCopied = false;

  /** Draws the card, which takes the better part of a second: do it while nobody is looking. */
  static async make({ services, scene, hands, card, score, tags }: { services: Services; scene: THREE.Scene; hands: Hands; card: CardId; score: Marked | null; tags: readonly (Tag | "show")[] }): Promise<CardInHand> {
    const shape = isTallPicture(services.gfx.camera.aspect) ? "tall" : "wide";
    const canvas = drawCard(card, shape, { score, address: services.together.addressToRead });
    const paper = await new Workbench("card-in-hand").add("card", cord([[-0.02, 0, 0], [0.02, 0, 0]], 0.004), "#e9d3a4").glue();
    return new CardInHand({ services, scene, hands, card, score, tags, shape, canvas, paper });
  }
  private constructor({ services, scene, hands, card, score, tags, shape, canvas, paper }: { services: Services; scene: THREE.Scene; hands: Hands; card: CardId; score: Marked | null; tags: readonly (Tag | "show")[]; shape: CardShape; canvas: HTMLCanvasElement; paper: THREE.Group }) {
    [this.services, this.hands, this.shape] = [services, hands, shape];
    canvas.toBlob((blob) => blob && (this.file = new File([blob], `probably-nothing-${card}.png`, { type: "image/png" })), "image/png");
    const map = canvasTexture(canvas);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.3, envMapIntensity: 0.2, color: "#c0c0c0" });
    litByHalls(material);
    const size = CARD_SIZES[shape];
    const height = size.height / size.width;
    this.face = new THREE.Mesh(new THREE.PlaneGeometry(1, height), material);
    this.face.castShadow = this.face.receiveShadow = true;
    this.group.add(this.face);
    for (const [i, given] of tags.entries()) {
      const tag: Tag = given === "show" ? { text: WAYS_BACK.show, onPress: () => this.show(card) } : given;
      const place = HANGS[shape][i]!;
      const label = new Label([], place.width, place.height, PAPER, 0.4);
      const hanging = new THREE.Group();
      hanging.position.set(place.x, -height / 2 - GAP * 0.4 - place.row * ROW[shape], 0.004);
      label.mesh.position.y = -GAP - place.height / 2;
      const strings = [-1, 1].map((side) => {
        const string = paper.clone();
        string.position.set(side * place.width * 0.36, -GAP * 0.4, -0.002);
        string.rotation.z = Math.PI / 2;
        return string;
      });
      hanging.add(label.mesh, ...strings);
      this.group.add(hanging);
      let hasAsked = false;
      const press = () => {
        if (this.leaving || this.age < ARRIVES_IN * 0.6) return;
        services.audio.key();
        if (tag.asks && !hasAsked) {
          hasAsked = true;
          return this.write(i, tag.asks);
        }
        tag.onPress();
      };
      const grip: Grip = { id: `tag-${i}`, verb: "press", on: scene, object: label.mesh, radius: 0.1, enabled: true, onPress: press };
      const button = Object.assign(document.createElement("button"), { type: "button", className: "for-screen-readers" });
      button.onclick = press;
      button.onfocus = () => (hands.breathing = [grip]);
      button.onblur = () => (hands.breathing = []);
      hands.add(grip);
      this.tags.push({ label, hanging, grip, seed: i * 2.4, button });
      this.write(i, tag.text);
    }
    this.spoken = document.createElement("p");
    this.spoken.textContent = readOut(card, score);
    document.querySelector("#spoken")?.append(this.spoken);
    document.body.append(...this.tags.map(({ button }) => button));
    scene.add(this.group);
    this.group.visible = false;
    this.hold(1);
  }

  private write(i: number, text: string): void {
    const place = HANGS[this.shape][i]!;
    const words = text.split(" ");
    // Two lines when it says more than a tag has room for.
    const long = text.length > (place.width * 1000) / (place.size * 0.42);
    const half = Math.ceil(words.length / 2);
    const lines = long ? [words.slice(0, half).join(" "), words.slice(half).join(" ")] : [text];
    this.tags[i]!.label.write(lines.map((line) => ({ text: line, size: place.size * (long ? 0.62 : 1), font: FONTS.hand, weight: 400 })));
    this.tags[i]!.button.textContent = text;
  }
  /** On a phone, the picture with its link. On a computer the link is copied first, and then the picture is there for the asking. */
  private show(card: CardId): void {
    const { together } = this.services;
    const url = together.cardLink(card);
    const text = card === "stayed-up" ? POST_STAYED_UP : cardOf(card).joke;
    measure({ what: "shared-card", card });
    const isPhone = matchMedia("(pointer: coarse)").matches && this.file !== null && navigator.canShare?.({ files: [this.file] });
    const sent = this.file && (isPhone || this.hasCopied) ? sharePicture({ file: this.file, url, text }) : shareLink({ url, text });
    this.hasCopied = !this.hasCopied;
    void sent.then((outcome) => this.write(1, { shared: WAYS_BACK.gone, copied: this.file ? WAYS_BACK.copied : WAYS_BACK.gone, saved: WAYS_BACK.saved, shown: WAYS_BACK.show, cancelled: WAYS_BACK.show }[outcome]));
  }

  /** Comes in along the floor, and is held up. */
  arrive(): void {
    this.group.visible = true;
    this.hold(1);
    this.services.audio.scrape();
  }
  get isHere(): boolean {
    return this.group.visible && this.age >= ARRIVES_IN;
  }
  /** Back where it came from. */
  leave(): void {
    this.leaving = true;
    this.age = Math.min(this.age, ARRIVES_IN * 0.7);
  }
  get isGone(): boolean {
    return this.leaving && this.age <= 0;
  }

  private hold(rate: number): void {
    const { camera } = this.services.gfx;
    const height = CARD_SIZES[this.shape].height / CARD_SIZES[this.shape].width;
    const below = HANGS[this.shape].reduce((lowest, { row, height: high }) => Math.max(lowest, row * ROW[this.shape] + high), 0) + GAP * 1.6;
    const high = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * CARD_DISTANCE;
    const scale = Math.min((high * 0.93) / (height + below), high * camera.aspect * 0.93);
    this.group.scale.setScalar(scale);
    const here = smoothstep(0, 1, this.age / ARRIVES_IN);
    const at = new THREE.Vector3(0.25 * (1 - here), (below / 2) * scale - (1 - here) * high * 1.15, -CARD_DISTANCE - (1 - here) * 0.15).applyQuaternion(camera.quaternion).add(camera.position);
    const turn = camera.quaternion.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.9 * (1 - here), 0, -0.25 * (1 - here) - 0.008)));
    this.group.position.lerp(at, rate);
    this.group.quaternion.slerp(turn, rate);
  }
  update(dt: number): void {
    if (!this.group.visible) return;
    this.time += dt;
    this.age = this.leaving ? this.age - dt : this.age + dt;
    this.hold(this.age < ARRIVES_IN ? 1 : 1 - Math.exp(-14 * dt));
    const calm = this.services.gfx.reducedMotion ? 0 : 1;
    for (const { hanging, grip, seed, label } of this.tags) {
      const swing = Math.sin(this.time * 1.7 + seed) * 0.014 + Math.exp(-Math.max(0, this.age - ARRIVES_IN) * 1.6) * Math.sin(this.time * 7 + seed) * 0.1;
      hanging.rotation.z = calm * swing;
      const isUnder = this.hands.hovered === grip || this.hands.held === grip;
      label.mesh.material.emissiveIntensity = approach(label.mesh.material.emissiveIntensity, isUnder ? 0.62 : 0.4, 12, dt);
      // A finger is after the paper, however wide the paper is.
      grip.radius = clamp((label.mesh.geometry.parameters.width / 2) * this.group.scale.x, 0.02, 0.2);
      grip.enabled = !this.leaving;
    }
    if (this.isGone) this.group.visible = false;
  }
  dispose(): void {
    this.group.removeFromParent();
    this.face.material.map?.dispose();
    this.face.material.dispose();
    scrap(this.group);
    for (const { label, grip, button } of this.tags) {
      this.hands.remove(grip);
      label.dispose();
      button.remove();
    }
    this.hands.breathing = [];
    this.spoken.remove();
  }
}

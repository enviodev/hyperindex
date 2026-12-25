import * as THREE from "three";
import { CARD_SIZES, type CardShape } from "../collapse/draw-card.ts";
import { approach, clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import type { Grip, Hands } from "../play/hands.ts";
import type { Services } from "../services.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { sharePicture } from "../together/sharing.ts";
import { postOnX, sentenceAbout } from "../toys/post.ts";
import { type ShownCard, showCardOf } from "../toys/show-card.ts";
import { cueCardLayout } from "../world/cue-card.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import { Label } from "../world/workshop.ts";
import { WARE_DRAWINGS } from "./street-drawings.ts";
import { type Ware, theyDidntAsk } from "./street-shops.ts";
import { WARE_SIZE } from "./street-models.ts";

/** Metres from the eyes. Nothing on the wagon comes as near. */
const ARM = 0.72;
export const SECONDS = { comes: 0.65, looksAtIt: 1.7, card: 0.55, goes: 0.7, trick: 1.5 };
const PAPER = { background: "#f6e6bf", ink: "#33271d", border: "#b98a52" } as const;
/** Beside the card it would look past whoever holds it. */
const LOOKS_AT_YOU = 0.5;
/** Above its card it would be seen from underneath. */
const LOOKS_DOWN = 0.4;
/** Radians for the way across the picture. */
const TURNS = 4;
const TAP = { seconds: 0.35, across: 0.03 };
/** Around the middle of the picture, in heights of it. The tags are in widths of the card. */
interface Layout {
  shape: CardShape;
  ware: { x: number; y: number; size: number };
  card: { x: number; y: number; width: number };
  tags: readonly { x: number; y: number; width: number; height: number; letters: number }[];
}
export function layoutFor(aspect: number): Layout {
  if (aspect < 0.8) {
    const long = CARD_SIZES.tall.height / CARD_SIZES.tall.width;
    // As wide as leaves room for the tags, which are a third of a card high.
    const width = Math.min(aspect * 0.94, 0.79 / (long + 0.34));
    const y = 0.5 - 0.2 - (width * long) / 2;
    const below = -long / 2;
    return {
      shape: "tall",
      ware: { x: 0, y: 0.5 - 0.105, size: 0.18 },
      card: { x: 0, y, width },
      tags: [{ x: 0, y: below - 0.095, width: 0.9, height: 0.15, letters: 100 }, { x: -0.235, y: below - 0.255, width: 0.45, height: 0.13, letters: 56 }, { x: 0.235, y: below - 0.255, width: 0.45, height: 0.13, letters: 56 }],
    };
  }
  const width = Math.min(aspect * 0.63, 1.28);
  const high = width * (CARD_SIZES.wide.height / CARD_SIZES.wide.width);
  const below = -high / width / 2;
  return {
    shape: "wide",
    ware: { x: -aspect / 2 + (aspect - width) * 0.47, y: 0.02, size: Math.min((aspect - width) * 0.68, 0.62) },
    card: { x: aspect / 2 - width / 2 - 0.03, y: 0.06, width },
    tags: [{ x: -0.32, y: below - 0.062, width: 0.32, height: 0.088, letters: 58 }, { x: 0.02, y: below - 0.062, width: 0.32, height: 0.08, letters: 46 }, { x: 0.345, y: below - 0.062, width: 0.29, height: 0.07, letters: 36 }],
  };
}

/** What a ware does when it is pressed, from 0 to 1. It ends as it began. */
const swing = (t: number, times: number): number => Math.sin(t * Math.PI * 2 * times) * (1 - t);
interface Trick {
  up: number;
  turn: number;
  tilt: number;
  lean: number;
  wide: number;
  tall: number;
}
const TRICKS: Record<Ware["id"], (t: number, pose: Trick) => void> = {
  sushi: (t, pose) => (pose.up = Math.abs(Math.sin(t * Math.PI * 3)) * 0.16 * (1 - t)),
  judge: (t, pose) => (pose.tilt = Math.sin(t * Math.PI) ** 2 * 0.5),
  passenger: (t, pose) => (pose.tilt = -(Math.sin(t * Math.PI) ** 2) * 0.45),
  pieces: (t, pose) => ([pose.tall, pose.wide] = [1 - swing(t, 2) * 0.22, 1 + swing(t, 2) * 0.12]),
  plane: (t, pose) => ([pose.turn, pose.lean, pose.up] = [smoothstep(0, 1, t) * Math.PI * 2, Math.sin(t * Math.PI) * 0.5, Math.sin(t * Math.PI) * 0.12]),
  owl: (t, pose) => (pose.wide = pose.tall = 1 + Math.sin(t * Math.PI) ** 2 * 0.18),
  curtain: (t, pose) => (pose.lean = swing(t, 4) * 0.07),
};
/** Null is at rest. */
export function trickAt(id: Ware["id"], t: number | null): Trick {
  const pose = { up: 0, turn: 0, tilt: 0, lean: 0, wide: 1, tall: 1 };
  if (t !== null) TRICKS[id](t, pose);
  return pose;
}

/** Something out of a shop window, held up to be looked at, with its card. Whoever took it says where it lives. */
export class WareInHand {
  readonly ware: Ware;
  private readonly services: Services;
  private readonly hands: Hands;
  /** What the driver looks with, in line space. */
  private readonly eyes: THREE.Object3D;
  private readonly fov: () => number;
  private readonly mesh: THREE.Mesh;
  private readonly home: () => THREE.Matrix4;
  private readonly cardGroup = new THREE.Group();
  private readonly scene: THREE.Scene;
  private readonly layout: Layout;
  private readonly tags: { label: Label; grip: Grip; button: HTMLElement }[] = [];
  private face: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private spoken: HTMLElement | null = null;
  private file: File | null = null;
  private age = 0;
  /** Since its card was ready, and since it was sent home. */
  private shownFor = 0;
  private goingFor: number | null = null;
  private trickFor: number | null = null;
  private isDisposed = false;
  /** The share of the picture that is left to whoever speaks. */
  private speech = 0;
  private readonly turned = { yaw: 0, tilt: 0 };
  private drag: { x: number; y: number; seconds: number; across: number } | null = null;

  constructor({ ware, services, hands, scene, eyes, fov, mesh, home }: { ware: Ware; services: Services; hands: Hands; scene: THREE.Scene; eyes: THREE.Object3D; /** Degrees. */ fov: () => number; mesh: THREE.Mesh; home: () => THREE.Matrix4 }) {
    [this.ware, this.services, this.hands, this.scene, this.eyes, this.fov, this.mesh, this.home] = [ware, services, hands, scene, eyes, fov, mesh, home];
    this.layout = layoutFor(services.gfx.camera.aspect);
    this.cardGroup.visible = false;
    scene.add(this.cardGroup);
    services.audio.pop(1.1);
    // Without a card there is no way to put it back, either.
    this.drawTheCard().catch(() => this.putBack());
  }

  private async drawTheCard(): Promise<void> {
    const { ware, services, layout: { shape } } = this;
    // It takes the better part of a second, so not while the ware is on its way.
    await new Promise((done) => setTimeout(done, SECONDS.comes * 1000 + 100));
    if (this.isDisposed) return;
    const card = await showCardOf(ware, { shape, address: services.together.addressToRead, draw: WARE_DRAWINGS[ware.id], smallPrint: theyDidntAsk(ware) });
    if (!this.isDisposed) this.hang(card);
  }
  private hang({ picture, says, whoIsThisAbout }: ShownCard): void {
    const { ware, hands, scene, layout, cardGroup } = this;
    picture.toBlob((blob) => blob && (this.file = new File([blob], `probably-nothing-${ware.id}.png`, { type: "image/png" })), "image/png");
    const map = canvasTexture(picture);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.42, envMapIntensity: 0.2, color: "#c0c0c0" });
    litByHalls(material);
    readable(material);
    this.face = new THREE.Mesh(new THREE.PlaneGeometry(1, CARD_SIZES[layout.shape].height / CARD_SIZES[layout.shape].width), material);
    cardGroup.add(this.face);
    const ways: { text: string; element: HTMLElement; press(): void }[] = [
      { text: WAYS_BACK.close, element: document.createElement("button"), press: () => this.putBack() },
      { text: WAYS_BACK.show, element: document.createElement("button"), press: () => this.show() },
      ...(whoIsThisAbout ? [{ text: new URL(whoIsThisAbout.href).hostname.replace(/^www\./, ""), element: whoIsThisAbout, press: () => void window.open(whoIsThisAbout.href, "_blank", "noopener,noreferrer") }] : []),
    ];
    for (const [i, { text, element, press }] of ways.entries()) {
      const place = layout.tags[i]!;
      const label = new Label([{ text, size: Math.min(place.letters, (place.width * 900) / (text.length * 0.44)), font: FONTS.hand, weight: 400 }], place.width, place.height, PAPER, 0.4);
      readable(label.mesh.material);
      label.mesh.position.set(place.x, place.y, 0.004);
      label.mesh.rotation.z = [0.012, -0.018, 0.02][i]!;
      cardGroup.add(label.mesh);
      const grip: Grip = { id: `shop-tag-${i}`, verb: "press", on: scene, object: label.mesh, radius: 0.1, enabled: false, onPress: press };
      hands.add(grip);
      element.classList.add("for-screen-readers");
      if (element instanceof HTMLButtonElement) {
        [element.type, element.textContent] = ["button", text];
        element.onclick = press;
      }
      // The browser presses it. The game would hear Enter and Space as well.
      element.onkeydown = (event) => (event.key === "Enter" || event.key === " ") && event.stopPropagation();
      element.onfocus = () => (hands.breathing = [grip]);
      element.onblur = () => (hands.breathing = []);
      document.body.append(element);
      this.tags.push({ label, grip, button: element });
    }
    this.spoken = document.createElement("p");
    this.spoken.textContent = `${ware.looks} ${says}`;
    document.querySelector("#spoken")?.append(this.spoken);
  }

  /** On a phone, the picture and a sentence for wherever they like. On a computer, a post to change before it is sent. */
  private show(): void {
    const { ware, file, services } = this;
    const url = new URL(`https://${services.together.addressToRead}`).href;
    const turn = Math.floor(Math.random() * 4);
    const say = (text: string) => this.tags[1]?.label.write([{ text, size: this.layout.tags[1]!.letters * 0.8, font: FONTS.hand, weight: 400 }]);
    if (services.input.usesTouch && file) void sharePicture({ file, url, text: sentenceAbout(ware, turn) }).then((outcome) => !this.isDisposed && say(outcome === "saved" ? WAYS_BACK.saved : outcome === "shared" ? WAYS_BACK.gone : WAYS_BACK.show));
    else window.open(postOnX(ware, url, turn), "_blank", "noopener,noreferrer");
  }
  /** Back into its window. Again before it is there does no harm. */
  putBack(): void {
    if (this.goingFor !== null) return;
    this.goingFor = 0;
    this.services.audio.scrape();
  }
  get isHome(): boolean {
    return this.goingFor !== null && this.goingFor >= SECONDS.goes;
  }

  /** The pointer turns it, wherever that is but on a tag. A tap on it makes it do what it does. */
  private turnIt(dt: number): void {
    const { input, audio, gfx } = this.services;
    const { finger, keys } = input;
    if (input.justPressed("press") && !this.tags.some(({ grip }) => grip === this.hands.hovered || grip === this.hands.under)) this.drag = { ...finger, seconds: 0, across: 0 };
    const step = (yaw: number, tilt: number) => {
      this.turned.yaw += yaw;
      this.turned.tilt = clamp(this.turned.tilt + tilt, -0.9, 0.9);
    };
    const by = (one: string, other: string) => Number(keys.has(one)) - Number(keys.has(other));
    step(by("ArrowRight", "ArrowLeft") * dt * 2.4, by("ArrowDown", "ArrowUp") * dt * 1.6);
    const { drag } = this;
    if (!drag) return;
    drag.seconds += dt;
    const [x, y] = [finger.x - drag.x, finger.y - drag.y];
    drag.across += Math.hypot(x, y);
    [drag.x, drag.y] = [finger.x, finger.y];
    step(x * TURNS, -y * TURNS * 0.4);
    if (input.held.has("press")) return;
    this.drag = null;
    if (drag.seconds > TAP.seconds || drag.across > TAP.across || this.trickFor !== null) return;
    audio.squeak(1.2);
    if (!gfx.reducedMotion) this.trickFor = 0;
  }

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { services, layout, mesh, cardGroup, eyes } = this;
    const { gfx, talk, save, input, audio } = services;
    this.age += dt;
    if (this.goingFor !== null) this.goingFor += dt;
    const isStill = gfx.reducedMotion;
    const share = (seconds: number, of: number) => (isStill ? Number(seconds > 0) : smoothstep(0, 1, seconds / of));
    const isReady = this.face !== null && this.age > SECONDS.looksAtIt && this.goingFor === null;
    if (isReady && this.shownFor === 0) audio.scrape();
    this.shownFor = clamp(this.shownFor + (isReady ? dt : this.goingFor === null ? 0 : -dt * 2), 0, SECONDS.card);
    const shown = share(this.shownFor, SECONDS.card);
    if (this.goingFor === null && this.age > SECONDS.comes) this.turnIt(dt);

    // Lower and smaller while somebody speaks, so that their words are over it.
    this.speech = approach(this.speech, save.data.cueCard && talk.busy ? cueCardLayout(input.size.width, input.size.height, "above").takes : 0, 6, dt);
    const high = 2 * Math.tan(THREE.MathUtils.degToRad(this.fov() / 2)) * ARM;
    const metre = high * (1 - this.speech);
    const lifted = (metre - high) / 2;
    const place = (object: THREE.Object3D, x: number, y: number, z: number) => object.position.set(x, y, z).applyQuaternion(eyes.quaternion).add(eyes.position);

    const { card, ware: beside } = layout;
    cardGroup.visible = shown > 0;
    cardGroup.scale.setScalar(card.width * metre);
    place(cardGroup, card.x * metre, card.y * metre + lifted - (1 - shown) * high * 1.2, -ARM);
    cardGroup.quaternion.copy(eyes.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), (1 - shown) * -0.2));
    for (const { grip, label } of this.tags) {
      grip.enabled = shown === 1 && this.goingFor === null;
      grip.radius = clamp((label.mesh.geometry.parameters.width / 2) * cardGroup.scale.x, 0.02, 0.16);
      const isUnder = this.hands.hovered === grip;
      label.mesh.material.emissiveIntensity = approach(label.mesh.material.emissiveIntensity, isUnder ? 0.62 : 0.4, 12, dt);
    }

    if (this.trickFor !== null && (this.trickFor += dt) >= SECONDS.trick) this.trickFor = null;
    const pose = trickAt(this.ware.id, this.trickFor === null ? null : this.trickFor / SECONDS.trick);
    // First big and in the middle, and then beside its card.
    const size = THREE.MathUtils.lerp(Math.min(0.62, gfx.camera.aspect * 0.86), beside.size, shown) * metre;
    const scale = size / WARE_SIZE;
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.16 + (layout.shape === "tall" ? LOOKS_DOWN * shown : 0) + this.turned.tilt + pose.tilt, this.turned.yaw + pose.turn + LOOKS_AT_YOU * Number(layout.shape === "wide") * shown + (isStill ? 0 : Math.sin(this.age * 0.8) * 0.12), pose.lean));
    const middle = new THREE.Vector3(0, WARE_SIZE / 2, 0).multiplyScalar(scale).applyQuaternion(turn);
    const inHand = new THREE.Object3D();
    place(inHand, beside.x * shown * metre - middle.x, (beside.y * shown + pose.up) * metre + lifted - middle.y, -ARM - 0.02 - middle.z);
    inHand.quaternion.copy(eyes.quaternion).multiply(turn);
    inHand.scale.set(scale * pose.wide, scale * pose.tall, scale * pose.wide);
    inHand.updateMatrix();
    const away = this.goingFor === null ? 1 - share(this.age, SECONDS.comes) : share(this.goingFor, SECONDS.goes);
    const [from, to] = [inHand, new THREE.Object3D()];
    to.applyMatrix4(this.home());
    mesh.position.lerpVectors(from.position, to.position, away).y += Math.sin(away * Math.PI) * 0.12;
    mesh.quaternion.slerpQuaternions(from.quaternion, to.quaternion, away);
    mesh.scale.lerpVectors(from.scale, to.scale, away);
    gfx.looksAt = { as: "held", on: this, distance: ARM };
  }

  dispose(): void {
    this.isDisposed = true;
    this.mesh.scale.setScalar(1);
    this.cardGroup.removeFromParent();
    this.face?.geometry.dispose();
    this.face?.material.map?.dispose();
    this.face?.material.dispose();
    for (const { label, grip, button } of this.tags) {
      this.hands.remove(grip);
      label.dispose();
      button.remove();
    }
    if (this.tags.length) this.hands.breathing = [];
    this.spoken?.remove();
  }
}

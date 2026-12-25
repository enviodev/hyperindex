import * as THREE from "three";
import { cardAbout } from "../cards/card-about.ts";
import type { CardPage } from "../cards/card-page.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { Aloud, BeforeEyes, type Holding, type Spot } from "../toys/before-eyes.ts";
import { PaperTags, type TagPlace } from "../toys/paper-tags.ts";
import { IN_HAND } from "../toys/toy-in-hand.ts";
import type { Ware } from "./street-shops.ts";
import { WARE_SIZE } from "./street-models.ts";

export const SECONDS = { comes: 0.65, goes: 0.7, trick: 1.5 };
/** Radians for the way across the picture. */
const TURNS = 4;
const TAP = { seconds: 0.35, across: 0.03 };
interface Layout {
  ware: Spot & { size: number };
  /** Back into its window, and its card. */
  tags: readonly [TagPlace, TagPlace];
}
/** In heights of the picture, from its middle. */
export function layoutFor(aspect: number): Layout {
  if (aspect < 0.8) {
    const wide = Math.min(aspect * 0.94, 0.62);
    return { ware: { x: 0, y: 0.09, size: Math.min(0.62, aspect * 0.86) }, tags: [{ x: 0, y: -0.345, width: wide * 0.94, height: 0.075, letters: 0.042 }, { x: 0, y: -0.432, width: wide * 0.7, height: 0.072, letters: 0.038 }] };
  }
  const each = Math.min(0.42, (aspect * 0.94) / 2 - 0.02);
  const at = (side: number): TagPlace => ({ x: side * (each / 2 + 0.012), y: -0.415, width: each, height: 0.088, letters: 0.05 });
  return { ware: { x: 0, y: 0.075, size: 0.64 }, tags: [at(-1), at(1)] };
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
  private readonly holding: Holding;
  private readonly mesh: THREE.Mesh;
  private readonly home: () => THREE.Matrix4;
  private readonly before: BeforeEyes;
  private readonly layout: Layout;
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly isStill: boolean;
  /** Its pictures are fetched while the ware is looked at, so that nobody waits for them. */
  private nextCard: CardPage | null;
  private openCard: CardPage | null = null;
  private age = 0;
  /** Since it was sent home. */
  private goingFor: number | null = null;
  private trickFor: number | null = null;
  private readonly turned = { yaw: 0, tilt: 0 };
  private drag: { x: number; y: number; seconds: number; across: number } | null = null;

  constructor({ ware, holding, mesh, home }: { ware: Ware; holding: Holding; mesh: THREE.Mesh; home: () => THREE.Matrix4 }) {
    [this.ware, this.holding, this.mesh, this.home] = [ware, holding, mesh, home];
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.layout = layoutFor(this.before.aspect);
    this.nextCard = cardAbout(ware.id, holding);
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: ware.name });
    const [first, second] = this.layout.tags;
    this.tags.hang([{ text: WAYS_BACK.close, at: first, isFirst: true, press: () => this.putBack() }, { text: IN_HAND.card, at: second, press: () => void this.showCard() }]);
    this.aloud.say(`${ware.name}. ${ware.looks}`);
    holding.audio.pop(1.1);
  }
  private async showCard(): Promise<void> {
    if (this.openCard || this.goingFor !== null) return;
    const { ware, holding } = this;
    this.openCard = this.nextCard ?? cardAbout(ware.id, holding);
    this.nextCard = null;
    await this.openCard.open();
    this.openCard = null;
    // What was pressed on the card isn't for what is behind it.
    holding.input.releaseAll();
  }
  /** Back into its window. Again before it is there does no harm. */
  putBack(): void {
    if (this.goingFor !== null) return;
    this.goingFor = 0;
    this.holding.audio.scrape();
  }
  get isHome(): boolean {
    return this.goingFor !== null && this.goingFor >= SECONDS.goes;
  }

  /** The pointer turns it, wherever that is but on a tag. A tap on it makes it do what it does. */
  private turnIt(dt: number): void {
    const { input, audio } = this.holding;
    const { finger, keys } = input;
    if (input.justPressed("press") && !this.tags.isUnderPointer) this.drag = { ...finger, seconds: 0, across: 0 };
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
    if (!this.isStill) this.trickFor = 0;
  }

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { before, layout: { ware }, mesh, isStill, openCard } = this;
    before.update();
    this.age += dt;
    if (this.goingFor !== null) this.goingFor += dt;
    if (openCard === null) {
      this.tags.update(dt);
      if (this.goingFor === null && this.age > SECONDS.comes) this.turnIt(dt);
    }
    if (this.trickFor !== null && (this.trickFor += dt) >= SECONDS.trick) this.trickFor = null;
    const pose = trickAt(this.ware.id, this.trickFor === null ? null : this.trickFor / SECONDS.trick);
    const scale = ware.size / WARE_SIZE;
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.16 + this.turned.tilt + pose.tilt, this.turned.yaw + pose.turn + (isStill ? 0 : Math.sin(this.age * 0.8) * 0.12), pose.lean));
    const middle = new THREE.Vector3(0, WARE_SIZE / 2, 0).multiplyScalar(scale).applyQuaternion(turn);
    const inHand = new THREE.Matrix4().compose(new THREE.Vector3(ware.x, ware.y + pose.up, -0.03).sub(middle), turn, new THREE.Vector3(pose.wide, pose.tall, pose.wide).multiplyScalar(scale)).premultiply(before.group.matrix);
    const share = (seconds: number, of: number) => (isStill ? Number(seconds > 0) : smoothstep(0, 1, seconds / of));
    const away = this.goingFor === null ? 1 - share(this.age, SECONDS.comes) : share(this.goingFor, SECONDS.goes);
    const [from, to] = [new THREE.Object3D(), new THREE.Object3D()];
    from.applyMatrix4(inHand);
    to.applyMatrix4(this.home());
    mesh.position.lerpVectors(from.position, to.position, away).y += Math.sin(away * Math.PI) * 0.12;
    mesh.quaternion.slerpQuaternions(from.quaternion, to.quaternion, away);
    mesh.scale.lerpVectors(from.scale, to.scale, away);
  }

  dispose(): void {
    this.mesh.scale.setScalar(1);
    this.openCard?.remove();
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}

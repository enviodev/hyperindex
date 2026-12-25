import * as THREE from "three";
import type { CardShape } from "../collapse/draw-card.ts";
import { clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture } from "../engine/text.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { sharePicture } from "../together/sharing.ts";
import { litByHalls } from "../world/hall-light.ts";
import { readable } from "../world/toys.ts";
import { board, PAINT, put, scrap, Workbench } from "../world/workshop.ts";
import { Aloud, BeforeEyes, type Holding, type Spot } from "./before-eyes.ts";
import { facing, type Feel, FEELS, Squeeze, Turning } from "./feel.ts";
import type { Mask } from "./masks.ts";
import { type PaperTag, PaperTags, type TagPlace } from "./paper-tags.ts";
import { postOnX, sentenceAbout } from "./post.ts";
import { type ShownCard, showThisCard } from "./show-card.ts";
import { TOY_SIZE, type ToyModel } from "./toy-model.ts";
import type { Toy } from "./toys.ts";

/** What is written on the tags. */
export const IN_HAND = { turn: "Turn it round", back: "Turn it back", card: "Its card", keep: "Keep it", keepMask: "Hang it up" } as const;

const SECONDS = { comes: 0.7, goes: 0.6, card: 0.6, wriggles: 0.8 };
/** After the secret has been found, for whoever wants to look at it for a moment. */
const CARD_AFTER = 1.8;
/** Nobody has touched it for this long: it looks round by itself, once, as far as this. */
const PEEKS = { after: 6, lasts: 1.6, far: 1.1 };
const TAP = { seconds: 0.35, across: 0.025 };
/** Heights of the picture that a sock has to be rubbed before it can't help it, and that a comb goes for one stroke. */
const TICKLES_AT = 0.42;
const STROKE = 0.3;
/** Between two teeth of the comb. */
const TOOTH = 0.018;
const KEYS = { turn: 2.6, tilt: 1.9 };

export interface HandLayout {
  shape: CardShape;
  /** `size` is of a toy as high as `TOY_SIZE`, and `room` how far one may reach from there. */
  alone: Spot & { size: number; room: number };
  beside: Spot & { size: number; room: number };
  card: Spot & { width: number };
  tagsAlone: readonly TagPlace[];
  tagsBeside: readonly TagPlace[];
}
/** In heights of the picture, from its middle. */
export function handLayout(aspect: number): HandLayout {
  if (aspect < 0.8) {
    const wide = Math.min(aspect * 0.94, 0.62);
    // 1.52 times as high as it is wide: `CARD_SIZES.tall`.
    const width = Math.min(wide, 0.42);
    const row = (y: number): TagPlace[] => [
      { x: 0, y, width: wide * 0.94, height: 0.075, letters: 0.042 },
      { x: -wide * 0.245, y: y - 0.082, width: wide * 0.47, height: 0.066, letters: 0.032 },
      { x: wide * 0.245, y: y - 0.082, width: wide * 0.47, height: 0.066, letters: 0.032 },
    ];
    return {
      shape: "tall", alone: { x: 0, y: 0.08, size: Math.min(0.52, aspect * 0.92), room: aspect * 0.55 }, beside: { x: 0, y: 0.408, size: 0.17, room: 0.095 }, card: { x: 0, y: 0, width },
      tagsAlone: [...row(-0.345), { x: 0, y: -0.26, width: wide * 0.62, height: 0.066, letters: 0.032 }], tagsBeside: row(-0.375),
    };
  }
  const width = Math.min(aspect * 0.6, 1.24);
  const right = aspect / 2 - 0.03 - width / 2;
  const left = -aspect / 2 + (aspect - width - 0.03) / 2;
  const each = Math.min(0.42, (aspect * 0.94) / 3 - 0.02);
  return {
    shape: "wide", alone: { x: 0, y: 0.085, size: 0.66, room: 0.44 }, beside: { x: left, y: 0.04, size: Math.min((aspect - width) * 0.9, 0.5), room: (aspect - width) * 0.55 }, card: { x: right, y: 0.09, width },
    tagsAlone: [
      { x: 0, y: -0.415, width: each, height: 0.088, letters: 0.05 }, { x: -each - 0.02, y: -0.415, width: each * 0.84, height: 0.074, letters: 0.044 }, { x: each + 0.02, y: -0.415, width: each * 0.84, height: 0.074, letters: 0.044 },
      { x: 0, y: -0.322, width: each * 0.9, height: 0.074, letters: 0.042 },
    ],
    tagsBeside: [-0.34, 0.01, 0.345].map((x, i) => ({ x: right + x * width, y: -0.33, width: width * 0.32, height: i ? 0.074 : 0.084, letters: i ? 0.034 : 0.044 })),
  };
}

/** Held up to be looked at, turned, squeezed and tapped, with its secret and its card. It has been found from the moment it is taken: nothing in here can lose it. */
export class ToyInHand {
  private readonly holding: Holding;
  private readonly toy: Toy | Mask;
  private readonly model: ToyModel;
  private readonly home: () => THREE.Matrix4;
  private readonly alsoDo: { text: string; press(): void } | null;
  private readonly before: BeforeEyes;
  private readonly layout: HandLayout;
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly feel: Feel;
  private readonly turning: Turning;
  private readonly squeeze = new Squeeze();
  private readonly isStill: boolean;
  /** Where its middle is, in its own space. */
  private readonly middle: THREE.Vector3;
  private readonly reach: number;
  private age = 0;
  private goingFor: number | null = null;
  private untouched = 0;
  private wasTurnedByKey = false;
  private hasPeeked = false;
  private hasLanded = false;
  private isTurnedRound = false;
  private drag: { at: Spot; seconds: number; across: number; isOnIt: boolean } | null = null;
  private secretFor: number | null = null;
  private rubbed = 0;
  private laughsFor: number | null = null;
  private laughed = 0;
  private stroked = 0;
  private teeth = 0;
  private leans = 0;
  private clicked = 0;
  private comb: THREE.Group | null = null;
  private shown: ShownCard | null = null;
  private drawing: Promise<void> | null = null;
  private wantsCard = false;
  private file: File | null = null;
  private paper: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
  private outFor = 0;
  private isDisposed = false;

  /** Whoever loaded `model` frees it, once this is disposed of. `home` is where it lies, in the space of the scene: it hops out of there, and goes back there or wherever that is by then. */
  constructor({ holding, toy, model, home, alsoDo }: { holding: Holding; toy: Toy | Mask; model: ToyModel; home: () => THREE.Matrix4; /** What can be done with this one, such as putting it on. */ alsoDo?: { text: string; press(): void } }) {
    [this.holding, this.toy, this.model, this.home, this.alsoDo] = [holding, toy, model, home, alsoDo ?? null];
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.layout = handLayout(this.before.aspect);
    this.feel = FEELS[toy.id];
    this.turning = new Turning(this.feel, this.isStill);
    const box = new THREE.Box3().setFromObject(model.group);
    // It may be somewhere already.
    model.group.updateWorldMatrix(true, true);
    box.applyMatrix4(model.group.matrixWorld.clone().invert());
    this.middle = box.getCenter(new THREE.Vector3());
    this.reach = box.getSize(new THREE.Vector3()).length() / 2;
    this.before.group.add(model.group);
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: toy.name });
    this.hangTags();
    this.aloud.say(`${toy.name}. ${toy.looks}`);
    if (this.isHeavy) holding.audio.creak(0.7);
    else holding.audio.pop(this.feel.madeOf === "felt" ? 0.85 : 1.1);
    if (model.stroke) void this.fetchComb();
    this.pose();
  }
  private get isHeavy(): boolean {
    return this.feel.kilograms > 5;
  }
  private get isMask(): boolean {
    return !("secret" in this.toy);
  }

  // ---- Its tags ----

  private hangTags(): void {
    const { layout, alsoDo, shown } = this;
    const keep = { text: this.isMask ? IN_HAND.keepMask : IN_HAND.keep, press: () => this.putAway() };
    if (!this.wantsCard || !shown) {
      const [first, left, right, over] = layout.tagsAlone as [TagPlace, TagPlace, TagPlace, TagPlace];
      this.tags.hang([
        { ...keep, at: first, isFirst: true },
        { text: this.isTurnedRound ? IN_HAND.back : IN_HAND.turn, at: left, press: () => this.turnRound() },
        { text: IN_HAND.card, at: right, press: () => this.askForCard() },
        ...(alsoDo ? [{ ...alsoDo, at: over }] : []),
      ]);
      return;
    }
    const link = shown.whoIsThisAbout;
    const [first, second, third] = layout.tagsBeside as [TagPlace, TagPlace, TagPlace];
    const tags: PaperTag[] = [{ ...keep, at: first, isFirst: true }, { text: WAYS_BACK.show, at: second, press: () => this.show() }];
    if (link) tags.push({ text: `Who is this about? ${new URL(link.href).hostname.replace(/^www\./, "")}`, at: third, link, press: () => void window.open(link.href, "_blank", "noopener,noreferrer") });
    else if (alsoDo) tags.push({ ...alsoDo, at: third });
    this.tags.hang(tags);
  }
  private turnRound(): void {
    this.isTurnedRound = !this.isTurnedRound;
    const side = this.isTurnedRound ? facing("secret" in this.toy ? this.toy.secret.faces : [0, 0, -1]) : { yaw: 0, tilt: 0 };
    this.turning.turnTo(side.yaw, side.tilt);
    this.untouched = 0;
    if (this.isHeavy) this.holding.audio.creak(1.2);
    else this.brushPast(1.4);
    this.hangTags();
  }
  askForCard(): void {
    this.wantsCard = true;
    this.drawing ??= this.drawTheCard();
    if (this.shown) this.slideOut();
  }
  private async drawTheCard(): Promise<void> {
    const { holding, toy, layout, before } = this;
    const card = await showThisCard(toy, layout.shape, holding.address);
    if (this.isDisposed) return;
    card.picture.toBlob((blob) => blob && (this.file = new File([blob], `probably-nothing-${toy.id}.png`, { type: "image/png" })), "image/png");
    const map = canvasTexture(card.picture);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.3, envMapIntensity: 0.2, color: "#c0c0c0" });
    litByHalls(material);
    readable(material);
    this.paper = new THREE.Mesh(new THREE.PlaneGeometry(1, card.picture.height / card.picture.width), material);
    this.paper.visible = false;
    before.group.add(this.paper);
    this.shown = card;
    if (this.wantsCard) this.slideOut();
  }
  private slideOut(): void {
    this.holding.audio.scrape();
    this.aloud.say(this.shown!.says);
    this.hangTags();
  }
  /** On a phone, the picture and a sentence for wherever they like. On a computer, a post to change before it is sent. */
  private show(): void {
    const { toy, file, holding: { address, input } } = this;
    const url = new URL(`https://${address}`).href;
    const turn = Math.floor(Math.random() * toy.share.length);
    if (input.usesTouch && file) void sharePicture({ file, url, text: sentenceAbout(toy, turn) });
    else window.open(postOnX(toy, url, turn), "_blank", "noopener,noreferrer");
  }

  // ---- The hand ----

  /** Back to where it lives. Again before it is there does no harm. */
  putAway(): void {
    if (this.goingFor !== null) return;
    this.goingFor = 0;
    this.holding.audio.pop(0.8, 0.7);
  }
  get isGone(): boolean {
    return this.goingFor !== null && this.goingFor >= (this.isStill ? 0 : SECONDS.goes);
  }
  /** Its own noise against a hand. */
  private brushPast(speed: number): void {
    const { audio } = this.holding;
    if (this.isHeavy) audio.roll(0.25, 0.6);
    else audio.impact(this.feel.kilograms, speed, this.feel.madeOf);
  }
  private get spot(): Spot & { size: number } {
    const { alone, beside } = this.layout;
    const t = this.isStill ? Number(this.outFor > 0) : smoothstep(0, 1, this.outFor / SECONDS.card);
    // Some of them have a horn, or a leg that is let down.
    const [from, to] = [alone, beside].map(({ size, room }) => Math.min(size, (room * TOY_SIZE) / this.reach)) as [number, number];
    return { x: alone.x + (beside.x - alone.x) * t, y: alone.y + (beside.y - alone.y) * t, size: from + (to - from) * t };
  }
  private isOnIt({ x, y }: Spot): boolean {
    const { spot } = this;
    return Math.hypot(x - spot.x, y - spot.y) < Math.max(0.045, (this.reach / TOY_SIZE) * spot.size * 0.95);
  }
  private useHand(dt: number): void {
    const { holding: { input }, turning, before } = this;
    const { keys } = input;
    const at = before.pointer;
    const by = (one: string[], other: string[]) => Number(one.some((key) => keys.has(key))) - Number(other.some((key) => keys.has(key)));
    const [aside, upwards] = [by(["ArrowRight", "KeyD"], ["ArrowLeft", "KeyA"]), by(["ArrowUp", "KeyW"], ["ArrowDown", "KeyS"])];
    if (aside || upwards) {
      this.untouched = 0;
      if (!this.isStill) turning.drag((aside * KEYS.turn * dt) / 5, (upwards * KEYS.tilt * dt) / 5, dt);
      else if (!this.wasTurnedByKey) turning.quarter(aside, -upwards);
    }
    this.wasTurnedByKey = Boolean(aside || upwards);
    if (input.justPressed("fast")) this.tap();
    if (input.justPressed("skip")) this.askForCard();
    if (input.justPressed("pause")) this.putAway();
    if (input.justPressed("press") && !this.tags.isUnderPointer) this.drag = { at, seconds: 0, across: 0, isOnIt: this.isOnIt(at) };
    const { drag } = this;
    if (drag) {
      this.untouched = 0;
      const [x, y] = [at.x - drag.at.x, at.y - drag.at.y];
      drag.seconds += dt;
      drag.across += Math.hypot(x, y);
      if (drag.isOnIt && this.model.stroke) this.combIt(drag.at, at);
      else {
        turning.drag(x, y, dt);
        if (drag.isOnIt || this.isOnIt(at)) this.rub(Math.hypot(x, y));
      }
      drag.at = at;
      if (!input.held.has("press")) {
        this.drag = null;
        if (drag.isOnIt && drag.seconds < TAP.seconds && drag.across < TAP.across && !input.wasInterrupted) this.tap();
      }
    }
    turning.update(dt, this.drag !== null);
    // One soft noise for every eighth of the way round.
    const eighth = Math.round(turning.yaw / (Math.PI / 4));
    if (eighth !== this.clicked && Math.abs(turning.speed) > 0.6) this.brushPast(clamp(Math.abs(turning.speed) * 0.18, 0.4, 1.8));
    this.clicked = eighth;
  }
  private tap(): void {
    const { model, holding: { audio, gfx }, feel, squeeze } = this;
    this.untouched = 0;
    model.trick?.();
    if (this.isHeavy) {
      audio.stomp(0.7);
      gfx.dip(0.5);
      this.tags.hop();
      return;
    }
    if (!this.isStill) squeeze.kick(feel.soft * 22);
    audio.impact(feel.kilograms, 3, feel.madeOf);
    if (this.toy.id === "sock") this.laugh();
  }

  // ---- What only one of them does ----

  private rub(across: number): void {
    if (this.toy.id !== "sock") return;
    this.rubbed += across;
    if (this.rubbed > TICKLES_AT && this.laughsFor === null) this.laugh();
  }
  /** It can't help it. More each time, and then it needs a breath. */
  private laugh(): void {
    if (this.laughsFor !== null) return;
    this.rubbed = 0;
    this.laughsFor = 0;
    const { audio } = this.holding;
    const giggles = 3 + (this.laughed++ % 3) * 2;
    for (let i = 0; i < giggles; i++) setTimeout(() => !this.isDisposed && audio.squeak(1.45 + (i % 2) * 0.28 + i * 0.05, 0.5 + 0.4 * (i / giggles)), i * 105);
  }
  private async fetchComb(): Promise<void> {
    const bench = new Workbench("comb").add("gloss", put(board(0.105, 0.022, 0.011, 0.005), 0, 0.022, 0), PAINT.teal);
    // A bathroom comb. Two teeth are gone.
    for (let i = 0; i < 11; i++) if (i !== 3 && i !== 8) bench.add("gloss", put(board(0.0052, 0.036, 0.007, 0.002), -0.046 + i * 0.0092, -0.004, 0), PAINT.teal);
    const comb = await bench.glue();
    if (this.isDisposed) return scrap(comb);
    this.comb = comb;
    this.before.group.add(comb);
  }
  /** From there to there on the picture, through its hair. In small steps, so that a quick hand doesn't jump over any of it. */
  private combIt(from: Spot, to: Spot): void {
    const { model, holding: { audio }, spot } = this;
    const across = Math.hypot(to.x - from.x, to.y - from.y);
    if (across < 1e-5) return;
    model.group.updateMatrixWorld();
    const [origin, end] = [from, to].map(({ x, y }) => model.group.worldToLocal(this.before.group.localToWorld(new THREE.Vector3(x, y, 0)))) as [THREE.Vector3, THREE.Vector3];
    const steps = Math.ceil(across / 0.02);
    const by = end.sub(origin).divideScalar(steps);
    const towards = model.group.worldToLocal(this.before.group.localToWorld(new THREE.Vector3(from.x, from.y, 1))).sub(model.group.worldToLocal(this.before.group.localToWorld(new THREE.Vector3(from.x, from.y, 0)))).normalize();
    // A comb goes in as deep as the hair is, so it is pushed along at three depths.
    for (let i = 0; i < steps; i++) for (const deep of [0.02, 0.06, 0.1]) model.stroke!(origin.clone().addScaledVector(by, i).addScaledVector(towards, deep), by);
    this.teeth += across;
    for (; this.teeth > TOOTH; this.teeth -= TOOTH) if (Math.random() < 0.7) audio.ratchet(0.25 + Math.random() * 0.35);
    // She likes it, and leans into it.
    this.leans = clamp((to.x - spot.x) * 1.1, -0.2, 0.2);
    this.stroked += across;
    if (this.stroked < STROKE) return;
    this.stroked = 0;
    audio.humThroughWall(0.5, 1.5);
    model.trick?.();
  }

  // ---- Every frame ----

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { before, isStill, feel } = this;
    before.update();
    this.age += dt;
    this.untouched += dt;
    if (this.goingFor !== null) this.goingFor += dt;
    const isHere = this.age > (isStill ? 0 : SECONDS.comes) && this.goingFor === null;
    if (isHere && !this.hasLanded) this.land();
    this.tags.update(dt);
    if (isHere) this.useHand(dt);
    this.lookRound();
    if (isHere) this.noticeSecret(dt);
    if (this.laughsFor !== null) {
      this.laughsFor += dt;
      if (!isStill && this.drag === null) this.squeeze.kick(Math.sin(this.laughsFor * 58) * 0.9);
      if (this.laughsFor > SECONDS.wriggles + 0.5) this.laughsFor = null;
    }
    const isSqueezed = this.drag?.isOnIt === true && !this.model.stroke;
    if (!isStill) this.squeeze.update(dt, isSqueezed ? feel.soft : 0);
    this.leans *= Math.exp(-dt * (this.drag ? 0.5 : 4));
    this.outFor = clamp(this.outFor + (this.shown && this.wantsCard && isHere ? dt : this.goingFor === null ? 0 : -dt * 3), 0, SECONDS.card);
    this.model.update?.(dt);
    this.pose();
  }
  private land(): void {
    this.hasLanded = true;
    this.drawing ??= this.drawTheCard();
    const { audio, gfx } = this.holding;
    if (!this.isHeavy) return void (this.isStill || this.squeeze.kick(this.feel.soft * 14));
    // It came up a little too easily, and then it is as heavy as it is.
    audio.stomp(1, 0.9);
    gfx.dip(1);
    this.tags.hop();
  }
  private lookRound(): void {
    if (this.hasPeeked || this.isStill || this.secretFor !== null || this.wantsCard || this.untouched < PEEKS.after) return;
    if (this.untouched > PEEKS.after + PEEKS.lasts) {
      this.hasPeeked = true;
      this.turning.turnTo(0, 0);
    } else if (!this.isTurnedRound) this.turning.turnTo(PEEKS.far, 0);
  }
  private noticeSecret(dt: number): void {
    const { toy } = this;
    if (this.secretFor !== null) {
      const before = this.secretFor;
      this.secretFor += dt;
      if (before < CARD_AFTER && this.secretFor >= CARD_AFTER && !this.wantsCard) this.askForCard();
      return;
    }
    if (!("secret" in toy) || !this.turning.hasShown(toy.secret.faces, dt)) return;
    this.secretFor = 0;
    this.holding.audio.bell(0.6);
    this.aloud.say(toy.secret.says);
  }

  private pose(): void {
    const { model: { group }, spot, turning, squeeze, isStill, before, layout, paper } = this;
    const scale = spot.size / TOY_SIZE;
    const laugh = this.laughsFor !== null && !isStill ? Math.sin(this.laughsFor * 40) * 0.16 * Math.max(0, 1 - this.laughsFor / SECONDS.wriggles) : 0;
    const swing = isStill ? 0 : clamp(-turning.speed * (0.02 + this.feel.soft * 0.12), -0.3, 0.3);
    const breath = isStill || this.isHeavy ? 0 : Math.sin(this.age * 1.7);
    // Never quite straight at them, so that it is a thing and not a picture of one.
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, breath * 0.05 - (this.outFor > 0 ? 0.15 : 0), laugh + swing * 0.35 - this.leans + breath * 0.012)).multiply(turning.turn);
    const size = new THREE.Vector3(1 + squeeze.in * 0.55, 1 - squeeze.in, 1 + squeeze.in * 0.55).multiplyScalar(scale);
    // What is heavy hangs low, and sinks a bit more as one looks.
    const low = this.isHeavy ? 0.09 * (isStill ? 1 : smoothstep(0, 0.12, this.age - SECONDS.comes)) * (1 - this.outFor / SECONDS.card) : 0;
    const at = new THREE.Vector3(spot.x, spot.y - low + breath * 0.004 + (laugh ? Math.abs(laugh) * 0.08 : 0), 0).sub(this.middle.clone().multiply(size).applyQuaternion(turn));
    const away = this.goingFor === null ? 1 - this.along(this.age, SECONDS.comes) : this.along(this.goingFor, SECONDS.goes);
    if (away > 0) {
      const [from, faced, was] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
      before.fromScene(this.home()).decompose(from, faced, was);
      at.lerp(from, away).y += Math.sin(away * Math.PI) * (this.isHeavy ? 0.02 : 0.1);
      turn.slerp(faced, away);
      size.lerp(was, away);
    }
    group.position.copy(at);
    group.quaternion.copy(turn);
    group.scale.copy(size);
    if (this.comb) {
      const { pointer } = before;
      const isOver = this.drag?.isOnIt ?? (this.isOnIt(pointer) && !this.holding.input.byTouch && !this.tags.isUnderPointer);
      const rest = { x: Math.min(spot.x + spot.size * 0.62, before.aspect / 2 - spot.size * 0.12), y: spot.y - spot.size * 0.34 };
      const goal = isOver ? pointer : rest;
      const share = this.drag ? 1 : 0.35;
      const comb = this.comb;
      comb.visible = away === 0;
      comb.scale.setScalar(scale * 0.5);
      comb.position.lerp(new THREE.Vector3(goal.x, goal.y, isOver ? 0.24 : 0.02), share);
      comb.rotation.set(0.35, 0, isOver ? -this.leans * 1.5 : 0.5);
    }
    if (!paper || !this.shown) return;
    const out = isStill ? Number(this.outFor > 0) : smoothstep(0, 1, this.outFor / SECONDS.card);
    paper.visible = out > 0;
    // Out from behind the toy.
    paper.position.set(layout.beside.x + (layout.card.x - layout.beside.x) * out, layout.beside.y + (layout.card.y - layout.beside.y) * out, -0.06 + 0.06 * out);
    paper.scale.setScalar(layout.card.width * (0.35 + 0.65 * out));
    paper.rotation.z = (1 - out) * 0.5 - 0.008;
  }
  private along(seconds: number, of: number): number {
    return this.isStill ? 1 : smoothstep(0, 1, seconds / of);
  }
  dispose(): void {
    this.isDisposed = true;
    this.model.group.removeFromParent();
    this.model.group.scale.setScalar(1);
    this.paper?.material.map?.dispose();
    this.paper?.material.dispose();
    this.paper?.geometry.dispose();
    if (this.comb) scrap(this.comb);
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}

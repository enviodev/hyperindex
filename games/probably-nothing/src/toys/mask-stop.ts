import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import { canvasTexture, FONTS } from "../engine/text.ts";
import { sharePicture } from "../together/sharing.ts";
import { litByHalls } from "../world/hall-light.ts";
import { line } from "../world/line.ts";
import { readable } from "../world/toys.ts";
import { Label, scrapWithPictures } from "../world/workshop.ts";
import { Aloud, BeforeEyes, type Holding } from "./before-eyes.ts";
import { BigBeads, type Part } from "./big-beads.ts";
import { photoOf, takePicture } from "./mask-photo.ts";
import { type Mask, type MaskId, maskOf, MASKS } from "./masks.ts";
import { Mirror } from "./mirror.ts";
import { type BoardSize, makeBoard } from "./mirror-models.ts";
import type { FoldedNote } from "../collapse/note.ts";
import { noteAbout } from "./note-about.ts";
import { type PaperTag, PaperTags, type TagPlace } from "./paper-tags.ts";
import { postOnX, sentenceAbout } from "./post.ts";
import { AT_THE_STOP, inTheMirror, nowYouAre } from "./stop-words.ts";
import { loadToy, type ToyModel } from "./toy-model.ts";

/** In metres. `pegs` are in the order of the hooks, from the middle of the board. */
export interface StopLayout extends BoardSize {
  pegs: readonly { x: number; y: number }[];
  /** Of a mask on its hook. */
  masks: number;
  sign: { y: number; width: number; height: number };
}
/** Round the mirror, or over it where the picture is upright. */
export function stopLayout(isTall: boolean, count: number): StopLayout {
  if (isTall) {
    const across = 4;
    return {
      width: 1.76, height: 2.42, mirror: { width: 1.36, height: 1.08, up: -0.4 }, masks: 1.9, sign: { y: -1.09, width: 1.1, height: 0.15 },
      pegs: Array.from({ length: count }, (_, i) => ({ x: ((i % across) - (across - 1) / 2) * 0.42, y: 1.05 - Math.floor(i / across) * 0.44 })),
    };
  }
  return {
    width: 3.36, height: 1.62, mirror: { width: 1.44, height: 1.15, up: 0.105 }, masks: 1.9, sign: { y: -0.665, width: 1.3, height: 0.17 },
    pegs: Array.from({ length: count }, (_, i) => ({ x: [-1.43, -1.02, 1.02, 1.43][i % 4]!, y: 0.56 - Math.floor(i / 4) * 0.68 })),
  };
}
/** Metres above the floor that its lowest edge is, and that somebody's eyes should be in front of it. In front of a wagon nothing lower is seen. */
const STANDS = { up: 0.98, before: 2.55 };
export const STOPS_BEFORE = STANDS.before;
/** In heights of the picture. */
const BEHIND_CARDS = 0.14;
const SECONDS = { /** In a hall whoever has picked one and does nothing else goes on by itself. */ goesOnAfter: 6, flies: 0.42, opens: 1.5, comes: 0.45, photo: 0.4 };
/** On its hook nobody is in it. */
const FLAT = 0.6;
/** Pixels: a finger is wide. */
const NEAR_ENOUGH = 26;

interface Hook {
  mask: Mask;
  model: ToyModel;
  button: HTMLButtonElement;
  hangs: THREE.Matrix4;
  /** 0 on its hook, 1 on you, and which of the two it is on its way to. */
  gone: number;
  isTaken: boolean;
  nudge: number;
}

/** The corner where the ride stops until somebody has a face on. In a hall it stands across the line; anywhere else it is held up before the eyes. It is the same board. */
export class MaskStop {
  /** Stands on the floor of a hall, and faces +z. */
  readonly group = new THREE.Group();
  /** As soon as another one is put on. */
  onWear: ((id: MaskId) => void) | null = null;
  /** Somebody has a face, and wants to go on. In a hall the board swings out of the way by itself. */
  onGoOn: (() => void) | null = null;
  worn: MaskId | null = null;
  readonly mirror: Mirror;
  private readonly holding: Holding;
  private readonly layout: StopLayout;
  private readonly hooks: readonly Hook[];
  /** The board and all that hangs on it. */
  private readonly board = new THREE.Group();
  private readonly models: THREE.Object3D;
  private readonly sign: Label;
  private readonly before: BeforeEyes;
  private readonly isInHand: boolean;
  private readonly isStill: boolean;
  private readonly tags: PaperTags;
  private readonly buttons = document.createElement("div");
  private readonly aloud = new Aloud();
  private readonly beads: BigBeads;
  private isWatched = false;
  private shown = 0;
  private opened: number | null = null;
  private pressing: Hook | "mirror" | null = null;
  private focused: Hook | null = null;
  private pointed: Hook | null = null;
  private written = "";
  private card: FoldedNote | null = null;
  private isFetchingCard = false;
  /** Seconds since anything was touched, with a mask on. */
  private untouched = 0;
  private photo: { paper: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>; file: File | null; age: number; mask: Mask } | null = null;
  private wantsPhoto = false;
  /** Somebody came with one on, and hasn't picked another yet: they may want to look round. */
  private wasWorn: boolean;
  private isDisposed = false;

  static async load({ holding, worn = null, isInHand = false }: { holding: Holding; /** What somebody has on already. */ worn?: MaskId | null; isInHand?: boolean }): Promise<MaskStop> {
    const isStill = holding.gfx.reducedMotion;
    const masks = MASKS.filter(({ isOn }) => isOn);
    const layout = stopLayout(holding.gfx.camera.aspect < 1, masks.length);
    const [board, mirror, ...models] = await Promise.all([makeBoard(layout, layout.pegs), Mirror.load(holding.audio, isStill), ...masks.map(({ id }) => loadToy(id, isStill))]);
    return new MaskStop({ holding, layout, isInHand, board, mirror, hooks: masks.map((mask, i) => ({ mask, model: models[i]! })) }, worn);
  }
  private constructor({ holding, layout, isInHand, board, mirror, hooks }: { holding: Holding; layout: StopLayout; isInHand: boolean; board: THREE.Group; mirror: Mirror; hooks: { mask: Mask; model: ToyModel }[] }, worn: MaskId | null) {
    [this.holding, this.layout, this.isInHand, this.models, this.mirror] = [holding, layout, isInHand, board, mirror];
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: AT_THE_STOP.ask });
    this.buttons.setAttribute("role", "group");
    this.buttons.setAttribute("aria-label", AT_THE_STOP.ask);
    this.beads = new BigBeads(holding.gfx.renderer.domElement);
    mirror.onBeads = (seconds) => this.beads.begin(seconds, () => this.mirrorOnPage());
    this.hooks = hooks.map(({ mask, model }, i) => this.hang(mask, model, layout.pegs[i]!));
    mirror.group.position.set(0, layout.mirror.up, -0.012);
    mirror.group.scale.setScalar(layout.mirror.height);
    this.sign = new Label([], layout.sign.width, layout.sign.height, { background: "#fff3cf", ink: "#33271d", border: "#d9a441" }, 0.35);
    this.sign.mesh.position.set(0, layout.sign.y, 0.05);
    this.sign.mesh.rotation.z = -0.012;
    this.write(AT_THE_STOP.ask);
    this.board.add(board, mirror.group, this.sign.mesh);
    if (isInHand) this.before.group.add(this.board);
    else {
      this.board.position.y = STANDS.up + layout.height / 2;
      this.group.add(this.board);
      this.shown = 1;
    }
    this.wasWorn = worn !== null;
    if (worn) this.putOn(worn, true);
    this.pose();
  }
  private hang(mask: Mask, model: ToyModel, { x, y }: { x: number; y: number }): Hook {
    const { masks } = this.layout;
    const box = new THREE.Box3().setFromObject(model.group);
    const hangs = new THREE.Matrix4().compose(new THREE.Vector3(x, y - box.max.y * masks * 0.86, 0.03 - box.min.z * masks * FLAT), new THREE.Quaternion(), new THREE.Vector3(masks, masks, masks * FLAT));
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: nowYouAre(mask), className: "for-screen-readers" });
    const hook: Hook = { mask, model, button, hangs, gone: 0, isTaken: false, nudge: 0 };
    button.setAttribute("aria-pressed", "false");
    button.onclick = () => this.choose(hook);
    button.onkeydown = (event) => void ((event.key === "Enter" || event.key === " ") && event.stopPropagation());
    button.onfocus = () => (this.focused = hook);
    button.onblur = () => (this.focused = this.focused === hook ? null : this.focused);
    this.buttons.append(button);
    this.board.add(model.group);
    return hook;
  }

  /** Out of the way, or put down. */
  get isOver(): boolean {
    return this.opened !== null && this.opened >= 1;
  }
  /** A card or a photograph is held up. */
  get isBusy(): boolean {
    return this.card !== null || this.photo !== null || this.isFetchingCard;
  }
  /** While somebody is busy with something else, such as the settings. */
  hide(isHidden: boolean): void {
    this.before.group.visible = !isHidden;
    this.buttons.hidden = isHidden;
  }
  /** Somebody stands before it now. Until then it is only something at the end of the hall. */
  begin(): void {
    if (this.isWatched) return;
    this.isWatched = true;
    document.body.append(this.buttons);
    this.aloud.say(AT_THE_STOP.aloud);
    this.hangTags();
    if (this.isInHand) this.holding.audio.creak(0.5, 0.6);
  }

  // ---- What can be done ----

  private write(text: string): void {
    if (text === this.written) return;
    this.written = text;
    this.sign.write([{ text, size: this.layout.sign.height * 760, font: FONTS.hand, weight: 400 }]);
  }
  private hangTags(): void {
    const [first, left, right] = tagPlaces(this.before.aspect);
    if (this.photo) {
      const { mask, file } = this.photo;
      this.tags.hang([
        { text: AT_THE_STOP.show, at: first, isFirst: true, press: () => this.show(mask, file) },
        { text: AT_THE_STOP.keep, at: left, press: () => void (file && sharePicture({ file, url: this.holding.linkTo(mask.id), text: sentenceAbout(mask, 0) })) },
        { text: AT_THE_STOP.back, at: right, press: () => this.putPhotoAway() },
      ]);
      return;
    }
    const goOn = { text: this.isInHand ? AT_THE_STOP.done : AT_THE_STOP.goOn, at: first, isFirst: true, press: () => this.goOn() } satisfies PaperTag;
    if (!this.worn) return this.tags.hang(this.isInHand ? [goOn] : []);
    this.tags.hang([goOn, { text: AT_THE_STOP.card, at: left, press: () => void this.lookAtCard() }, { text: AT_THE_STOP.photo, at: right, press: () => (this.wantsPhoto = true) }]);
  }
  /** On a phone, the picture and a sentence for wherever they like. On a computer, a post to change before it is sent. */
  private show(mask: Mask, file: File | null): void {
    const turn = Math.floor(Math.random() * mask.share.length);
    if (this.holding.input.usesTouch && file) void sharePicture({ file, url: this.holding.linkTo(mask.id), text: sentenceAbout(mask, turn) });
    else window.open(postOnX(mask, this.holding.linkTo(mask.id), turn), "_blank", "noopener,noreferrer");
  }

  private choose(hook: Hook): void {
    if (this.card || this.photo || this.opened !== null) return;
    if (hook.mask.id === this.worn) return this.mirror.trick();
    this.putOn(hook.mask.id, false);
  }
  /** At once if nobody is watching, as when somebody comes back with one on. */
  private putOn(id: MaskId, isAtOnce: boolean): void {
    const { audio } = this.holding;
    const isFirst = this.worn === null;
    this.untouched = 0;
    if (!isAtOnce) this.wasWorn = false;
    this.worn = id;
    this.mirror.bare();
    for (const hook of this.hooks) {
      const isIt = hook.mask.id === id;
      hook.button.setAttribute("aria-pressed", String(isIt));
      // Whoever comes as they are leaves the small mirror where it is.
      const isTaken = isIt && id !== "me";
      if (hook.isTaken && !isTaken) {
        this.board.attach(hook.model.group);
        hook.model.group.rotation.set(0, 0, 0);
      }
      hook.isTaken = isTaken;
      if (isIt && id === "me") hook.model.trick?.();
      if (isIt && (isAtOnce || this.isStill)) hook.gone = Number(isTaken);
    }
    this.write(nowYouAre(maskOf(id)));
    if (isAtOnce || this.isStill || id === "me") this.land(this.hooks.find(({ mask }) => mask.id === id)!, isAtOnce);
    else audio.scrape(0.5);
    if (!isAtOnce) this.aloud.say(`${maskOf(id).name}. ${inTheMirror(maskOf(id))}`);
    this.onWear?.(id);
    if (isFirst && this.isWatched) this.hangTags();
  }
  private land({ mask, model }: Hook, isAtOnce = false): void {
    this.mirror.wear(mask.id, model, isAtOnce);
  }
  private goOn(): void {
    if (this.opened !== null) return;
    this.opened = 0;
    this.tags.hang([]);
    this.buttons.remove();
    if (!this.isInHand) this.holding.audio.creak(SECONDS.opens, 1);
    this.onGoOn?.();
  }
  /** For whoever gets up in the middle of it. */
  putAway(): void {
    this.goOn();
  }

  private async lookAtCard(): Promise<void> {
    if (this.isFetchingCard) return;
    this.isFetchingCard = true;
    const { holding } = this;
    const note = await noteAbout(this.worn!, holding);
    if (this.isDisposed || this.opened !== null) return;
    this.card = note;
    await note.open();
    this.card = null;
    this.isFetchingCard = false;
    this.untouched = 0;
    holding.input.releaseAll();
  }

  private async develop(): Promise<void> {
    const mask = maskOf(this.worn!);
    const { holding: { gfx, audio, address }, layout: { mirror } } = this;
    audio.pop(1.6);
    this.mirror.standStill();
    this.board.updateWorldMatrix(true, true);
    const size = this.board.getWorldScale(new THREE.Vector3()).x;
    const at = this.board.localToWorld(new THREE.Vector3(0, mirror.up, 0));
    const straight = new THREE.Vector3(0, 1, 0).applyQuaternion(this.board.getWorldQuaternion(new THREE.Quaternion()));
    // It isn't on the picture, although it is held before it.
    this.tags.hang([]);
    const picture = takePicture(gfx, { middle: line.toWorld(at.clone()), up: straight, width: mirror.width * size, height: mirror.height * size });
    const paper = await photoOf(mask, picture, address);
    if (this.isDisposed || this.opened !== null) return;
    const map = canvasTexture(paper);
    const material = new THREE.MeshStandardMaterial({ map, roughness: 0.95, emissive: "#fff", emissiveMap: map, emissiveIntensity: 0.3, envMapIntensity: 0.2, color: "#c0c0c0" });
    litByHalls(material);
    readable(material);
    const photo = { paper: new THREE.Mesh(new THREE.PlaneGeometry(1, paper.height / paper.width), material), file: null as File | null, age: 0, mask };
    this.before.group.add(photo.paper);
    this.photo = photo;
    paper.toBlob((blob) => {
      if (blob) photo.file = new File([blob], `probably-nothing-${mask.id}-and-the-duck.png`, { type: "image/png" });
      if (this.photo === photo) this.hangTags();
    }, "image/png");
    audio.scrape();
  }
  private putPhotoAway(): void {
    const { photo } = this;
    if (!photo) return;
    this.photo = null;
    photo.paper.removeFromParent();
    photo.paper.geometry.dispose();
    photo.paper.material.map!.dispose();
    photo.paper.material.dispose();
    if (!this.isDisposed && this.opened === null) this.hangTags();
  }

  // ---- The hand ----

  /** Of a place on the board, in the pixels of the page. */
  private onPage(x: number, y: number): THREE.Vector2 {
    const { gfx: { camera }, input: { size: { width, height } } } = this.holding;
    const point = line.toWorld(this.board.localToWorld(new THREE.Vector3(x, y, 0.05))).project(camera);
    return new THREE.Vector2(((point.x + 1) * width) / 2, ((1 - point.y) * height) / 2);
  }
  private mirrorOnPage(): Part {
    const { width, height, up } = this.layout.mirror;
    const [from, to] = [this.onPage(-width / 2, up + height / 2), this.onPage(width / 2, up - height / 2)];
    return { x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y };
  }

  /** What the pointer is on: the nearest hook, or the mirror. */
  private under(): Hook | "mirror" | null {
    const { holding: { input: { finger, size } }, layout: { pegs, masks } } = this;
    const at = new THREE.Vector2(((finger.x + 1) * size.width) / 2, ((1 - finger.y) * size.height) / 2);
    const { x, y, width, height } = this.mirrorOnPage();
    const between = this.onPage(pegs[1]!.x, 0).x - this.onPage(pegs[0]!.x, 0).x;
    let best: Hook | null = null;
    let least = Math.max(NEAR_ENOUGH, between * 0.52);
    for (const [i, hook] of this.hooks.entries()) {
      const away = this.onPage(pegs[i]!.x, pegs[i]!.y - 0.1 * masks).distanceTo(at);
      if (away < least) [best, least] = [hook, away];
    }
    return best ?? (at.x > x && at.x < x + width && at.y > y && at.y < y + height ? "mirror" : null);
  }
  private useHand(): void {
    const { input, audio } = this.holding;
    const under = this.tags.isUnderPointer ? null : this.under();
    const hook = this.focused ?? (under !== "mirror" && !(input.byTouch && !input.held.has("press")) ? under : null);
    if (hook !== this.pointed) {
      this.pointed = hook;
      if (hook) {
        hook.nudge = 1;
        audio.tock(this.hooks.indexOf(hook), 0.25);
      }
      this.write(hook ? nowYouAre(hook.mask) : this.worn ? nowYouAre(maskOf(this.worn)) : AT_THE_STOP.ask);
    }
    if (input.justPressed("press")) this.pressing = under;
    if (input.justReleased("press") && !input.wasInterrupted && this.pressing !== null && this.pressing === under) {
      if (under === "mirror") this.mirror.trick();
      else if (under) this.choose(under);
    }
    if (!input.held.has("press")) this.pressing = null;
  }

  // ---- Every frame ----

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    const { isStill, holding } = this;
    this.before.update();
    // In a hall it is as far away as it is.
    if (!this.isInHand && !this.card && !this.photo) holding.gfx.looksAt = { as: "held", on: this, distance: STANDS.before };
    this.shown = clamp(this.shown + (isStill ? 1 : dt / SECONDS.comes), 0, 1);
    if (this.opened !== null) this.opened = clamp(this.opened + (isStill ? 1 : dt / (this.isInHand ? SECONDS.comes : SECONDS.opens)), 0, 1);
    if (!this.card && this.isWatched) {
      this.tags.update(dt);
      if (this.opened === null && !this.photo) this.useHand();
      this.goOnByItself(dt);
    }
    for (const hook of this.hooks) {
      const was = hook.gone;
      hook.gone = clamp(hook.gone + ((hook.isTaken ? 1 : -1) * dt) / SECONDS.flies, 0, 1);
      if (hook.isTaken && was < 1 && hook.gone === 1) this.land(hook);
      hook.nudge = Math.max(0, hook.nudge - dt * 1.6);
      if (!hook.isTaken) hook.model.update?.(dt);
    }
    this.mirror.update(dt);
    if (this.photo) this.photo.age += dt;
    this.pose();
    if (this.wantsPhoto) {
      this.wantsPhoto = false;
      void this.develop();
    }
  }
  private goOnByItself(dt: number): void {
    const { worn, isInHand, photo, focused, isFetchingCard, holding: { input } } = this;
    const isWaiting = worn !== null && !isInHand && !photo && !focused && !isFetchingCard && input.held.size === 0 && !this.wasWorn;
    this.untouched = isWaiting ? this.untouched + dt : 0;
    if (this.untouched > SECONDS.goesOnAfter) this.goOn();
  }
  private pose(): void {
    const { board, layout, isInHand, isStill, before, photo } = this;
    const swing = smoothstep(0, 1, this.opened ?? 0);
    if (isInHand) {
      const { aspect } = before;
      const size = Math.min((aspect * 0.97) / layout.width, (aspect < 1 ? 0.72 : 0.78) / layout.height);
      const away = 1 - smoothstep(0, 1, this.shown) + swing;
      // Cards and pictures come before it, so it is held a bit further off, and is as much larger.
      const larger = 1 + BEHIND_CARDS * 2 * Math.tan(THREE.MathUtils.degToRad(this.holding.fov() / 2));
      board.scale.setScalar(size * larger);
      board.position.set(0, ((aspect < 1 ? 0.13 : 0.1) - away * 1.1) * larger, -BEHIND_CARDS);
      board.rotation.z = away * 0.12;
    } else {
      // A gate, with its hinge a bit further from the line than its edge, so that a wagon gets by.
      const half = layout.width / 2;
      const hinge = -half - 0.12;
      const angle = swing * 1.92;
      board.rotation.y = angle;
      board.position.x = hinge + Math.cos(angle) * -hinge - swing * Math.max(0, 1.3 - half);
      board.position.z = Math.sin(angle) * hinge;
    }
    board.visible = isInHand ? this.shown > 0 && swing < 1 : true;
    for (const hook of this.hooks) this.poseMask(hook);
    if (!photo) return;
    const comes = isStill ? 1 : smoothstep(0, SECONDS.photo, photo.age);
    const wide = Math.min(before.aspect * 0.86, 0.6);
    photo.paper.scale.setScalar(wide);
    photo.paper.position.set(0, 0.1 - (1 - comes) * 1.1, 0.006);
    photo.paper.rotation.z = -0.02 - (1 - comes) * 0.2;
  }
  private poseMask({ model: { group }, hangs, gone, isTaken, nudge }: Hook): void {
    if (gone === 1 && isTaken) return;
    const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    hangs.decompose(at, turn, size);
    if (gone > 0) {
      // Over the edge of the picture, to where a face is, and off it the same way.
      const { eyes } = this.holding;
      const face = this.board.worldToLocal(new THREE.Vector3(0, 0.3, -0.36).applyQuaternion(eyes.quaternion).add(eyes.position));
      const t = smoothstep(0, 1, gone);
      at.lerp(face, t).y += Math.sin(t * Math.PI) * 0.12;
    }
    group.position.copy(at);
    group.quaternion.copy(turn);
    group.rotation.z += this.isStill ? 0 : Math.sin(nudge * Math.PI * 4) * nudge * 0.16;
    group.scale.copy(size);
  }

  /** Right after each picture, in the same turn. */
  afterPicture(dt: number): void {
    this.beads.afterPicture(dt);
  }
  dispose(): void {
    this.isDisposed = true;
    this.beads.dispose();
    this.card?.remove();
    this.putPhotoAway();
    this.mirror.dispose();
    this.tags.dispose();
    this.buttons.remove();
    this.aloud.dispose();
    this.sign.dispose();
    for (const { model } of this.hooks) scrapWithPictures(model.group);
    scrapWithPictures(this.models);
    this.board.removeFromParent();
    this.group.removeFromParent();
    this.before.dispose();
  }
}
/** Go on, and two smaller ones: side by side where the picture is wide, and under it where it is upright. */
function tagPlaces(aspect: number): readonly [TagPlace, TagPlace, TagPlace] {
  if (aspect < 1) {
    const wide = Math.min(aspect * 0.94, 0.62);
    return [
      { x: 0, y: -0.36, width: wide * 0.94, height: 0.075, letters: 0.044 },
      { x: -wide * 0.245, y: -0.442, width: wide * 0.47, height: 0.066, letters: 0.034 },
      { x: wide * 0.245, y: -0.442, width: wide * 0.47, height: 0.066, letters: 0.034 },
    ];
  }
  const each = Math.min(0.38, (aspect * 0.94) / 3 - 0.02);
  return [
    { x: 0, y: -0.425, width: each, height: 0.088, letters: 0.052 },
    { x: -each - 0.02, y: -0.425, width: each * 0.86, height: 0.076, letters: 0.04 },
    { x: each + 0.02, y: -0.425, width: each * 0.86, height: 0.076, letters: 0.04 },
  ];
}

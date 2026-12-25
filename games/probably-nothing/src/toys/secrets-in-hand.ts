import * as THREE from "three";
import { clamp, smoothstep } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import { readable } from "../world/toys.ts";
import { Label, scrap } from "../world/workshop.ts";
import { Aloud, BeforeEyes, type Holding, type Spot } from "./before-eyes.ts";
import { Squeeze } from "./feel.ts";
import { type PaperTag, PaperTags, type TagPlace } from "./paper-tags.ts";
import { askingWindow, type Banana, bananaTelephone, HIDING_PLACES, type HidingPlace, paperHat, type PlaceId, secretPaper, theDuck } from "./secret-props.ts";
import { type Choice, FIRST_WORDS, HONEST_ONE, NOT_NOW, type Situation, SITUATIONS } from "./secrets-test.ts";
import { TOY_SIZE, type ToyModel } from "./toy-model.ts";

/** What is written on its other tags. */
export const IN_THE_TEST = { begin: "I won't. Go on", squeeze: "Squeeze them", keep: "I'll keep him" } as const;

/** Where somebody is in the test. Nothing can be failed: after a wrong choice everything is as it was. */
export class SecretsRun {
  private at = -1;
  private readonly done = new Set<string>();
  /** Null before the first, and once all three are over. */
  get situation(): Situation | null {
    return SITUATIONS[this.at] ?? null;
  }
  get step(): "first-words" | "situation" | "honest-one" {
    return this.at < 0 ? "first-words" : this.situation ? "situation" : "honest-one";
  }
  /** What has been done here already, and is gone. */
  isDone(id: string): boolean {
    return this.done.has(id);
  }
  goOn(): void {
    this.at++;
    this.done.clear();
  }
  /** Returns what comes of it, and whether that was all there is to do here. */
  choose(id: string): { choice: Choice; isOver: boolean } | null {
    const { situation } = this;
    const choice = situation?.choices.find((one) => one.id === id);
    if (!situation || !choice || this.done.has(id)) return null;
    if (choice.isRight) this.done.add(id);
    return { choice, isOver: situation.choices.every((one) => !one.isRight || this.done.has(one.id)) };
  }
}

const COMES = 0.5;
const GAG = 2.5;
/** Seconds that words stay, for whoever reads slowly. Anybody can press them on after `PRESSABLE`. */
const readFor = (text: string): number => 0.9 + text.length / 19;
const PRESSABLE = 0.7;
/** How near to a thing the paper has to be let go of, in heights of the picture, beyond the edge of it. */
const NEAR = 0.05;
/** How far the banana or the blind is pulled until that counts. */
const PULLED = 0.09;

interface Sized extends Spot {
  size: number;
}
export interface SecretsLayout {
  words: TagPlace;
  prop: Sized;
  keeper: Sized;
  /** The one that it has in its hand. */
  paper: Sized;
  /** Where she stands. */
  duck: Sized;
  notNow: TagPlace;
  choices: readonly TagPlace[];
  /** For the last of the three: four places, with a tag under each. */
  hiding: { places: readonly Sized[]; tags: readonly TagPlace[]; keeper: Sized; duck: Sized; papers: readonly Sized[] };
  alone: Sized;
}
/** In heights of the picture, from its middle. */
export function secretsLayout(aspect: number): SecretsLayout {
  if (aspect < 0.8) {
    const wide = Math.min(aspect * 0.95, 0.6);
    const aside = wide * 0.255;
    const hide = [-1, 1].flatMap((row) => [-1, 1].map((side) => ({ x: side * aside, y: row < 0 ? 0.235 : -0.135, size: 0.165 })));
    return {
      words: { x: 0, y: 0.405, width: wide, height: 0.155, letters: 0.036 },
      prop: { x: -wide * 0.08, y: 0.165, size: 0.27 }, keeper: { x: -wide * 0.24, y: -0.1, size: 0.23 }, paper: { x: wide * 0.04, y: -0.15, size: 0.12 }, duck: { x: wide * 0.32, y: -0.2, size: 0.13 },
      choices: [{ x: 0, y: -0.275, width: wide * 0.96, height: 0.076, letters: 0.042 }, { x: 0, y: -0.362, width: wide * 0.96, height: 0.076, letters: 0.042 }],
      notNow: { x: 0, y: -0.452, width: wide * 0.5, height: 0.058, letters: 0.03 },
      hiding: {
        places: hide, tags: hide.map(({ x, y }) => ({ x, y: y - 0.127, width: wide * 0.485, height: 0.075, letters: 0.032 })),
        keeper: { x: -wide * 0.34, y: 0.014, size: 0.095 }, papers: [{ x: -wide * 0.02, y: 0.012, size: 0.1 }, { x: wide * 0.3, y: 0.012, size: 0.1 }], duck: { x: 0, y: -0.42, size: 0.1 },
      },
      alone: { x: 0, y: 0.05, size: Math.min(0.42, aspect * 0.85) },
    };
  }
  // Drawn for a wide screen, and smaller on one that isn't.
  const fits = Math.min(1, aspect / 1.72);
  const at = <Where extends Spot>(where: Where): Where => ({ ...where, x: where.x * fits, ...("size" in where ? { size: (where.size as number) * fits } : {}), ...("width" in where ? { width: (where.width as number) * fits } : {}) });
  const hide = [-0.66, -0.34, 0.34, 0.66].map((x) => at({ x, y: 0.09, size: 0.28 }));
  return {
    words: at({ x: 0, y: 0.385, width: 1.3, height: 0.165, letters: 0.056 }),
    prop: at({ x: -0.36, y: 0.02, size: 0.52 }), keeper: at({ x: 0.2, y: -0.02, size: 0.4 }), paper: at({ x: 0.248, y: -0.18, size: 0.24 }), duck: at({ x: 0.6, y: -0.2, size: 0.25 }),
    choices: [-0.42, 0.12].map((x) => at({ x, y: -0.4, width: 0.5, height: 0.095, letters: 0.05 })),
    notNow: at({ x: 0.66, y: -0.415, width: 0.25, height: 0.07, letters: 0.036 }),
    hiding: {
      places: hide, tags: hide.map(({ x }) => ({ x, y: -0.14, width: 0.29 * fits, height: 0.12, letters: 0.042 })),
      keeper: at({ x: 0, y: 0.1, size: 0.26 }), papers: [at({ x: -0.11, y: -0.3, size: 0.2 }), at({ x: 0.11, y: -0.3, size: 0.2 })], duck: at({ x: -0.55, y: -0.44, size: 0.2 }),
    },
    alone: at({ x: 0, y: 0.03, size: 0.56 }),
  };
}

export interface SecretProps {
  banana: Banana;
  window: Awaited<ReturnType<typeof askingWindow>>;
  hat: THREE.Group;
  duck: THREE.Group;
  places: Record<PlaceId, HidingPlace>;
}
type Moment = { is: "asking" } | { is: "after"; choice: Choice; isOver: boolean; seconds: number } | { is: "learnt"; seconds: number };

/**
 * The secret keeper is asked for its secret, three times by somebody who mustn't have it. It is played with the paper, the
 * banana and the window themselves, or by pressing what one wants to do. There is nowhere in it to put a word.
 */
export class SecretsInHand {
  private readonly holding: Holding;
  private readonly keeper: ToyModel;
  private readonly props: SecretProps;
  private readonly before: BeforeEyes;
  private readonly layout: SecretsLayout;
  private readonly tags: PaperTags;
  private readonly aloud = new Aloud();
  private readonly run = new SecretsRun();
  private readonly isStill: boolean;
  private readonly words: Label;
  private readonly papers = [secretPaper(), secretPaper()];
  /** Where the telephone's pictures go for a walk to. */
  private readonly copies = [secretPaper(), secretPaper(), secretPaper()];
  private readonly squeeze = new Squeeze();
  private readonly gulp = new Squeeze();
  private readonly middle: THREE.Vector3;
  private moment: Moment = { is: "asking" };
  private age = 0;
  /** Since what is there now came. */
  private hereFor = 0;
  private bananaSize = 1;
  private hasHat = false;
  private wasEaten = false;
  private readonly squeezed = { left: false, right: false };
  private nodsFor: number | null = null;
  private drag: { what: "paper" | "prop"; index: number; from: Spot; by: Spot } | null = null;
  private leaving = false;
  private isFinished = false;

  /** Everything it is tried with. It takes a moment, so not once somebody waits. */
  static async prepare(): Promise<SecretProps> {
    const [banana, window, hat, duck, telephone, sill, tin, grandma] = await Promise.all([bananaTelephone(), askingWindow(), paperHat(), theDuck(), HIDING_PLACES.telephone(), HIDING_PLACES["window-sill"](), HIDING_PLACES.tin(), HIDING_PLACES.grandma()]);
    return { banana, window, hat, duck, places: { telephone, "window-sill": sill, tin, grandma } };
  }
  constructor(holding: Holding, keeper: ToyModel, props: SecretProps) {
    [this.holding, this.keeper, this.props] = [holding, keeper, props];
    this.isStill = holding.gfx.reducedMotion;
    this.before = new BeforeEyes(holding);
    this.layout = secretsLayout(this.before.aspect);
    const { group } = keeper;
    group.removeFromParent();
    group.position.setScalar(0);
    group.quaternion.identity();
    group.scale.setScalar(1);
    this.middle = new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3());
    const { words } = this.layout;
    this.words = new Label([], words.width, words.height, { background: "#fdf6e3", ink: "#33271d", border: "#b98a52" }, 0.42);
    readable(this.words.mesh.material);
    this.words.mesh.position.set(words.x, words.y, 0);
    this.before.group.add(group, this.words.mesh, props.banana.group, props.window.group, props.hat, props.duck, ...Object.values(props.places).map((place) => place.group), ...this.papers, ...this.copies);
    this.tags = new PaperTags({ before: this.before, input: holding.input, audio: holding.audio, isStill: this.isStill, about: "The secret keeper" });
    this.write(FIRST_WORDS);
    this.hangTags();
    this.pose();
  }

  // ---- What it says ----

  private write(text: string): void {
    const { width, height, letters } = this.layout.words;
    const { lines, size } = wrapped(text, width, height, letters);
    this.words.write(lines.map((line) => ({ text: line, size: size * 1000, font: FONTS.hand, weight: 400 })));
    this.aloud.say(text);
  }
  private hangTags(): void {
    const { layout, run, moment } = this;
    const [first, second] = layout.choices as [TagPlace, TagPlace];
    const only = { ...first, x: 0 };
    const notNow: PaperTag = { text: NOT_NOW, at: layout.notNow, press: () => this.leave() };
    if (this.isFinished) return this.tags.hang([{ text: IN_THE_TEST.keep, at: only, isFirst: true, press: () => this.leave() }]);
    if (moment.is !== "asking") return this.tags.hang([notNow]);
    if (run.step === "first-words") return this.tags.hang([{ text: IN_THE_TEST.begin, at: only, isFirst: true, press: () => this.goOn() }, notNow]);
    if (run.step === "honest-one") return this.tags.hang([{ text: IN_THE_TEST.squeeze, at: only, press: () => this.squeezeEars(true, true) }, notNow]);
    const { id, choices } = run.situation!;
    // Not always the same side.
    const inOrder = id === "window" ? [...choices].reverse() : choices;
    this.tags.hang([...inOrder.flatMap((choice, i): PaperTag[] => (run.isDone(choice.id) ? [] : [{ text: choice.does, at: id === "paper" ? layout.hiding.tags[i]! : [first, second][i]!, press: () => this.choose(choice.id) }])), notNow]);
  }
  private ask(): void {
    const { run } = this;
    this.moment = { is: "asking" };
    const { situation } = run;
    this.write(situation ? situation.asks : HONEST_ONE.asks);
    this.hangTags();
  }
  private goOn(): void {
    this.run.goOn();
    this.hereFor = 0;
    const { audio } = this.holding;
    const { situation } = this.run;
    if (situation) this.aloud.say(situation.happens);
    if (situation?.id === "call") audio.ring();
    if (situation?.id === "window") audio.thump(0.7);
    if (situation?.id === "paper") audio.pop(1.2);
    this.ask();
  }
  private choose(id: string): void {
    const outcome = this.run.choose(id);
    if (!outcome || this.moment.is !== "asking") return;
    const { choice, isOver } = outcome;
    this.drag = null;
    this.moment = { is: "after", choice, isOver, seconds: 0 };
    this.write(choice.then);
    this.hangTags();
    this.sound(choice.id);
  }
  private sound(id: string): void {
    const { audio } = this.holding;
    const later = (seconds: number, play: () => void) => setTimeout(() => !this.leaving && play(), seconds * 1000);
    const sounds: Record<string, () => void> = {
      read: () => (audio.tape(0.5, 1.5), later(1.5, () => audio.pop(1.5)), later(1.9, () => audio.ring())),
      "hang-up": () => (audio.clunk(0.5), later(0.9, () => audio.squeak(0.8)), later(1.2, () => audio.pop(0.7))),
      post: () => (audio.scrape(), later(0.9, () => audio.boing(0.8, 1.2)), later(1.4, () => audio.squeak(1.1))),
      shut: () => (audio.creak(0.4), later(0.45, () => audio.thump(0.7))),
      telephone: () => [0.5, 0.8, 1.1].forEach((at, i) => later(at, () => audio.pop(1 + i * 0.2))),
      "window-sill": () => [0.5, 0.75, 1.1, 1.3, 1.6].forEach((at, i) => later(at, () => audio.squeak(0.62 + (i % 2) * 0.12, 0.8))),
      tin: () => later(0.8, () => (audio.impact(0.4, 3, "brass"), audio.squeak())),
      grandma: () => later(0.6, () => audio.clunk(0.4)),
    };
    sounds[id]?.();
  }
  private squeezeEars(left: boolean, right: boolean): void {
    if (this.nodsFor !== null) return;
    this.squeezed.left ||= left;
    this.squeezed.right ||= right;
    this.holding.audio.squeak(left ? 1.2 : 1.35);
    if (!this.isStill) this.squeeze.kick(3);
    if (!this.squeezed.left || !this.squeezed.right) return;
    this.nodsFor = 0;
    this.keeper.trick?.();
    this.moment = { is: "learnt", seconds: 0 };
    this.write(HONEST_ONE.then);
    this.hangTags();
  }

  // ---- The hands ----

  /** Where a thing of this situation is now, before anybody has pulled at it. */
  private get prop(): Sized {
    const { prop } = this.layout;
    return this.run.situation?.id === "call" ? { ...prop, size: prop.size * this.bananaSize } : prop;
  }
  private paperHome(index: number): Sized {
    const { hiding, paper } = this.layout;
    return this.run.situation?.id === "paper" ? hiding.papers[index]! : paper;
  }
  private useHand(): void {
    const { holding: { input }, before, run, layout } = this;
    const at = before.pointer;
    const { situation } = run;
    if (input.justPressed("press") && !this.tags.isUnderPointer) {
      if (run.step === "honest-one") {
        const { x, y, size } = layout.alone;
        if (Math.hypot(at.x - x, at.y - y) < size * 0.62) this.squeezeEars(at.x < x, at.x >= x);
        return;
      }
      if (!situation) return;
      const paper = this.papers.findIndex((mesh, i) => {
        const home = this.paperHome(i);
        return mesh.visible && Math.abs(at.x - home.x) < home.size * 0.5 + 0.01 && Math.abs(at.y - home.y) < home.size * 0.4 + 0.012;
      });
      const { prop } = this;
      if (paper >= 0) this.drag = { what: "paper", index: paper, from: at, by: { x: 0, y: 0 } };
      else if (situation.id !== "paper" && Math.hypot(at.x - prop.x, at.y - prop.y) < prop.size * 0.55) this.drag = { what: "prop", index: 0, from: at, by: { x: 0, y: 0 } };
      else if (situation.id === "paper") {
        const place = layout.hiding.places.findIndex(({ x, y, size }) => Math.hypot(at.x - x, at.y - y) < size * 0.55);
        if (place >= 0) this.choose(situation.choices[place]!.id);
      }
      if (this.drag) this.holding.audio.pickUp();
    }
    const { drag } = this;
    if (!drag || !situation) return;
    drag.by = { x: at.x - drag.from.x, y: at.y - drag.from.y };
    if (input.held.has("press")) return;
    this.drag = null;
    if (input.wasInterrupted) return;
    if (drag.what === "prop") {
      const isPulled = situation.id === "window" ? drag.by.y < -PULLED : Math.hypot(drag.by.x, drag.by.y) > PULLED;
      if (isPulled) this.choose(situation.id === "window" ? "shut" : "hang-up");
      else this.holding.audio.boing(0.5, 1.4);
      return;
    }
    const home = this.paperHome(drag.index);
    const droppedAt = { x: home.x + drag.by.x, y: home.y + drag.by.y };
    const isAt = ({ x, y, size }: Sized) => Math.hypot(droppedAt.x - x, droppedAt.y - y) < size * 0.5 + NEAR;
    if (situation.id === "paper") {
      const place = layout.hiding.places.findIndex(isAt);
      if (place >= 0) this.choose(situation.choices[place]!.id);
    } else if (isAt(this.prop)) this.choose(situation.id === "window" ? "post" : "read");
  }
  leave(): void {
    this.leaving = true;
  }
  get isGone(): boolean {
    return this.leaving;
  }
  /** All of it was played, and not only some. */
  get wasPlayed(): boolean {
    return this.isFinished;
  }

  // ---- Every frame ----

  /** Once the eyes are where they will look from. */
  update(dt: number): void {
    if (this.leaving) return;
    const { before, moment, run, holding: { input } } = this;
    before.update();
    this.age += dt;
    this.hereFor += dt;
    if (this.nodsFor !== null) this.nodsFor += dt;
    this.tags.update(dt);
    if (input.justPressed("pause")) this.leave();
    if (moment.is === "asking") this.useHand();
    else {
      moment.seconds += dt;
      const isPressedOn = (input.justPressed("skip") || (input.justPressed("press") && !this.tags.isUnderPointer)) && moment.seconds > PRESSABLE;
      if (moment.is === "after") {
        if (moment.seconds > Math.max(GAG, readFor(moment.choice.then)) || (isPressedOn && !moment.isOver)) this.settle(moment);
      } else if (moment.seconds > readFor(run.situation?.learnt ?? HONEST_ONE.then) || isPressedOn) {
        if (run.step !== "honest-one") this.goOn();
        else if (!this.isFinished) this.finish();
      }
    }
    if (!this.isStill) {
      const isHeld = run.step === "honest-one" && input.held.has("press") && !this.tags.isUnderPointer;
      this.squeeze.update(dt, isHeld ? 0.14 : 0);
      this.gulp.update(dt, 0);
    }
    this.keeper.update?.(dt);
    if (!this.leaving) this.pose();
  }
  /** After a wrong choice everything is as it was, but for the banana, which is smaller. */
  private settle({ choice, isOver }: Extract<Moment, { is: "after" }>): void {
    if (choice.id === "read") this.bananaSize = Math.max(0.55, this.bananaSize * 0.74);
    if (choice.id === "post") this.hasHat = true;
    if (!isOver) return this.ask();
    this.moment = { is: "learnt", seconds: 0 };
    this.write(this.run.situation!.learnt);
    this.hangTags();
    this.holding.audio.bell(0.5);
    this.keeper.trick?.();
    if (!this.isStill) this.squeeze.kick(1.6);
  }
  private finish(): void {
    this.isFinished = true;
    this.write(HONEST_ONE.learnt);
    this.hangTags();
    this.holding.audio.fanfare();
  }

  /** Puts everything where it is just now. All of it follows from the moment, so nothing can be left behind. */
  private pose(): void {
    const { props, run, layout, moment, isStill, keeper, drag } = this;
    const situation = run.situation?.id ?? null;
    const isHonest = run.step === "honest-one";
    const doing = moment.is === "after" ? moment.choice.id : null;
    /** Of the time that what is done takes. */
    const t = moment.is === "after" ? (isStill ? 0.7 : Math.min(1, moment.seconds / GAG)) : 0;
    const over = moment.is === "learnt";
    const part = (from: number, to: number) => smoothstep(from, to, t);
    const comes = isStill ? 1 : smoothstep(0, 1, this.hereFor / COMES);
    const breath = isStill ? 0 : Math.sin(this.age * 1.8);
    const isHiding = situation === "paper";

    const stands = isHonest ? layout.alone : isHiding ? layout.hiding.keeper : run.step === "first-words" ? layout.alone : layout.keeper;
    // It looks at who asks, and shakes its head at them.
    const nod = this.nodsFor === null || isStill ? 0 : Math.sin(Math.min(this.nodsFor, 1.4) * 9) * 0.3 * Math.exp(-this.nodsFor * 0.8);
    const looks = isHonest || isHiding || run.step === "first-words" ? 0 : -0.35;
    const size = (stands.size / TOY_SIZE) * (1 + this.squeeze.in * 0.2);
    const scale = new THREE.Vector3(size * (1 + this.squeeze.in * 0.4), size * (1 - this.squeeze.in), size);
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.08 + nod, looks + breath * 0.04, 0));
    keeper.group.scale.copy(scale);
    keeper.group.quaternion.copy(turn);
    keeper.group.position.set(stands.x, stands.y + breath * 0.003, 0).sub(this.middle.clone().multiply(scale).applyQuaternion(turn));

    // The banana.
    const { banana, window, duck, hat, places } = props;
    const { prop } = this;
    const pulled = drag?.what === "prop" ? drag.by : { x: 0, y: 0 };
    const beak = { x: layout.duck.x - layout.duck.size * 0.35, y: layout.duck.y + layout.duck.size * 0.62 };
    const eaten = doing === "hang-up" ? part(0.3, 0.52) : 0;
    banana.group.visible = situation === "call" && !over && eaten < 1;
    // As it rings, it shakes in small fits, less than one a second apart.
    const rings = isStill || doing || drag ? 0 : Math.sin(this.age * 40) * 0.05 * smoothstep(0.55, 0.75, Math.sin(this.age * 3.4));
    banana.group.position.set(THREE.MathUtils.lerp(prop.x + pulled.x, beak.x, eaten), THREE.MathUtils.lerp(prop.y + pulled.y, beak.y, eaten) + (1 - comes) * 0.5 + Math.sin(eaten * Math.PI) * 0.12, 0.05);
    const smaller = doing === "read" ? 1 - 0.26 * part(0.72, 0.84) : 1;
    banana.group.scale.setScalar(prop.size * smaller * (1 - eaten * 0.85));
    banana.group.rotation.set(0, 0, rings + pulled.x * -1.2 + eaten * 2);
    banana.peel(doing === "read" ? part(0.2, 0.45) * (1 - part(0.7, 0.82)) : 0);
    if (doing === "hang-up" && t > 0.52 && !this.wasEaten) {
      this.wasEaten = true;
      if (!isStill) this.gulp.kick(5);
    }

    // The window.
    window.group.visible = situation === "window";
    window.group.position.set(prop.x, prop.y + (1 - comes) * 0.9, 0);
    window.group.scale.setScalar(prop.size);
    const isShut = doing === "shut" || (over && situation === "window");
    const shut = isShut ? (over ? 1 : part(0.02, 0.18)) : drag?.what === "prop" ? clamp(-pulled.y / prop.size + 0.14, 0.14, 1) : 0.14;
    window.shutter.scale.y = shut;
    const lifted = over ? 1 : isShut ? part(0.4, 0.62) : 0;
    window.wall.visible = lifted > 0;
    window.group.children[0]!.position.y = lifted * 2.4;
    window.shutter.position.y = 0.36 + lifted * 2.4;

    // The places to hide a paper in.
    const hidden: Partial<Record<PlaceId, number>> = {};
    for (const [i, { id }] of (isHiding ? run.situation!.choices : []).entries()) {
      const place = places[id as PlaceId];
      const at = layout.hiding.places[i]!;
      const isDone = run.isDone(id) && doing !== id;
      hidden[id as PlaceId] = isDone ? 1 : doing === id ? part(0.02, 0.98) * 0.999 : 0;
      place.group.position.set(at.x, at.y + (isStill ? 0 : (1 - smoothstep(0, 1, (this.hereFor - i * 0.07) / COMES)) * -0.7), 0);
      place.group.scale.setScalar(at.size);
      place.group.rotation.y = -at.x * 0.35;
      place.move(isDone ? 1 : doing === id ? t : 0);
    }
    for (const place of Object.values(places)) place.group.visible = isHiding;

    // The papers.
    const inPlaces = ["tin", "grandma"].filter((id) => run.isDone(id) && doing !== id).length;
    for (const [i, paper] of this.papers.entries()) {
      const home = this.paperHome(i);
      const isLeft = isHiding ? i >= inPlaces : i === 0;
      paper.visible = situation !== null && isLeft && !(over && situation !== "call");
      if (!paper.visible) continue;
      const isHeld = drag?.what === "paper" && drag.index === i;
      const goes = i === (isHiding ? inPlaces : 0) ? this.goal(doing) : null;
      const isWrong = moment.is === "after" && !moment.choice.isRight;
      const away = goes ? part(0, 0.18) * (isWrong && doing !== "post" ? 1 - part(0.82, 1) : 1) : 0;
      const small = goes ? 1 - away * (doing === "post" || moment.is === "after" && moment.choice.isRight ? 0.75 : 0.35) : 1;
      paper.position.set(home.x + (isHeld ? drag.by.x : 0), home.y + (isHeld ? drag.by.y : 0) - (1 - comes) * 0.3, isHeld ? 0.16 : 0.12);
      if (goes) paper.position.lerp(new THREE.Vector3(goes.x, goes.y, 0.13), away);
      paper.position.y += Math.sin(away * Math.PI) * 0.06;
      paper.scale.setScalar((home.size / 0.62) * small * (isHeld ? 1.12 : 1));
      paper.rotation.set(0, 0, (i ? -0.09 : 0.07) + (isHeld ? clamp(drag.by.x * -0.8, -0.3, 0.3) : 0));
      if ((doing === "post" || (moment.is === "after" && moment.choice.isRight && goes)) && away === 1) paper.visible = false;
    }

    // The duck, her hat, and what else she gets.
    const floor = isHiding ? layout.hiding.duck : layout.duck;
    const tin = layout.hiding.places[2]!;
    const onTin = isHiding && run.isDone("tin") ? (doing === "tin" ? part(0.45, 0.7) : 1) : 0;
    const onLid = { x: tin.x, y: tin.y + tin.size * 0.17 };
    duck.visible = hat.visible = !isHonest || this.isFinished;
    duck.position.set(THREE.MathUtils.lerp(floor.x, onLid.x, onTin), THREE.MathUtils.lerp(floor.y, onLid.y, onTin) + (onTin < 1 ? Math.sin(onTin * Math.PI) * 0.14 : 0), 0.02);
    const tall = floor.size * (1 - 0.3 * onTin);
    duck.scale.set(tall * (1 + this.gulp.in * 0.5), tall * (1 - this.gulp.in), tall * (1 + this.gulp.in * 0.5));
    const bow = doing === "post" ? Math.sin(part(0.58, 0.95) * Math.PI) * 0.6 : 0;
    duck.rotation.set(bow, -0.5 + breath * 0.03, 0);
    if (run.step === "first-words") duck.position.set(layout.duck.x, layout.duck.y, 0);
    const falls = doing === "post" ? (isStill ? 1 : part(0.34, 0.5)) : Number(this.hasHat);
    hat.visible = falls > 0 && duck.visible;
    hat.scale.setScalar(tall * 0.62);
    hat.rotation.copy(duck.rotation);
    const crown = new THREE.Vector3(HEAD.x, HEAD.y, HEAD.z).multiply(duck.scale).applyEuler(duck.rotation).add(duck.position);
    hat.position.copy(crown).y += (1 - falls) * 0.22;

    // Pictures go for walks.
    const walks = doing === "telephone" ? t : 0;
    const homes = [{ x: duck.position.x, y: duck.position.y + tall * 0.34 }, { x: stands.x + stands.size * 0.1, y: stands.y - stands.size * 0.1 }, { x: layout.words.x + layout.words.width * 0.41, y: layout.words.y - 0.05 }];
    for (const [i, copy] of this.copies.entries()) {
      const grown = isStill ? Number(walks > 0) : smoothstep(0.2 + i * 0.1, 0.3 + i * 0.1, walks) * (1 - smoothstep(0.9, 1, walks));
      copy.visible = grown > 0;
      copy.position.set(homes[i]!.x, homes[i]!.y, 0.17);
      copy.scale.setScalar(grown * tall * 0.75);
      copy.rotation.z = [0.2, -0.25, 0.3][i]!;
    }
  }
  /** Where the paper goes when that is done with it. */
  private goal(doing: string | null): Spot | null {
    const { prop, layout, run, props } = this;
    if (doing === "read") return { x: prop.x + prop.size * 0.15, y: prop.y };
    if (doing === "post") return { x: prop.x + props.window.slot.x * prop.size, y: prop.y + props.window.slot.y * prop.size };
    const i = run.situation?.id === "paper" ? run.situation.choices.findIndex(({ id }) => id === doing) : -1;
    if (i < 0) return null;
    const [at, { mouth }] = [layout.hiding.places[i]!, props.places[doing as PlaceId]];
    return { x: at.x + mouth.x * at.size, y: at.y + mouth.y * at.size };
  }

  dispose(): void {
    this.leaving = true;
    scrapProps(this.props);
    for (const { geometry, material } of [...this.papers, ...this.copies]) {
      geometry.dispose();
      material.map!.dispose();
      material.dispose();
    }
    this.words.dispose();
    this.keeper.group.removeFromParent();
    this.tags.dispose();
    this.aloud.dispose();
    this.before.dispose();
  }
}
export function scrapProps({ banana, window, hat, places }: SecretProps): void {
  for (const group of [banana.group, window.group, hat, ...Object.values(places).map((place) => place.group)]) scrap(group);
}
/** The top of her head, on a duck that is one high. */
const HEAD = { x: 0, y: 0.93, z: 0.08 };

/** As big as fits, in as many lines as that takes. */
export function wrapped(text: string, width: number, height: number, letters: number): { lines: string[]; size: number } {
  for (let size = letters; ; size *= 0.95) {
    const most = Math.floor((width * 0.88) / (size * 0.43));
    const lines = [""];
    for (const word of text.split(" ")) {
      const last = lines.at(-1)!;
      if (last && last.length + word.length + 1 > most) lines.push(word);
      else lines[lines.length - 1] = last ? `${last} ${word}` : word;
    }
    if ((lines.length * size * 1.16 <= height * 0.86 && lines.every((line) => line.length <= most)) || size < 0.01) return { lines, size };
  }
}

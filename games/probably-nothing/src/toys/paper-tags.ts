import * as THREE from "three";
import type { GameAudio } from "../engine/audio.ts";
import type { Input } from "../engine/input.ts";
import { approach } from "../engine/math.ts";
import { FONTS } from "../engine/text.ts";
import { readable } from "../world/toys.ts";
import { Label } from "../world/workshop.ts";
import type { BeforeEyes, Spot } from "./before-eyes.ts";

const PAPER = { background: "#f6e6bf", ink: "#33271d", border: "#b98a52" } as const;
/** The one that somebody most likely wants. */
const YELLOW = { background: "#ffd35c", ink: "#33271d", border: "#c4862b" } as const;
const GLOW = { rest: 0.4, under: 0.66 };

/** In heights of the picture. `letters` is as high as they may get. */
export interface TagPlace extends Spot {
  width: number;
  height: number;
  letters: number;
}
export interface PaperTag {
  text: string;
  at: TagPlace;
  isFirst?: boolean;
  /** A link instead of a button. The browser opens it by itself when it is pressed there. */
  link?: HTMLAnchorElement;
  /** Something else is there to be pressed, and only whoever uses keys or listens needs a button for it. */
  isHidden?: boolean;
  press(): void;
}
interface Hanging extends PaperTag {
  label: Label;
  element: HTMLElement;
  hop: number;
  /** Seconds since it was hung up. */
  age: number;
}
/** Seconds that new tags can't be pressed, or somebody presses what has just come where something else was. */
const DEAF_FOR = 0.25;
const LETTER = 0.43;
/** One line, or two if the letters get much bigger that way. */
export function linesFor(text: string, { width, height, letters }: Pick<TagPlace, "width" | "height" | "letters">): { lines: string[]; size: number } {
  const words = text.split(" ");
  const sizeOf = (lines: string[]) => Math.min(letters, (height * 0.8) / lines.length / 1.16, ...lines.map((line) => (width * 0.86) / (line.length * LETTER)));
  // After a question is the best place for a break.
  const [asked, rest] = text.split(/(?<=\?) /);
  const ways = rest ? [[text], [asked!, rest]].map((lines) => ({ lines, size: sizeOf(lines) })) : [[text], ...words.slice(1).map((_, i) => [words.slice(0, i + 1).join(" "), words.slice(i + 1).join(" ")])].map((lines) => ({ lines, size: sizeOf(lines) }));
  const longest = (way: { lines: string[] }) => Math.max(...way.lines.map((line) => line.length));
  return ways.reduce((best, way) => (way.size > best.size * 1.15 || (best.lines.length > 1 && way.size >= best.size && longest(way) < longest(best)) ? way : best));
}

/** Paper tags to press, with a finger, a mouse or by tabbing to them. */
export class PaperTags {
  private readonly before: BeforeEyes;
  private readonly input: Input;
  private readonly audio: GameAudio;
  private readonly isStill: boolean;
  private readonly group = new THREE.Group();
  private readonly buttons = document.createElement("div");
  private tags: Hanging[] = [];
  private hangingFor = 0;
  private pressing: Hanging | null = null;
  private focused: Hanging | null = null;

  constructor(parts: { before: BeforeEyes; input: Input; audio: GameAudio; isStill: boolean; /** Read out before the buttons. */ about: string }) {
    [this.before, this.input, this.audio, this.isStill] = [parts.before, parts.input, parts.audio, parts.isStill];
    this.before.group.add(this.group);
    this.buttons.setAttribute("role", "group");
    this.buttons.setAttribute("aria-label", parts.about);
    document.body.append(this.buttons);
  }
  /** These hang there from now on, and no others. */
  hang(tags: readonly PaperTag[]): void {
    const wasFocused = this.focused !== null;
    this.takeDown();
    this.hangingFor = 0;
    for (const [i, tag] of tags.entries()) {
      const { width, height, x, y } = tag.at;
      const { lines, size } = linesFor(tag.text, tag.at);
      const label = new Label(lines.map((text) => ({ text, size: size * 1000, font: FONTS.hand, weight: 400 })), width, height, tag.isFirst ? YELLOW : PAPER, GLOW.rest);
      readable(label.mesh.material);
      label.mesh.position.set(x, y, 0.004);
      label.mesh.visible = !tag.isHidden;
      label.mesh.rotation.z = [0.014, -0.02, 0.018, -0.012][i % 4]!;
      this.group.add(label.mesh);
      const element = tag.link ?? Object.assign(document.createElement("button"), { type: "button", textContent: tag.text });
      element.classList.add("for-screen-readers");
      const hanging: Hanging = { ...tag, label, element, hop: 0, age: this.isStill ? 1 : -0.05 * i };
      if (!tag.link) element.onclick = tag.press;
      // The browser presses it. The game would hear Enter and Space as well.
      element.onkeydown = (event) => void ((event.key === "Enter" || event.key === " ") && event.stopPropagation());
      element.onfocus = () => (this.focused = hanging);
      element.onblur = () => (this.focused = this.focused === hanging ? null : this.focused);
      this.buttons.append(element);
      this.tags.push(hanging);
    }
    if (wasFocused) this.tags[0]?.element.focus();
  }
  private takeDown(): void {
    this.pressing = this.focused = null;
    for (const { label, element } of this.tags) {
      label.mesh.removeFromParent();
      label.dispose();
      element.remove();
    }
    this.tags = [];
  }
  /** The hidden one that somebody has tabbed to. */
  get tabbedTo(): string | null {
    return this.focused?.isHidden ? this.focused.text : null;
  }
  get isUnderPointer(): boolean {
    return this.under() !== null;
  }
  private under(): Hanging | null {
    const { x, y } = this.before.pointer;
    // A little more than the paper is, since a finger is wide.
    return this.tags.find(({ at }) => Math.abs(x - at.x) < at.width / 2 + 0.008 && Math.abs(y - at.y) < at.height / 2 + 0.008) ?? null;
  }
  /** Everything on strings jumps when something heavy comes down. */
  hop(): void {
    if (!this.isStill) for (const tag of this.tags) tag.hop = 1;
  }
  update(dt: number): void {
    const { input, isStill } = this;
    const under = this.under();
    this.hangingFor += dt;
    if (input.justPressed("press") && this.hangingFor > DEAF_FOR) this.pressing = under;
    const isLetGo = input.justReleased("press") && !input.wasInterrupted;
    const pressed = isLetGo && this.pressing === under ? this.pressing : null;
    const lit = this.focused ?? (input.byTouch && !this.pressing ? null : under);
    for (const tag of this.tags) {
      const { label: { mesh }, at } = tag;
      tag.age += dt;
      tag.hop = Math.max(0, tag.hop - dt * 1.9);
      const isDown = this.pressing === tag && input.held.has("press");
      const [glow, size] = [tag === lit ? GLOW.under : GLOW.rest, isDown ? 0.95 : tag === lit ? 1.05 : 1];
      mesh.material.emissiveIntensity = approach(mesh.material.emissiveIntensity, glow, 14, dt);
      mesh.scale.setScalar(approach(mesh.scale.x, size, 22, dt));
      const comes = isStill ? 0 : (1 - Math.min(1, Math.max(0, tag.age / 0.22))) ** 2;
      mesh.position.y = at.y - comes * 0.14 + Math.abs(Math.sin(tag.hop * Math.PI * 2)) * tag.hop * 0.035;
    }
    if (!input.held.has("press")) this.pressing = null;
    if (!pressed) return;
    this.audio.key();
    pressed.press();
  }
  dispose(): void {
    this.takeDown();
    this.group.removeFromParent();
    this.buttons.remove();
  }
}

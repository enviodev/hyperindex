import type { CardId } from "../collapse/cards.ts";
import { ON_A_CARD } from "../story/card-words.ts";
import type { BackWords } from "./back-words.ts";
import type { CardClock } from "./card-clock.ts";
import { frontOf, shineOf, smallOf } from "./front.ts";
import { Leaning } from "./leaning.ts";
import { altOf, EDGES, inOneLine, isPretend, type LinkId, LINKS } from "./words.ts";

/** Pixels: less is a press, and this much on a wrapper is a pull. */
const PRESS = { pixels: 10, milliseconds: 500 };
const PULL = 40;
/** It leans over once by itself, this many degrees. */
const SHOWS_OFF = 8;
/** Layers of cardboard between the front and the back, in pixels. */
const THICK = [-1.8, -0.6, 0.6, 1.8];

/** GM-9's tin hand, on its long arm. */
const TIN_HAND = `<svg viewBox="0 0 170 1000" aria-hidden="true"><g stroke="#4a2415" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"><path d="M50 220 L50 1010 L120 1010 L120 220 Z" fill="#b9c3cc"/><path d="M50 300 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 360 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 420 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 480 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 540 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 600 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 660 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 720 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 780 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 840 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 900 q35 14 70 0" fill="none" stroke-width="5"/><path d="M50 960 q35 14 70 0" fill="none" stroke-width="5"/><path d="M34 200 L136 200 L128 262 L42 262 Z" fill="#ee6a2c"/><path d="M12 24 C8 10 40 6 44 22 L48 86 C56 104 114 104 122 86 L126 22 C130 6 162 10 158 24 L156 130 C152 176 124 204 85 204 C46 204 18 176 14 130 Z" fill="#cfd7de"/><circle cx="85" cy="150" r="15" fill="#f4b63a"/></g></svg>`;

export function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className = "", ...children: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...children);
  return made;
}

export interface CardLook {
  id: LinkId;
  /** Null: there is nothing on it. */
  back: BackWords | null;
  /** On a paper tab, out of 100. */
  score: number | null;
  /** A picture of their own in place of the front, and what it shows. */
  photo: { url: string; alt: string } | null;
  /** GM-9's hand pushes it in from below. */
  isPushedIn: boolean;
}

/** One card, as something to hold: it leans, shines and turns over. It knows nothing of what can be done with it. */
export class HeldCard {
  readonly element = make("div", "card-holder");
  /** For whoever listens, once it has been turned over. */
  readonly heading = make("h2");
  /** Tears the wrapper off. Only there for as long as that is. */
  readonly pull = Object.assign(make("button", "card-pull", ON_A_CARD.pull), { type: "button" });
  /** It was pressed, and not only leant. */
  onPress: () => void = () => {};
  /** There is something new to draw. */
  onMove: () => void = () => {};
  private readonly leaning: Leaning;
  private readonly look: CardLook;
  private readonly card = make("div", "card");
  private readonly picture = make("img", "card-picture");
  private readonly shine = make("i", "card-shine");
  private readonly front: HTMLElement;
  private readonly back: HTMLElement;
  private readonly wrapper = make("div", "card-wrapper");
  private readonly rays = make("i", "card-rays");
  private readonly hand = make("div", "card-hand");
  private leftFrom: DOMRect | null = null;
  private drag: { x: number; y: number; at: number; farthest: number; isWrapped: boolean } | null = null;

  constructor(look: CardLook, isStill: boolean) {
    this.look = look;
    this.leaning = new Leaning(isStill);
    const { id, photo, score } = look;
    const { kind, ground, picture: { title, rest } } = LINKS[id];
    this.element.style.setProperty("--edge", EDGES[kind]);
    this.element.style.setProperty("--ground", ground);
    // Until the picture is there, and if it never comes, its words are.
    this.front = make("div", "card-side card-front", ...(photo ? [] : [make("p", "card-instead", make("b", "", inOneLine(title)), inOneLine(rest), ...(isPretend(id) ? [make("i", "", ON_A_CARD.pretend)] : []))]), this.picture);
    this.front.firstElementChild!.ariaHidden = "true";
    Object.assign(this.picture, { alt: photo?.alt ?? altOf(id), width: 1080, height: 1350, draggable: false });
    this.loadPicture();
    if (!photo) {
      this.shine.style.setProperty("--shine", `url("${addressOf(shineOf(id))}")`);
      this.front.append(this.shine);
    }
    if (score !== null) {
      const [number, outOf] = ON_A_CARD.outOf(score);
      this.front.append(make("p", "card-score", make("b", "", number), ` ${outOf}`));
    }
    this.back = make("div", "card-side card-back");
    this.back.style.setProperty("--foil", `url("${addressOf(frontOf(id))}")`);
    if (look.back) this.back.append(this.write(look.back));
    this.back.inert = true;
    this.card.append(...THICK.map((z) => Object.assign(make("i", "card-board"), { style: `transform: translateZ(${z}px)` })), this.back, this.front);
    this.wrap();
    this.hand.innerHTML = TIN_HAND;
    this.element.append(this.rays, this.card, ...(look.isPushedIn && !isStill ? [this.hand] : []));
    this.listen();
  }
  /** Asks for it again once there is a line, if it couldn't be had. */
  private loadPicture(): void {
    const { photo, id } = this.look;
    this.picture.onload = () => this.element.classList.add("has-picture");
    this.picture.onerror = () => addEventListener("online", () => this.loadPicture(), { once: true });
    this.picture.src = photo?.url ?? addressOf(frontOf(id));
  }
  /** Once it can be shown whole. It is shown without it, too. */
  async hasPicture(): Promise<void> {
    await this.picture.decode().catch(() => {});
  }
  private write({ name, story, really, smallPrint }: BackWords): HTMLElement {
    this.heading.textContent = name;
    this.heading.tabIndex = -1;
    const paper = make("div", "card-paper", this.heading, ...story.map((line) => make("p", "card-story", line)), make("p", "card-really", make("b", "", ON_A_CARD.really), " ", really));
    paper.append(make("p", "card-small-print", smallPrint));
    paper.tabIndex = -1;
    return paper;
  }
  /** Paper that one sees through, so that nothing in it is a surprise that one has to hope for. */
  private wrap(): void {
    const { id } = this.look;
    for (const half of ["is-upper", "is-lower"]) {
      const sheet = make("i", "card-wax");
      sheet.style.setProperty("--inside", `url("${addressOf(LINKS[id].kind === "ending" ? smallOf(id as CardId) : frontOf(id))}")`);
      this.wrapper.append(make("div", `card-half ${half}`, sheet));
    }
    this.wrapper.append(this.pull);
  }

  // ---- The hand ----

  private listen(): void {
    const { element, card, leaning } = this;
    const lean = ({ clientX, clientY }: PointerEvent) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      leaning.pointAt(((clientX - left) / width) * 2 - 1, ((clientY - top) / height) * 2 - 1);
      this.onMove();
    };
    card.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      this.drag = { x: event.clientX, y: event.clientY, at: event.timeStamp, farthest: 0, isWrapped: this.wrapper.isConnected };
      lean(event);
    });
    element.addEventListener("pointermove", (event) => {
      if (event.pointerType === "mouse" || this.drag) lean(event);
      const { drag } = this;
      if (!drag) return;
      drag.farthest = Math.max(drag.farthest, Math.hypot(event.clientX - drag.x, event.clientY - drag.y));
      if (!drag.isWrapped || drag.farthest < PULL) return;
      this.drag = null;
      this.onPress();
    });
    element.addEventListener("pointerup", ({ target, timeStamp, pointerType }) => {
      const { drag } = this;
      this.drag = null;
      if (pointerType !== "mouse") this.letGo();
      const isOnLink = target instanceof Element && target.closest("a, button") !== null;
      if (drag && !isOnLink && drag.farthest < PRESS.pixels && timeStamp - drag.at < PRESS.milliseconds && getSelection()?.isCollapsed !== false) this.onPress();
    });
    for (const kind of ["pointerleave", "pointercancel"] as const) element.addEventListener(kind, () => {
      this.drag = null;
      this.letGo();
    });
  }
  private letGo(): void {
    this.leaning.rest();
    this.onMove();
  }
  nudge(right: number, down: number): void {
    this.leaning.nudge(right, down);
    this.onMove();
  }
  get isTurned(): boolean {
    return this.leaning.isTurned;
  }
  turn(): void {
    this.leaning.turn();
    const { isTurned } = this.leaning;
    [this.front.inert, this.back.inert] = [isTurned, !isTurned];
    this.onMove();
  }
  /** Where it is on the page, for whoever wants it to end up somewhere else. */
  get place(): DOMRect {
    return this.element.getBoundingClientRect();
  }

  // ---- Every frame ----

  /** `gone` is 0 to 1, on its way to `home`, or just out of the picture. Whether there is more to come. */
  show(clock: CardClock, dt: number, { gone, home }: { gone: number; home: { x: number; y: number; width: number } | null }): boolean {
    const { leaning, card, wrapper, element, rays, hand } = this;
    const isMoving = leaning.step(dt);
    const comes = 1 - (1 - clock.arrived) ** 3;
    const showsOff = Math.sin(clock.showsOff * Math.PI * 2) * (1 - clock.showsOff) * 1.5;
    const [yaw, pitch] = [leaning.yaw + showsOff * SHOWS_OFF, leaning.pitch];
    const below = (1 - comes) * innerHeight * 1.05;
    card.style.transform = `translateY(${below}px) scale(${1 + leaning.lifted * 0.05}) rotateX(${pitch}deg) rotateY(${yaw + leaning.over}deg) rotateZ(${(1 - comes) * -5}deg)`;
    // Where the light is on it. It goes over it once while the card shows itself off.
    const light = clock.showsOff > 0 && clock.showsOff < 1 ? -40 + clock.showsOff * 180 : 50 + yaw * 7 + pitch * 4;
    this.shine.style.setProperty("--light", `${light}%`);
    rays.style.opacity = String(clock.showsOff);
    const { opened } = clock;
    if (opened >= 1 && wrapper.isConnected) wrapper.remove();
    if (opened < 1) {
      if (!wrapper.isConnected) card.append(wrapper);
      const off = opened ** 1.6;
      const [upper, lower] = wrapper.children as unknown as [HTMLElement, HTMLElement];
      upper.style.transform = `translate(${off * -12}%, ${off * -75}%) rotate(${off * -16}deg)`;
      lower.style.transform = `translate(${off * 14}%, ${off * 75}%) rotate(${off * 13}deg)`;
      this.pull.style.transform = `translate(${off * 130}%, ${off * -30}%) rotate(${-3 + off * 24}deg)`;
      wrapper.style.opacity = String(1 - Math.max(0, opened * 2 - 1));
    }
    const pushes = clock.arrived < 1 ? 0 : Math.min(1, clock.lainFor / 0.35);
    hand.style.transform = `translate(-50%, ${below + pushes ** 2 * innerHeight * 0.7}px)`;
    hand.style.visibility = pushes >= 1 ? "hidden" : "";
    if (gone > 0) {
      const from = (this.leftFrom ??= this.place);
      const eased = gone * gone * (3 - 2 * gone);
      const [x, y, size] = home ? [home.x - (from.x + from.width / 2), home.y - (from.y + from.height / 2), home.width / from.width] : [0, innerHeight * 0.5, 0.8];
      element.style.transform = `translate(${x * eased}px, ${y * eased}px) scale(${1 + (size - 1) * eased})`;
      if (!home) element.style.opacity = String(1 - eased);
    }
    return isMoving || pushes < 1;
  }
}
/** Beside the page and not beside a style sheet, whichever page of the game that is. */
const addressOf = (file: string): string => new URL(file, document.baseURI).href;

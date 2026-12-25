import "./desktop.css";
import { isStill, keepSettings, setStill, settingsHere } from "../settings.ts";
import { countOf, DESKTOP, SETTINGS, SLOW, type Step, STEP_WORDS, STEPS } from "../story/desktop-words.ts";
import { type Corners, transformOnto } from "./corners.ts";
import { type Drawing, grain, Hand, INK } from "./hand.ts";
import { type Layout, layoutOf, makerSpot, seatOf, type Spot } from "./layout.ts";
import { sheetOf } from "./page-sheet.ts";
import { type Page, settingsPage, settingsSize, startAgainPage } from "./pages.ts";
import { CARGO, dotsPerPixel, lettersOf, type OnShow, paint } from "./picture.ts";
import { letterBlock } from "./things.ts";

/** Milliseconds that a block is in the air. The next may set off a little later than the one before. */
const FLIGHT = 400;
const APART = 80;
/** Words that change faster than this can't be read. */
const READABLE = 900;
/** The blocks give way to the same blocks on the picture. */
const SETTLES = 160;
const FADES = 600;
const WAITS_FOR_LETTERS = 2000;

const wait = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, properties: Partial<HTMLElementTagNameMap[Tag]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}
const put = <T extends HTMLElement>(made: T, { x, y, width, height }: Spot): T => {
  Object.assign(made.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
  return made;
};
const named = <T extends HTMLElement>(made: T, label: string): T => {
  made.setAttribute("aria-label", label);
  return made;
};

interface Block {
  whole: HTMLElement;
  turning: HTMLElement;
  /** The side of the button that it leaves behind. */
  under: HTMLElement;
}

/**
 * The first screen: a toy computer that runs Envio OS. It is one drawing with real buttons laid over it. The same
 * drawing goes onto the glass of the television in the room, and the view goes back out of it.
 */
export class Desktop {
  readonly element = element("main", { className: "desktop" });
  /** Runs inside the press itself, because only there may sound be switched on. */
  onStart: () => void = () => {};
  onLanding: (index: number) => void = () => {};
  /** They have asked for all the rides from the beginning. */
  isFromTheStart = false;
  private readonly game = document.querySelector<HTMLElement>("#game")!;
  private readonly onShow: OnShow;
  private readonly picture = element("canvas");
  private readonly sink = element("span", { className: "sink" });
  private readonly start = element("button", { type: "button", className: "start" }, element("span", { className: "breath" }, this.sink));
  private readonly status = element("p", { className: "status" });
  private readonly about = element("p", { className: "unseen" });
  private readonly again = element("button", { type: "button", textContent: DESKTOP.fromTheStart, className: "drawn", onclick: () => this.show("startAgain") });
  private readonly settings = element("button", { type: "button", textContent: DESKTOP.settings, className: "drawn", onclick: () => this.show("settings") });
  private readonly maker = named(element("a", { href: "https://envio.dev", target: "_blank", rel: "noopener" }), DESKTOP.maker);
  private layout!: Layout;
  private blocks: Block[] = [];
  private arrived = 0;
  private flights = Promise.resolve();
  private page: { which: PageName; sheet: HTMLElement } | null = null;
  private chosen = settingsHere();
  private patience: ReturnType<typeof setTimeout>[] = [];
  private saying: ReturnType<typeof setTimeout> | undefined;
  private saidAt = 0;
  /** In place of the count, once it takes long. */
  private slowly: string | null = null;
  private last: HTMLCanvasElement | null = null;

  constructor(onShow: OnShow) {
    this.onShow = onShow;
    this.status.setAttribute("role", "status");
    this.start.onclick = () => this.press();
    this.element.append(this.picture, element("h1", { className: "unseen", textContent: DESKTOP.title.join(" ") }), this.about, this.start, this.again, this.status, this.maker, this.settings);
    this.element.addEventListener("keydown", ({ key }) => {
      if (key === "Escape") this.page?.sheet.querySelector<HTMLButtonElement>("button:last-of-type")!.click();
    });
  }
  async open(): Promise<void> {
    document.body.append(this.element);
    // Until there is a first picture there is nothing in it for anybody.
    this.game.inert = true;
    this.status.textContent = this.onShow.promise;
    // Lettering is drawn. If it can't be had, or not soon, other lettering does.
    await Promise.race([document.fonts.load(`20px "Patrick Hand"`), wait(WAITS_FOR_LETTERS)]).catch(() => {});
    this.arrange();
    addEventListener("resize", this.arrange);
  }
  focus(): void {
    this.start.focus({ preventScroll: true });
  }
  /** Something else is said and drawn from now on, unless somebody is already on their way. */
  change(onShow: Partial<OnShow>): void {
    if (this.start.disabled) return;
    Object.assign(this.onShow, onShow);
    this.status.textContent = this.onShow.promise;
    this.arrange();
  }

  private readonly arrange = (): void => {
    // In a frame that isn't shown, there is nothing to arrange until it is.
    if (this.layout && (innerWidth === 0 || innerHeight === 0)) return;
    const { onShow } = this;
    const letters = lettersOf(onShow);
    const layout = (this.layout = layoutOf(innerWidth, innerHeight, { hasObject: onShow.entrance !== null, isBack: onShow.isBack }));
    if (this.page) this.show(this.page.which);
    paint(this.picture, layout, onShow, false);
    if (this.last) paint(this.last, layout, onShow, true);
    this.about.textContent = onShow.about;
    named(this.start, `${letters} ${onShow.about}`);
    put(this.start, layout.start);
    Object.assign(this.status.style, { top: `${layout.status}px`, fontSize: `${layout.small}px` });
    put(this.settings, layout.settings);
    this.again.hidden = layout.again === null || this.start.disabled;
    if (layout.again) put(this.again, layout.again);
    put(this.maker, makerSpot(layout));
    this.blocks = CARGO.map(([letter, color], i) => {
      const near = sprite(layout.block, letterBlock(letters[i]!, INK.red), i);
      const far = sprite(layout.block, letterBlock(letter, color), i + 9);
      far.className = "far";
      const turning = element("span", { className: "turning" }, far, near);
      const under = element("span", { className: "under" });
      const whole = element("span", { className: "block" }, under, turning);
      Object.assign(whole.style, { left: `${i * layout.block}px`, width: `${layout.block}px`, height: `${layout.block}px` });
      return { whole, turning, under };
    });
    this.sink.replaceChildren(...this.blocks.map(({ whole }) => whole));
    for (let i = 0; i < this.arrived; i++) this.carry(i, 0);
  };

  // ---- After the press ----

  /** As if the button had been pressed: a card may lie on it, with a button of its own. */
  press(): void {
    if (this.start.disabled) return;
    this.start.disabled = this.settings.disabled = true;
    this.again.hidden = true;
    this.putAway();
    this.onStart();
    this.say(STEPS[0], true);
    setTimeout(() => void this.lastPicture, FLIGHT);
    this.patience = SLOW.map(([seconds, words]) => setTimeout(() => this.sayInstead(words), seconds * 1000));
  }
  /** The picture with everything on the train, before it is. Drawing it takes a moment, so that is done while there is waiting to do anyway. */
  get lastPicture(): HTMLCanvasElement {
    if (!this.last) paint((this.last = element("canvas")), this.layout, this.onShow, true);
    return this.last;
  }
  /** Says what is being worked on, but not so fast that nobody can read it. */
  private say(step: Step, isNow = false): void {
    clearTimeout(this.saying);
    this.saying = setTimeout(() => {
      this.saidAt = performance.now();
      this.status.replaceChildren(element("span", { textContent: STEP_WORDS[step] }), this.slowly ?? countOf(step));
    }, isNow ? 0 : Math.max(0, READABLE - (performance.now() - this.saidAt)));
  }
  /** In place of the count, or the count again. */
  sayInstead(words: string | null): void {
    this.slowly = words;
    this.say(STEPS[Math.min(this.arrived, STEPS.length - 1)]!, true);
  }
  /** This has really happened: its block turns round and goes to its wagon, and any before it that was never named. */
  reached(step: Step): void {
    const count = STEPS.indexOf(step) + 1;
    if (this.arrived >= count) return;
    for (let i = this.arrived; i < count; i++) this.flights = this.flights.then(() => this.carry(i, isStill() ? 0 : FLIGHT));
    this.arrived = count;
    if (count < STEPS.length) this.say(STEPS[count]!);
  }
  /** It only moves and turns, so that it goes on while the page is busy unpacking. */
  private carry(index: number, duration: number): Promise<void> {
    const { whole, turning, under } = this.blocks[index]!;
    const { layout } = this;
    const { block, start } = layout;
    const seat = seatOf(layout, index);
    // The button is pressed in, by this much.
    const [dx, dy, scale] = [seat.x - start.x - index * block, seat.y - start.y - 6, seat.size / block];
    under.style.opacity = "0";
    const options = { duration, fill: "forwards" } as const;
    turning.animate([{ transform: "rotateX(0)" }, { transform: "rotateX(180deg)", offset: 0.7 }, { transform: "rotateX(180deg)" }], options);
    whole.animate([
      { transform: "translate(0, 0) scale(1)", easing: "ease-out" },
      { transform: `translate(${dx * 0.35}px, ${-block * 0.35}px) scale(${1 - (1 - scale) * 0.3})`, offset: 0.35, easing: "ease-in" },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
    ], options);
    if (duration > 0) setTimeout(() => this.onLanding(index), duration);
    return wait(duration > 0 ? APART : 0);
  }
  /** Everything is in, and only the last picture is left, exactly where the desktop was. */
  async settle(): Promise<void> {
    await this.flights;
    this.stopTalking();
    if (!isStill()) await wait(FLIGHT);
    const { lastPicture } = this;
    this.element.append(lastPicture);
    this.status.replaceChildren(DESKTOP.ready);
    this.status.className = "unseen";
    await lastPicture.animate({ opacity: [0, 1] }, isStill() ? 0 : SETTLES).finished;
    removeEventListener("resize", this.arrange);
    this.game.inert = false;
    for (const other of [this.picture, this.start, this.again, this.maker, this.settings]) other.remove();
  }
  /** Hangs the last picture in the room, with its corners there, in the pixels of the window. */
  hangOn(corners: Corners, opacity: number): void {
    const { lastPicture, layout: { picture } } = this;
    this.element.classList.add("is-hanging");
    Object.assign(lastPicture.style, { left: "0", top: "0", transform: transformOnto(picture.width, picture.height, corners), opacity: String(opacity) });
  }
  async fade(): Promise<void> {
    this.element.classList.add("is-hanging");
    await this.element.animate({ opacity: [1, 0] }, { duration: FADES, fill: "forwards" }).finished;
    this.leave();
  }
  leave(): void {
    this.stopTalking();
    this.element.remove();
  }
  /** The button is there again. */
  fail(): void {
    this.stopTalking();
    this.arrived = 0;
    this.flights = Promise.resolve();
    this.start.disabled = this.settings.disabled = false;
    this.arrange();
    this.status.textContent = DESKTOP.failed;
    this.focus();
  }
  /** There is no way in, and why. */
  giveUp(reason: string): void {
    this.stopTalking();
    this.status.textContent = reason;
  }
  private stopTalking(): void {
    for (const timer of [...this.patience, this.saying]) clearTimeout(timer);
    this.slowly = null;
  }

  // ---- The pages ----

  private show(which: PageName): void {
    const pressed = this.page ? [...this.page.sheet.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement) : -1;
    const scrolled = this.page?.sheet.scrollTop ?? 0;
    this.putAway();
    const size = (which === "settings" ? settingsSize : (whole: { width: number; height: number }) => whole)({ width: innerWidth, height: innerHeight });
    const goBack = () => {
      this.putAway();
      (which === "settings" ? this.settings : this.again).focus({ preventScroll: true });
    };
    const page: Page =
      which === "settings"
        ? settingsPage(size, this.chosen, (change) => {
            Object.assign(this.chosen, change);
            keepSettings(change);
            setStill(this.chosen.isStill);
            this.show(which);
          }, [{ text: SETTINGS.back, press: goBack }])
        : startAgainPage(size, () => {
            this.putAway();
            this.isFromTheStart = true;
            this.press();
          }, goBack);
    const { sheet, buttons } = sheetOf(page, size);
    for (const other of this.element.children) (other as HTMLElement).inert = true;
    this.element.append(sheet);
    this.page = { which, sheet };
    sheet.scrollTop = scrolled;
    (buttons[pressed] ?? buttons.at(-1)!).focus({ preventScroll: true });
  }
  private putAway(): void {
    this.page?.sheet.remove();
    this.page = null;
    for (const other of this.element.children) (other as HTMLElement).inert = false;
  }
}
type PageName = "settings" | "startAgain";

function sprite(size: number, draw: Drawing, seed: number): HTMLCanvasElement {
  const dots = dotsPerPixel();
  const canvas = element("canvas", { width: Math.round(size * dots), height: Math.round(size * dots) });
  Object.assign(canvas.style, { width: `${size}px`, height: `${size}px` });
  const context = canvas.getContext("2d")!;
  context.scale(dots, dots);
  new Hand(context, seed + 3).at(0, 0, size, draw);
  grain(context, dots);
  return canvas;
}

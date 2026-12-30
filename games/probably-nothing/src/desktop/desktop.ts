import "./desktop.css";
import { smoothstep } from "../engine/math.ts";
import { goToEnvelopePage } from "../envelope/address.ts";
import { isStill, keepSettings, setStill, type Settings, settingsHere } from "../settings.ts";
import { forgetEverything, lastTime } from "../together/last-time.ts";
import { drawCasing, drawPowerMark, glassIn, glassOfSet, lampSpot, type Opening, powerSpot } from "./casing.ts";
import { countOf, DESKTOP, FORGET, SETTINGS, SLOW, START_AGAIN, type Step, STEP_WORDS, STEPS } from "../story/desktop-words.ts";
import { type Corners, transformOnto } from "./corners.ts";
import { type Drawing, grain, Hand, INK } from "./hand.ts";
import { cornerAt, type Layout, layoutOf, makerSpot, seatOf, type Spot, tapeOf } from "./layout.ts";
import { sheetOf } from "./page-sheet.ts";
import { askingPage, type Page, settingsPage, settingsSize } from "./pages.ts";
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
/** Pixels. */
const FINGER = 44;
/** Milliseconds from the power button to the desktop: when each block of its name lands, how long it takes to fall, when it all gives way, and for how long. */
const STARTS = { lands: [260, 390, 520, 650, 780], falls: 240, gives: 1080, fades: 220 } as const;
/** The same in seconds, for whoever plays a note to each. */
export const BLOCKS_LAND = STARTS.lands.map((at) => at / 1000);
export const IS_ON_AFTER = (STARTS.gives + STARTS.fades) / 1000;
/** The frame takes the shape that it has in the room, and then it is that one. */
const TAKES_SHAPE = 650;
const FRAME_FADES = 180;
/** Keys that are no answer, or go somewhere else. Escape doesn't let a browser make sounds. */
const NOT_ANY_KEY = ["Escape", "Tab", "Shift", "Control", "Alt", "Meta", "CapsLock"];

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
 * The first screen: the toy television of the room, which runs Envio OS once somebody has turned it on. What is on its glass
 * is one drawing with real buttons laid over it. The same drawing goes onto the glass in the room, and the view goes back out of it.
 */
export class Desktop {
  readonly element = element("main", { className: "desktop" });
  /** `onPower` and `onStart` run inside the press itself, because only there may sound be switched on. */
  onPower: () => void = () => {};
  onPowerOff: () => void = () => {};
  onStart: () => void = () => {};
  /** Something else has been chosen about how it sounds or looks. */
  onChosen: (chosen: Settings) => void = () => {};
  onLanding: (index: number) => void = () => {};
  /** They have asked for all the rides from the beginning. */
  isFromTheStart = false;
  private readonly game = document.querySelector<HTMLElement>("#game")!;
  private readonly onShow: OnShow;
  /** Everything in it is placed in its own pixels. */
  private readonly glass = element("div", { className: "glass" });
  private readonly casing = element("canvas", { className: "casing" });
  private readonly power = named(element("button", { type: "button", className: "power" }), DESKTOP.turnOn);
  private readonly lamp = element("span", { className: "lamp" });
  /** Lies over the picture for as long as it is off, and lets a little of it through. */
  private readonly dark = element("canvas", { className: "dark" });
  private isOn = false;
  private readonly picture = element("canvas");
  private readonly sink = element("span", { className: "sink" });
  private readonly start = element("button", { type: "button", className: "start" }, element("span", { className: "breath" }, this.sink));
  private readonly status = element("p", { className: "status" });
  private readonly about = element("p", { className: "unseen" });
  private readonly again = element("button", { type: "button", textContent: DESKTOP.fromTheStart, className: "drawn", onclick: () => this.show("startAgain") });
  private readonly settings = element("button", { type: "button", textContent: DESKTOP.settings, className: "drawn", onclick: () => this.show("settings") });
  private readonly sound = element("button", { type: "button", className: "drawn", onclick: () => this.choose({ isSilent: !this.chosen.isSilent }) });
  private readonly maker = named(element("a", { href: "https://envio.dev", target: "_blank", rel: "noopener" }), DESKTOP.maker);
  private opening!: Opening;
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

  constructor(onShow: Omit<OnShow, "isSilent">) {
    this.onShow = { ...onShow, isSilent: this.chosen.isSilent };
    this.power.onclick = (event) => {
      event.stopPropagation();
      if (this.isOn) this.turnOff();
      else this.turnOn();
    };
    this.status.setAttribute("role", "status");
    this.start.onclick = () => this.press();
    this.glass.append(this.picture, element("h1", { className: "unseen", textContent: DESKTOP.title.join(" ") }), this.about, this.start, this.again, this.status, this.maker, this.sound, this.settings, this.dark);
    this.element.append(this.glass, this.casing, this.lamp, this.power);
    this.element.classList.add("is-off");
    // Anywhere will do.
    this.element.onclick = () => this.turnOn();
    this.element.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.page?.sheet.querySelector<HTMLButtonElement>("button:last-of-type")!.click();
      // The key that turned it on may still be down.
      if (event.repeat && event.key === "Enter") event.preventDefault();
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
    this.reachable();
    addEventListener("resize", this.arrange);
    addEventListener("keydown", this.anyKey);
  }
  focus(): void {
    (this.isOn ? this.start : this.power).focus({ preventScroll: true });
  }

  // ---- On and off ----

  private readonly anyKey = (event: KeyboardEvent): void => {
    if (this.isOn || this.element.inert || event.ctrlKey || event.metaKey || event.altKey || NOT_ANY_KEY.includes(event.key)) return;
    // Or it would go on to press what comes up.
    event.preventDefault();
    this.turnOn();
  };
  /** Only what can be used now can be reached with a key, or is read out. */
  private reachable(): void {
    for (const other of this.glass.children) if (other !== this.page?.sheet) (other as HTMLElement).inert = !this.isOn || this.page !== null;
    this.power.disabled = this.start.disabled;
    named(this.power, this.isOn ? DESKTOP.turnOff : DESKTOP.turnOn);
  }
  /** `isAtOnce` leaves out the start of the system, for somebody who has a card in front of it. */
  turnOn({ isAtOnce = false } = {}): void {
    if (this.isOn) return;
    this.isOn = true;
    const hadFocus = document.activeElement === this.power || document.activeElement === document.body;
    if (!isAtOnce) this.onPower();
    this.element.classList.replace("is-off", "is-on");
    const isUp = () => {
      this.reachable();
      if (hadFocus && !isAtOnce) this.focus();
    };
    this.dark.remove();
    if (isAtOnce || isStill()) return isUp();
    this.power.disabled = true;
    const boot = this.bootOf(this.layout);
    this.glass.append(boot);
    setTimeout(() => {
      boot.animate({ opacity: [1, 0] }, { duration: STARTS.fades, fill: "forwards" });
      setTimeout(() => {
        boot.remove();
        isUp();
      }, STARTS.fades);
    }, STARTS.gives);
  }
  private turnOff(): void {
    this.isOn = false;
    this.onPowerOff();
    this.putAway();
    this.element.classList.replace("is-on", "is-off");
    this.drawDark();
    this.glass.append(this.dark);
    this.reachable();
  }
  /** The name of the system falls into place, block by block. */
  private bootOf({ width, height }: Layout): HTMLElement {
    const size = Math.min(110, width / 7.4, height / 4);
    const [left, top] = [(width - size * 5.2) / 2, (height - size) / 2];
    const blocks = CARGO.map(([letter, color], i) => {
      const block = sprite(size, letterBlock(letter, color), i + 9);
      Object.assign(block.style, { left: `${left + i * size * 1.05}px`, top: `${top}px` });
      const delay = STARTS.lands[i]! - STARTS.falls;
      block.animate([
        { transform: `translateY(${-top - size * 1.2}px) rotate(${i % 2 ? 9 : -9}deg)`, easing: "ease-in" },
        { transform: "translateY(0) rotate(0)", offset: 0.75, easing: "ease-out" },
        { transform: `translateY(${-size * 0.09}px)`, offset: 0.88, easing: "ease-in" },
        { transform: "translateY(0)" },
      ], { duration: STARTS.falls * 1.35, delay, fill: "both" });
      return block;
    });
    return element("div", { className: "boot" }, ...blocks);
  }
  private drawDark(): void {
    const { layout: { width, height, isTall }, opening } = this;
    const dots = dotsPerPixel();
    Object.assign(this.dark, { width: Math.round(width * dots), height: Math.round(height * dots) });
    Object.assign(this.dark.style, { width: `${width}px`, height: `${height}px` });
    const context = this.dark.getContext("2d")!;
    context.scale(dots, dots);
    context.fillStyle = "#070a14e6";
    context.fillRect(0, 0, width, height);
    const glow = context.createRadialGradient(width / 2, height * 0.5, 0, width / 2, height * 0.5, Math.min(width, height) * 0.5);
    glow.addColorStop(0, "#f2c23024");
    glow.addColorStop(1, "#f2c23000");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);
    const hand = new Hand(context, 12);
    // Nothing may shine through where there is something to read.
    const hides = (y: number, across: number, down: number) => {
      context.save();
      context.translate(width / 2, y);
      context.scale(across, down);
      const shade = context.createRadialGradient(0, 0, 0.55, 0, 0, 1);
      shade.addColorStop(0, "#0b0f1a");
      shade.addColorStop(1, "#0b0f1a00");
      context.fillStyle = shade;
      context.fillRect(-1, -1, 2, 2);
      context.restore();
    };
    const letters = Math.min(44, Math.max(24, height * 0.062), (width - 40) / 8.4);
    const mark = Math.min(width, height) * 0.085;
    // Below the line under the title, which shines through.
    const middle = Math.max(height * (isTall ? 0.46 : 0.5), this.layout.about + this.layout.small * 2 + mark * 1.25);
    hides(middle + letters, Math.min(width * 0.62, letters * 7), Math.min(width, height) * 0.24 + letters);
    hides(height, letters * 3, letters * 3);
    drawPowerMark(context, width / 2, middle, mark, "#ffd08a");
    const line = middle + Math.min(width, height) * 0.15 + letters;
    hand.words(DESKTOP.pressToTurnOn, width / 2, line, letters, "#ffe3b0", { bold: 0.02 });
    // Down to the button on the frame, which is where one looks for it.
    const [from, to] = [line + letters * 0.6, height - Math.max(8, opening.radius * 0.14)];
    const tip = letters * 0.42;
    hand.line([[width / 2 + 3, Math.max(from, to - letters * 2.6)], [width / 2 - 4, (Math.max(from, to - letters * 2.6) + to) / 2], [width / 2, to]], "#ffd08a", 4).line([[width / 2 - tip, to - tip], [width / 2, to], [width / 2 + tip, to - tip]], "#ffd08a", 4);
  }

  // ---- What it shows ----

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
    const opening = (this.opening = glassIn({ width: innerWidth, height: innerHeight }));
    const layout = (this.layout = layoutOf(opening.width, opening.height, { hasObject: onShow.entrance !== null, isBack: onShow.isBack, corner: opening.radius }));
    put(this.glass, opening).style.clipPath = `inset(0 round ${opening.radius}px)`;
    drawCasing(this.casing, { width: innerWidth, height: innerHeight }, opening);
    const { y, height, ...along } = powerSpot(opening);
    // What is drawn of it can be lower than a finger, and has little room below.
    const [reaches, middle] = [Math.max(height, FINGER), y + height / 2];
    const top = Math.min(middle - reaches / 2, innerHeight - reaches);
    put(this.power, { ...along, y: top, height: reaches }).style.setProperty("--drawn", `${y - top}px 0 ${top + reaches - y - height}px`);
    put(this.lamp, lampSpot(opening));
    if (!this.isOn) this.drawDark();
    this.element.classList.toggle("is-low", layout.isLow);
    if (this.page) this.show(this.page.which);
    paint(this.picture, layout, onShow, false);
    if (this.last) paint(this.last, layout, onShow, true);
    this.about.textContent = onShow.about;
    named(this.start, `${letters} ${onShow.about}`);
    put(this.start, layout.start);
    Object.assign(this.status.style, { top: `${layout.status}px`, fontSize: `${layout.small}px` });
    put(this.settings, layout.settings);
    named(put(this.sound, layout.sound), onShow.isSilent ? DESKTOP.soundIsOff : DESKTOP.soundIsOn);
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
    this.turnOn({ isAtOnce: true });
    this.start.disabled = this.settings.disabled = this.sound.disabled = true;
    this.reachable();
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
  /** Everything is in, and only the last picture is left, exactly where the desktop was. `isBeforeSet`: the television itself stands behind it now, and takes over the frame. */
  async settle({ isBeforeSet = false } = {}): Promise<void> {
    await this.flights;
    this.stopTalking();
    if (!isStill()) await wait(FLIGHT);
    const { lastPicture } = this;
    this.glass.append(lastPicture);
    this.status.replaceChildren(DESKTOP.ready);
    this.status.className = "unseen";
    await lastPicture.animate({ opacity: [0, 1] }, isStill() ? 0 : SETTLES).finished;
    removeEventListener("resize", this.arrange);
    for (const other of [this.start, this.again, this.maker, this.sound, this.settings]) other.remove();
    removeEventListener("keydown", this.anyKey);
    if (isBeforeSet) await this.takeShape();
    this.game.inert = false;
    this.picture.remove();
  }
  /** The glass was as wide as the window. What is on it stays where it is, and the sides of the frame go to where the television has them. */
  private async takeShape(): Promise<void> {
    this.element.classList.add("is-hanging");
    const { opening, glass, casing } = this;
    const goal = glassOfSet(opening);
    const began = performance.now();
    for (let share = 0; share < 1; ) {
      share = Math.min(1, ((await new Promise<number>((done) => requestAnimationFrame(done))) - began) / TAKES_SHAPE);
      const way = smoothstep(0, 1, share);
      const between = (from: number, to: number) => from + (to - from) * way;
      const now = { ...opening, x: between(opening.x, goal.x), width: between(opening.width, goal.width), radius: between(opening.radius, goal.radius) };
      glass.style.clipPath = `inset(0 ${now.x - opening.x}px round ${now.radius}px)`;
      drawCasing(casing, { width: innerWidth, height: innerHeight }, now);
    }
    await Promise.all([casing, this.lamp].map((part) => part.animate({ opacity: [1, 0] }, { duration: FRAME_FADES, fill: "forwards" }).finished));
    casing.remove();
    this.lamp.remove();
    this.element.append(this.lastPicture);
    glass.remove();
  }
  /** Hangs the last picture in the room, with its corners there, in the pixels of the window. */
  hangOn(corners: Corners, opacity: number): void {
    const { lastPicture, layout: { tube } } = this;
    Object.assign(lastPicture.style, { left: "0", top: "0", transform: transformOnto(tube.width, tube.height, corners), opacity: String(opacity) });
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
    this.start.disabled = this.settings.disabled = this.sound.disabled = false;
    this.reachable();
    this.arrange();
    this.status.textContent = DESKTOP.failed;
    this.focus();
  }
  /** There is no way in, and why. It stands where the button was. */
  giveUp(reason: string): void {
    this.stopTalking();
    this.arrived = 0;
    this.settings.disabled = this.sound.disabled = false;
    this.arrange();
    this.start.hidden = true;
    this.status.textContent = reason;
    this.status.style.top = `${this.layout.start.y + this.layout.block / 2 - this.layout.small}px`;
  }
  private stopTalking(): void {
    for (const timer of [...this.patience, this.saying]) clearTimeout(timer);
    this.slowly = null;
  }

  // ---- The pages ----

  private choose(change: Partial<Settings>): void {
    Object.assign(this.chosen, change);
    keepSettings(change);
    setStill(this.chosen.isStill);
    this.onShow.isSilent = this.chosen.isSilent;
    this.arrange();
    this.onChosen(this.chosen);
  }
  private show(which: PageName): void {
    const pressed = this.page ? [...this.page.sheet.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement) : -1;
    const scrolled = this.page?.sheet.scrollTop ?? 0;
    this.putAway();
    const size = (which === "settings" ? settingsSize : (whole: { width: number; height: number }) => whole)({ width: this.layout.width, height: this.layout.height });
    const goBack = () => {
      if (which === "forget") return this.show("settings");
      this.putAway();
      (which === "settings" ? this.settings : this.again).focus({ preventScroll: true });
    };
    const page: Page =
      which === "settings"
        ? settingsPage(size, this.chosen, (change) => this.choose(change), [...(this.onShow.entrance ? [] : [{ text: SETTINGS.envelope, press: () => this.startEnvelope() }]), { text: SETTINGS.back, press: goBack }], lastTime() && (() => this.show("forget")))
        : which === "forget"
        ? askingPage(size, FORGET, () => {
            forgetEverything();
            location.reload();
          }, goBack)
        : askingPage(size, START_AGAIN, () => {
            this.putAway();
            this.isFromTheStart = true;
            this.press();
          }, goBack);
    const { radius } = this.opening;
    const { sheet, buttons } = sheetOf(page, size, Math.max(14, cornerAt(radius, tapeOf(size.height) * 0.3) + 6));
    this.glass.append(sheet);
    this.page = { which, sheet };
    this.reachable();
    sheet.scrollTop = scrolled;
    (buttons[pressed] ?? buttons.at(-1)!).focus({ preventScroll: true });
  }
  private startEnvelope(): void {
    goToEnvelopePage();
    this.putAway();
    this.press();
  }
  private putAway(): void {
    this.page?.sheet.remove();
    this.page = null;
    this.reachable();
  }
}
type PageName = "settings" | "startAgain" | "forget";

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

import "./note.css";
import type { GameAudio } from "../engine/audio.ts";
import { FONTS } from "../engine/text.ts";
import { POST_STAYED_UP, WAYS_BACK } from "../story/collapse-lines.ts";
import { isStill } from "../settings.ts";
import { measure } from "../together/measure.ts";
import { postOnX, shareLink, sharePicture, sharesPictures } from "../together/sharing.ts";
import type { CardId } from "./cards.ts";
import { cardLettering } from "./draw-card.ts";
import { NoteClock } from "./note-clock.ts";
import type { NotePictures } from "./note-drawing.ts";
import { foldsOf, type Icon, labelFrom, labelSize, LINE, MARGIN, noteLayout, type NoteLayout, opensUp, reallyOf, type WayPlace, type WidthOf } from "./note-layout.ts";
import { noteDrawn, sharedDrawn } from "./note-studio.ts";
import type { Marked } from "./score.ts";
import { isEnding, type NoteId, toldOn } from "./told.ts";
import { contextOf, placesOf } from "./wax.ts";

/** Back to shortly before, to a friend, from the beginning, on with their own story, back to where it was, or to whoever it is about. */
export type Way = "back" | "show" | "again" | "home" | "close" | "visit";
export interface WayOn {
  way: Way;
  text: string;
}
export interface NoteShown {
  card: NoteId;
  /** Of an ending. */
  score: Marked | null;
  found: readonly CardId[];
  /** They have had it in their hands before: it comes in open. */
  isOwned: boolean;
  /** At most three. The first is the biggest. */
  ways: readonly WayOn[];
  /** Over a room that goes on behind it, and not over the cloth. */
  isOverRoom?: boolean;
  url: string;
  /** What goes with it, and the whole post on X. The joke, if left out. */
  words?: { text: string; post: string };
  /** Where "visit" leads, in a tab of its own. */
  official?: string;
  /** Written in a corner of the picture. */
  address: string;
  audio: Pick<GameAudio, "scrape" | "unfold" | "key" | "tear">;
}

/** Paper is moved in poses, and each is held. */
const POSES = 12;
/** Seconds. It folds itself up, and is gone. */
const LEAVES = { folds: 0.5, flies: 0.4 };
const FINGER = { goes: 0.35, /** Two nudges, to put it straight. */ straightens: 0.3 };
const DART = { flies: 1.1, width: 300, height: 170 };
/** Seconds: a question can't be answered by the second half of a double click, and it isn't there for ever. */
const ASKS = { deafFor: 0.6, goesAfter: 6 };
/** Seconds that it says what has happened before it offers the next thing. */
const SAYS_FOR = 2.6;
/** Pictures that took longer than this were somebody looking at another tab. */
const LONGEST_STEP = 0.1;

const ICONS: Partial<Record<Way, Icon>> = { back: "back", home: "back", show: "dart" };
const between = (at: number) => Math.min(1, Math.max(0, at));
const eased = (at: number) => 1 - (1 - between(at)) ** 2;
const px = (length: number) => `${length}px`;

let ruler: CanvasRenderingContext2D | undefined;
const widthOf: WidthOf = (text) => {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = `400 100px ${FONTS.hand}`;
  return placesOf(text, (letter) => ruler!.measureText(letter).width).at(-1)! / 100;
};
function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, on: Element, look: Partial<HTMLElementTagNameMap[Tag]> = {}, style: Partial<CSSStyleDeclaration> = {}): HTMLElementTagNameMap[Tag] {
  const made = Object.assign(document.createElement(tag), look);
  Object.assign(made.style, style);
  on.append(made);
  return made;
}

/** The fingertip of whoever has broken it all, with the plaster that its hand wears. */
const FINGERTIP = `<svg viewBox="0 0 170 1000" aria-hidden="true"><g stroke="#4a2415" stroke-width="7" stroke-linejoin="round"><path d="M4 1010 C6 520 16 210 26 96 C32 34 58 8 88 8 C120 8 144 36 148 98 C156 214 160 520 168 1010 Z" fill="#ffcfae"/><path d="M54 84 C50 44 66 26 88 26 C110 26 124 44 120 84 C114 98 60 98 54 84 Z" fill="#fff8f2" stroke-width="5"/><path d="M10 128 L160 118 L162 184 L12 194 Z" fill="#f3e3c3"/><path d="M32 126 l20 -1 l2 66 l-20 1 Z M120 121 l20 -1 l2 66 l-20 1 Z" fill="#d9483b" stroke="none"/><path d="M76 123 l20 -1 l2 66 l-20 1 Z" fill="#2f9c95" stroke="none"/><path d="M10 128 L160 118 L162 184 L12 194 Z" fill="none"/><path d="M48 250 q36 12 72 0 M50 266 q34 10 68 0" fill="none" stroke-width="5"/></g></svg>`;

interface Panel {
  element: HTMLElement;
  /** The edge that it is held by. */
  held: "bottom" | "top" | "left";
}
interface Button {
  way: Way;
  text: string;
  place: WayPlace;
  element: HTMLButtonElement;
  label: HTMLElement;
}
interface Paper {
  layout: NoteLayout;
  size: { width: number; height: number };
  sheet: HTMLElement;
  panels: Panel[];
  buttons: Button[];
  /** From where it lies open to where it lies folded. */
  folded: { x: number; y: number };
  finger: { element: HTMLElement; width: number; /** Its tip, for a note that comes folded and for one that comes open. */ x: number; y: { folded: number; open: number } };
  dart: HTMLCanvasElement;
}

/**
 * One sheet of paper, folded as a letter that is passed under a desk. A finger pushes it in under the hem of the cloth. It is a part of the
 * page over the picture, so its words are words and its buttons are buttons.
 */
export class FoldedNote {
  private readonly shown: NoteShown;
  private readonly clock: NoteClock;
  private readonly element = document.createElement("section");
  private readonly stage = make("div", this.element, { className: "note-stage" });
  private readonly says = make("p", this.element, { className: "note-unseen" });
  private readonly title: HTMLElement;
  private paper!: Paper;
  private last = 0;
  private frame = 0;
  /** Seconds since one of the ways on was taken. */
  private leavingFor: number | null = null;
  private thrownFor: number | null = null;
  private asked: { button: Button; since: number } | null = null;
  private offersX = false;
  private picture: File | null = null;
  private resizing: ReturnType<typeof setTimeout> | undefined;
  private done!: (way: Way) => void;
  private taken: Way | null = null;

  /** Drawing it takes the better part of a second, and nothing else has to wait for that. */
  static async draw(shown: NoteShown): Promise<FoldedNote> {
    await cardLettering();
    const note = new FoldedNote(shown);
    note.paper = await note.fold();
    return note;
  }
  private constructor(shown: NoteShown) {
    this.shown = shown;
    this.clock = new NoteClock({ folds: foldsOf(shown.card).length - 2, isWhole: !isEnding(shown.card), isOwned: shown.isOwned, isStill: isStill() });
    const card = toldOn(shown.card);
    this.element.className = shown.isOverRoom ? "note is-over-room" : "note";
    this.title = make("h1", this.element, { className: "note-unseen", id: "note-title", tabIndex: -1, textContent: card.joke });
    make("p", this.element, { className: "note-unseen", id: "note-rest", textContent: card.rest });
    make("p", this.element, { className: "note-unseen", id: "note-drawing", textContent: `The drawing: ${card.drawing}${card.isPretend ? ` ${WAYS_BACK.pretend}` : ""}` });
    this.stage.before(this.title, ...this.element.querySelectorAll("p"));
    this.element.append(this.says);
    this.says.setAttribute("role", "status");
    for (const [name, value] of [["role", "dialog"], ["aria-modal", "true"], ["aria-labelledby", "note-title"], ["aria-describedby", "note-rest note-drawing note-really note-found"]] as const) this.element.setAttribute(name, value);
  }

  // ---- The paper ----

  private get windowSize(): { width: number; height: number } {
    return { width: innerWidth, height: innerHeight };
  }
  private async fold(): Promise<Paper> {
    const { card, score, found, isOwned, ways } = this.shown;
    const size = this.windowSize;
    const dots = Math.min(2, devicePixelRatio);
    const layout = noteLayout({ card: toldOn(card), score, ways: ways.map(({ way, text }) => ({ text, icon: ICONS[way] ?? null })), window: size, widthOf });
    return this.putTogether(layout, await noteDrawn({ card, layout, dots, found, isNew: !isOwned }), size, dots);
  }
  private putTogether(layout: NoteLayout, pictures: NotePictures, size: Paper["size"], dots: number): Paper {
    const { card, score } = this.shown;
    const { paper, page, words, cuts, cut, really, small, isWide } = layout;
    const sheet = document.createElement("div");
    sheet.className = "note-sheet";
    Object.assign(sheet.style, { left: px(paper.x), top: px(paper.y), width: px(paper.width), height: px(paper.height) });
    const panel = (x: number, y: number, width: number, from: number, to: number, picture: CanvasImageSource) => {
      const element = make("div", sheet, { className: "note-panel" }, { left: px(x), top: px(y + from), width: px(width), height: px(to - from) });
      const canvas = make("canvas", element, { width: Math.round(width * dots), height: Math.round((to - from) * dots) }, { width: px(width), height: px(to - from) });
      canvas.getContext("2d")!.drawImage(picture, 0, -Math.round(from * dots));
      return element;
    };
    const isUp = opensUp(card);
    const panels: Panel[] = [];
    for (let i = 1; i < cuts.length; i++) {
      const [from, to] = [Math.min(cuts[i - 1]!, cuts[i]!), Math.max(cuts[i - 1]!, cuts[i]!)];
      const element = panel(page.x, page.y, page.width, from, to, pictures.page);
      if (i > 1) {
        make("i", element, { className: "note-crease is-across" }, isUp ? { bottom: "0" } : { top: "0" });
        panels.push({ element, held: isUp ? "bottom" : "top" });
      }
    }
    const parts = (cut === 0 ? [[0, words.height]] : [[0, cut], [cut, words.height]]) as [number, number][];
    const pages = parts.map(([from, to], i) => {
      const element = panel(words.x, words.y, words.width, from, to, pictures.words);
      if (isWide) make("i", element, { className: "note-crease is-down" });
      if (i > 0 || !isWide) make("i", element, { className: "note-crease is-across" }, { top: "0" });
      panels.push({ element, held: isWide && i === 0 ? "left" : "top" });
      return element;
    });
    const inside = pages.at(-1)!;
    if (pages[1]) pages[0]!.ariaHidden = "true";
    make("p", inside, { className: "note-really", id: "note-really", textContent: reallyOf(toldOn(card)) }, { left: px(MARGIN), top: px(really.y - cut), width: px(really.width), fontSize: px(really.letters), lineHeight: String(LINE.really) });
    if (small) make("p", inside, { className: "note-small", id: "note-found", textContent: toldOn(card).smallPrint! }, { left: px(MARGIN), top: px(small.y), width: px(small.width), fontSize: px(small.letters), lineHeight: String(LINE.small) });
    if (score) make("p", inside, { className: "note-unseen", id: "note-found", textContent: WAYS_BACK.cards(score.cards, score.of) });
    if (layout.score) make("p", inside, { className: "note-score", textContent: layout.score.lines.join("\n") }, { left: px(MARGIN), top: px(layout.score.y - cut), fontSize: px(layout.score.letters), lineHeight: String(LINE.score) });
    const buttons = this.shown.ways.map(({ way, text }, i): Button => {
      const place = layout.ways[i]!;
      const element = make("button", inside, { type: "button", disabled: true, onclick: () => this.take(button) }, { left: px(place.x), top: px(place.y - cut), width: px(place.width), height: px(place.height) });
      const canvas = make("canvas", element, { width: Math.round(place.width * dots), height: Math.round(place.height * dots) }, { width: "100%", height: "100%" });
      canvas.getContext("2d")!.drawImage(pictures.ways[i]!, 0, 0);
      const button: Button = { way, text, place, element, label: make("span", element) };
      this.write(button, [text]);
      return button;
    });

    const outside = [cuts[0]!, cuts[1]!];
    // On a tall screen it is lower down, or the finger would be a pole.
    const folded = { x: isWide ? (paper.width - page.width) / 2 : 0, y: isWide ? size.height * 0.445 - paper.y - (outside[0]! + outside[1]!) / 2 : size.height * 0.72 - paper.y - Math.max(...outside) };
    const width = isWide ? Math.min(132, size.height * 0.2) : Math.min(132, size.width * 0.27);
    const element = document.createElement("div");
    element.className = "note-finger";
    element.innerHTML = FINGERTIP;
    element.style.width = px(width);
    const dart = Object.assign(document.createElement("canvas"), { className: "note-dart", width: DART.width, height: DART.height });
    drawDart(dart, pictures.page, page.width * dots);
    return { layout, size, sheet, panels, buttons, folded, finger: { element, width, x: (size.width - width) / 2, y: { folded: paper.y + folded.y + Math.max(...outside), open: paper.y + paper.height } }, dart };
  }
  private write({ element, label, place, way }: Button, lines: readonly string[], isAcross = false): void {
    const icon = way === "again" ? null : place.icon;
    const width = isAcross ? this.paper.layout.really.width : place.width;
    label.textContent = lines.join("\n");
    element.style.fontSize = px(labelSize(lines, { width, height: place.height }, icon, widthOf));
    element.style.padding = `0 ${px(place.height * 0.2)} 0 ${px(labelFrom(icon, place.height))}`;
  }
  private lay(paper: Paper): void {
    this.paper = paper;
    this.stage.replaceChildren(paper.sheet, paper.finger.element, paper.dart);
  }

  // ---- What it does ----

  /** Pushes it in. Resolves once somebody has taken one of the ways on, and it has gone again. */
  async open(): Promise<Way> {
    const { width, height } = this.windowSize;
    if (width !== this.paper.size.width || height !== this.paper.size.height) this.paper = await this.fold();
    this.lay(this.paper);
    document.body.append(this.element);
    const game = document.querySelector<HTMLElement>("#game");
    if (game) game.inert = true;
    addEventListener("keydown", this.onKey, true);
    addEventListener("resize", this.onResize);
    this.element.onclick = this.onPress;
    this.title.focus({ preventScroll: true });
    void this.getPictureReady();
    this.last = performance.now();
    this.show(0);
    this.frame = requestAnimationFrame(this.step);
    const way = await new Promise<Way>((done) => (this.done = done));
    this.remove();
    if (game) {
      game.inert = false;
      game.focus({ preventScroll: true });
    }
    return way;
  }
  /** Out of the page, whatever it was doing. */
  remove(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.resizing);
    removeEventListener("keydown", this.onKey, true);
    removeEventListener("resize", this.onResize);
    this.element.remove();
  }
  /** For tests, and for whoever plays by itself: as if it had been pressed. */
  choose(way: Way): void {
    this.clock.finish();
    if (this.taken) return;
    this.taken = way;
    this.leavingFor = 0;
  }

  private readonly onResize = (): void => {
    clearTimeout(this.resizing);
    this.resizing = setTimeout(async () => {
      const paper = await this.fold();
      if (!this.element.isConnected) return;
      const focused = this.paper.buttons.findIndex(({ element }) => element === document.activeElement);
      [this.asked, this.offersX] = [null, false];
      this.lay(paper);
      this.show(0);
      paper.buttons[focused]?.element.focus({ preventScroll: true });
    }, 200);
  };
  private readonly onPress = ({ target }: Event): void => {
    if (!this.clock.isReady) return this.clock.press();
    const close = this.paper.buttons.find(({ way }) => way === "close");
    if (close && !this.paper.sheet.contains(target as Node)) this.take(close);
  };
  /** The game listens to every key as well, and would drive off. */
  private readonly onKey = (event: KeyboardEvent): void => {
    const { target, key } = event;
    if (target instanceof Element && target.closest(".paper-note")) return;
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { isReady } = this.clock;
    if (key === "Tab") {
      event.preventDefault();
      const all = this.paper.buttons.map(({ element }) => element).filter(({ disabled, style }) => !disabled && style.visibility !== "hidden");
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      all.at(event.shiftKey ? (at < 0 ? -1 : at - 1) : (at + 1) % all.length)?.focus({ preventScroll: true });
    } else if (key === "Enter" || key === " ") {
      if (isReady && !event.repeat && target instanceof HTMLButtonElement) return;
      event.preventDefault();
      if (!event.repeat) this.clock.press();
    } else if (key === "Escape") {
      const close = this.paper.buttons.find(({ way }) => way === "close");
      if (isReady && close) this.take(close);
      else this.clock.press();
    }
  };

  private take(button: Button): void {
    if (!this.clock.isReady || this.taken) return;
    const { audio } = this.shown;
    audio.key();
    if (button.way === "show") return this.showSomebody(button);
    if (button.way === "visit") return void window.open(this.shown.official, "_blank", "noopener,noreferrer");
    if (button.way === "again" && !this.asked) return this.ask(button);
    if (button.way === "again" && this.asked!.since < ASKS.deafFor) return;
    this.taken = button.way;
    this.leavingFor = 0;
    if (!this.clock.isStill) audio.tear(0.3, 1.5);
  }
  /** Over the whole row, so that the question is as big as what may come of it, and its neighbour can't be hit by mistake. */
  private ask(button: Button): void {
    this.asked = { button, since: 0 };
    this.spread(button, true);
    this.write(button, WAYS_BACK.areYouSure, true);
    this.says.textContent = WAYS_BACK.areYouSure.join(" ");
  }
  private stopAsking(): void {
    const { button } = this.asked!;
    this.asked = null;
    this.spread(button, false);
    this.write(button, [button.text]);
    this.says.textContent = "";
  }
  private spread({ element, place }: Button, isAcross: boolean): void {
    Object.assign(element.style, { left: px(isAcross ? MARGIN : place.x), width: px(isAcross ? this.paper.layout.really.width : place.width) });
    for (const other of this.paper.buttons) if (other.element !== element && other.place.y === place.y) other.element.style.visibility = isAcross ? "hidden" : "";
  }

  // ---- To a friend ----

  /** A browser that waits for a picture forgets that anything was pressed. On a computer the link brings its own. */
  private async getPictureReady(): Promise<void> {
    if (!sharesPictures()) return;
    const { card, address, score } = this.shown;
    const blob = await sharedDrawn({ card, address, score });
    this.picture = blob && new File([blob], `probably-nothing-${card}.png`, { type: "image/png" });
  }
  private showSomebody(button: Button): void {
    const { card, url } = this.shown;
    const text = this.shown.words?.text ?? (card === "stayed-up" ? POST_STAYED_UP : toldOn(card).joke);
    if (this.offersX) {
      this.offersX = false;
      window.open(this.shown.words?.post ?? postOnX({ text, url }), "_blank", "noopener,noreferrer");
      return this.write(button, [button.text]);
    }
    if (isEnding(card)) measure({ what: "shared-card", card });
    const sent = this.picture ? sharePicture({ file: this.picture, url, text }) : shareLink({ url, text });
    void sent.then((outcome) => {
      if (outcome === "cancelled" || outcome === "shown") return;
      this.thrownFor = 0;
      const said = { shared: WAYS_BACK.gone, copied: WAYS_BACK.copied, saved: WAYS_BACK.saved }[outcome];
      this.says.textContent = said;
      const { buttons } = this.paper;
      const now = buttons.find(({ way }) => way === "show")!;
      this.write(now, [said]);
      setTimeout(() => {
        // The window may have changed its shape since.
        if (this.paper.buttons !== buttons) return;
        this.offersX = outcome === "copied";
        this.write(now, [this.offersX ? WAYS_BACK.onX : now.text]);
      }, SAYS_FOR * 1000);
    });
  }

  // ---- Every frame ----

  private readonly step = (now: number): void => {
    const dt = between((now - this.last) / 1000 / LONGEST_STEP) * LONGEST_STEP;
    this.last = now;
    this.show(dt);
    if (this.leavingFor !== null && this.leavingFor >= (this.clock.isStill ? 0 : LEAVES.folds + LEAVES.flies)) return this.done(this.taken!);
    this.frame = requestAnimationFrame(this.step);
  };
  private show(dt: number): void {
    const { clock, shown: { audio } } = this;
    for (const beat of clock.advance(dt)) {
      if (beat.what === "slides") audio.scrape(0.7);
      else {
        const ofDrawing = foldsOf(this.shown.card).length - 2;
        if (beat.fold < ofDrawing) audio.unfold(1 + beat.fold * 0.28);
        else audio.unfold(beat.fold === ofDrawing ? 0.7 : 0.55, 0.6);
      }
    }
    if (this.asked && (this.asked.since += dt) > ASKS.goesAfter) this.stopAsking();
    if (this.leavingFor !== null) this.leavingFor += dt;
    if (this.thrownFor !== null) this.thrownFor += dt;
    for (const { element } of this.paper.buttons) if (element.disabled === clock.isReady) element.disabled = !clock.isReady;
    this.pose();
  }
  private pose(): void {
    const { clock, paper: { sheet, panels, folded, finger, layout, size, dart }, shown: { isOwned } } = this;
    const held = (at: number) => (clock.isStill ? at : Math.floor(at * POSES + 0.001) / POSES);
    const leaving = held(this.leavingFor ?? 0);
    const folding = between(leaving / LEAVES.folds);
    const flying = between((leaving - LEAVES.folds) / LEAVES.flies) ** 2;
    const slid = eased(held(clock.arrived * 0.5) / 0.5);
    const straight = clock.isStill ? 1 : eased(held(clock.lainFor) / FINGER.straightens);
    const spread = clock.isStill ? Number(clock.isOpen) : isOwned ? 1 : eased(held(clock.openFor) / 0.6);
    const back = 1 - spread * (1 - folding);
    const below = (1 - slid) * size.height * 1.05;
    sheet.style.transform = `translate(${folded.x * back}px, ${folded.y * back + below - flying * (size.height + layout.paper.height)}px) rotate(${(1 - straight) * -5 - back * 0.8}deg) scale(${1 - flying * 0.5})`;
    sheet.style.visibility = slid > 0 ? "visible" : "hidden";
    for (const [i, { element, held: edge }] of panels.entries()) {
      let open = clock.opened[i]!;
      if (folding > 0) open = Math.min(open, between((1 - folding) * panels.length - i));
      // The last bit of the way it is held up to the light.
      const angle = open >= 1 ? 0 : 100 - 100 * (clock.isStill ? open : held(open)) ** 1.15;
      element.style.visibility = open <= 0 || slid <= 0 ? "hidden" : "visible";
      element.style.transformOrigin = { bottom: "50% 100%", top: "50% 0", left: "0 50%" }[edge];
      element.style.transform = angle ? { bottom: `rotateX(${angle}deg)`, top: `rotateX(${-angle}deg)`, left: `rotateY(${angle}deg)` }[edge] : "none";
      element.style.setProperty("--turned", String((angle / 90) * 0.42));
    }
    const nudge = clock.isStill ? 0 : Math.max(0, Math.sin(between(held(clock.lainFor) / FINGER.straightens) * Math.PI)) * 12;
    const gone = clock.isStill ? 1 : isOwned ? eased(held(clock.lainFor) / FINGER.goes) : clock.isOpen ? eased(held(clock.openFor) / FINGER.goes) : 0;
    finger.element.style.transform = `translate(${finger.x}px, ${(isOwned ? finger.y.open : finger.y.folded) - 9 - nudge + below + gone * size.height}px) rotate(${(1 - straight) * 6}deg)`;
    finger.element.style.visibility = slid > 0 && gone < 1 ? "visible" : "hidden";
    const thrown = this.thrownFor === null || clock.isStill ? 0 : held(this.thrownFor) / DART.flies;
    dart.style.visibility = thrown > 0 && thrown < 1 ? "visible" : "hidden";
    dart.style.transform = `translate(${size.width * (0.4 + thrown * 0.65)}px, ${size.height * (0.62 - thrown * 0.85 + Math.sin(thrown * 6) * 0.03)}px) rotate(${-8 - thrown * 14}deg) scale(${0.6 + Math.sin(thrown * Math.PI) * 0.4})`;
  }
}

/** Folded out of a copy of the drawing, so there is some of it on one wing. */
function drawDart(canvas: HTMLCanvasElement, page: CanvasImageSource, width: number): void {
  const context = contextOf(canvas);
  const wing = (points: readonly (readonly [number, number])[], fill: string | null) => {
    context.beginPath();
    for (const [x, y] of points) context.lineTo(x, y);
    context.closePath();
    if (fill) context.fillStyle = fill;
    context.save();
    if (fill) context.fill();
    else {
      context.clip();
      context.rotate(-0.3);
      context.drawImage(page, 0, 0, width, width * 0.75, -40, 0, 330, 248);
    }
    context.restore();
    context.stroke();
  };
  Object.assign(context, { strokeStyle: "#2f2925", lineWidth: 4, lineJoin: "round" });
  wing([[4, 74], [294, 8], [112, 104]], null);
  wing([[112, 104], [294, 8], [128, 164]], "#d9caa6");
  wing([[294, 8], [142, 114], [196, 156]], "#fbf4e2");
}

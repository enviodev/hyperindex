import "./card.css";
import type { GameAudio } from "../engine/audio.ts";
import { isStill } from "../settings.ts";
import { ON_A_CARD } from "../story/card-words.ts";
import { measure } from "../together/measure.ts";
import { copyLink, hasShareSheet, openTab, shareInMenu, sharePicture, sharesPictures } from "../together/sharing.ts";
import type { CardId } from "../collapse/cards.ts";
import { backOf, type BackWords } from "./back-words.ts";
import { type Beat, CardClock, type CardComes } from "./card-clock.ts";
import { cardFile } from "./front.ts";
import { HeldCard, make } from "./held-card.ts";
import { isEnding, wordsAlong } from "./sending.ts";
import { inOneLine, type LinkId, LINKS } from "./words.ts";

/** Back to shortly before, from the beginning, on with their own story, or back to where it was. */
export type Way = "back" | "again" | "home" | "close";
export interface WayOn {
  way: Way;
  text: string;
}
export interface CardShown {
  card: LinkId;
  comes: CardComes;
  /** The way on, on the yellow button. Whoever came by a link has none yet: for them there is `start`. */
  on: WayOn | null;
  /** On a quiet line below. */
  also?: WayOn;
  /** In place of all that, for somebody who came by a link. Runs inside the press itself, because only there may sound be switched on. */
  start?: { text: string; press(): void; below: string };
  /** Of an ending, out of 100. */
  score?: number;
  /** A picture that somebody has just taken, in place of the front. There is nothing on its back. */
  photo?: { file: File; alt: string };
  /** What is behind it: the cloth, a place that goes on, or only a color. */
  over: "cloth" | "place" | "color";
  url: string;
  /** Where it hangs, in pixels of the page, if that can be seen. */
  home?: () => { x: number; y: number; width: number } | null;
  audio: Pick<GameAudio, "scrape" | "unfold" | "key" | "tear">;
}

/** Seconds that a button says what has happened. */
const ANSWERS_FOR = 2.6;
/** Seconds: a question can't be answered by the second half of a double click. */
const DEAF_FOR = 0.6;
const LEAVES = 0.4;
/** Seconds that a card waits for its picture before it comes without one. */
const WAITS_FOR_PICTURE = 2;
/** Pictures that took longer than this were somebody looking at another tab. */
const LONGEST_STEP = 0.1;
/** Whichever buttons there are just now. */
type Shows = "front" | "back" | "share" | "question";
type Look = "red" | "cream" | "yellow";
const ARROWS: Record<string, readonly [right: number, down: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const isInFrame = () => window.parent !== window;

/**
 * A card over the game, or over nothing yet, with all that can be done with it: the same for endings, toys, masks, shops and links. It is a
 * part of the page, so its words are words and its buttons are buttons.
 */
export class CardPage {
  private readonly shown: CardShown;
  private readonly clock: CardClock;
  private readonly held: HeldCard;
  private readonly back: BackWords | null;
  private readonly words: { text: string; post: string };
  private readonly element = make("dialog", "card-page");
  private readonly title: HTMLElement;
  private readonly buttons = make("div", "card-buttons");
  private readonly says = make("p", "card-unseen");
  /** It is on the page. */
  onShown: () => void = () => {};
  private isGone = false;
  private shows: Shows = "front";
  private file: File | null = null;
  private isFetching = false;
  private startSays: { text: string; isBusy: boolean };
  private questionSince = 0;
  private last = 0;
  private frame = 0;
  private taken: Way | null = null;
  private leavingFor = 0;
  private done: (way: Way) => void = () => {};

  constructor(shown: CardShown) {
    this.shown = shown;
    const { card, comes, photo, url, score, over, start } = shown;
    this.back = photo ? null : backOf(card);
    this.words = wordsAlong(card, url, Math.floor(Math.random() * 4));
    this.clock = new CardClock({ comes, isStill: isStill() });
    this.held = new HeldCard({ id: card, back: this.back, score: score ?? null, photo: photo ? { url: URL.createObjectURL(photo.file), alt: photo.alt } : null, isPushedIn: over === "cloth" }, isStill());
    this.startSays = { text: start?.text ?? "", isBusy: false };
    this.title = make("h1", "card-unseen", photo ? photo.alt : inOneLine(LINKS[card].picture.title));
    Object.assign(this.title, { id: "card-title", tabIndex: -1 });
    this.says.setAttribute("role", "status");
    this.element.setAttribute("aria-labelledby", "card-title");
    Object.assign(this.element.dataset, { card, over });
    this.element.style.setProperty("--ground", LINKS[card].ground);
    this.element.append(this.title, this.held.element, make("div", "card-below", this.buttons, ...(start ? [make("p", "card-from", start.below)] : [])), this.says);
    this.buttons.setAttribute("role", "group");
    this.buttons.hidden = true;
    this.file = photo?.file ?? null;
    this.hang();
    this.listen();
    // Have it before anything is pressed: a browser that waits for a picture forgets the press.
    void this.fetchFile();
  }

  // ---- What can be pressed ----

  private button(text: string, look: Look | "quiet", press: () => void, isWide = false): HTMLButtonElement {
    const made = make("button", `card-button is-${look}${isWide ? " is-wide" : ""}`, make("span", "", text));
    made.type = "button";
    made.onclick = press;
    return made;
  }
  /** The browser opens it, and then knows nothing of this page. */
  private link(text: string, url: string, look: Look): HTMLAnchorElement {
    const made = make("a", `card-button is-${look} is-wide`, make("span", "", text));
    Object.assign(made, { href: url, target: "_blank", rel: "noopener noreferrer" });
    made.onclick = (event) => {
      this.shown.audio.key();
      if (!isInFrame()) return;
      // Some frames may open nothing, and the browser wouldn't say so.
      event.preventDefault();
      openTab(url);
    };
    return made;
  }
  private hang(): void {
    const { shown: { on, also, start, photo }, back, buttons } = this;
    const pressed = (press: () => void) => () => {
      this.shown.audio.key();
      press();
    };
    const goOn = on ? [this.button(on.text, "yellow", pressed(() => this.leave(on.way)))] : [];
    const play = () => {
      const made = this.button(this.startSays.text, "red", () => start!.press(), true);
      made.disabled = this.startSays.isBusy;
      return made;
    };
    const sets: Record<Shows, () => HTMLElement[]> = {
      front: () => [
        start ? play() : this.button(ON_A_CARD.share, "red", pressed(() => void this.share()), true),
        ...(back ? [this.button(ON_A_CARD.learnMore, "cream", () => this.turn(), start !== undefined)] : []),
        ...(photo ? [this.pictureButton("cream")] : []),
        ...goOn,
        ...(also ? [this.button(also.text, "quiet", pressed(() => (also.way === "again" ? this.ask() : this.leave(also.way))), true)] : []),
      ],
      back: () => [
        ...(start ? [play()] : []),
        ...(back?.source ? [this.link(ON_A_CARD.readMore(back.source.text), back.source.url, start ? "cream" : "red")] : []),
        this.button(ON_A_CARD.turnBack, "cream", () => this.turn(), start !== undefined),
        ...goOn,
      ],
      share: () => {
        const onX = this.link(ON_A_CARD.onX, this.words.post, "red");
        onX.classList.remove("is-wide");
        const close = this.button("", "cream", pressed(() => this.change("front")));
        close.classList.add("is-round");
        close.setAttribute("aria-label", ON_A_CARD.closeChoices);
        return [make("div", "card-row", onX, close), this.answering(ON_A_CARD.copyLink, "cream", async () => ((await copyLink(this.shown.url)) === "copied" ? ON_A_CARD.copied : null)), this.pictureButton("yellow")];
      },
      question: () => [
        make("p", "card-question", make("b", "", ON_A_CARD.areYouSure[0]), ` ${ON_A_CARD.areYouSure[1]}`),
        this.button(ON_A_CARD.yes, "red", () => {
          if (performance.now() - this.questionSince > DEAF_FOR * 1000) this.leave("again");
        }),
        this.button(ON_A_CARD.no, "cream", pressed(() => this.change("front"))),
      ],
    };
    buttons.replaceChildren(...sets[this.shows]());
  }
  /** One that says for a moment what has come of it. It never turns into another one. */
  private answering(text: string, look: Look, press: () => Promise<string | null>): HTMLButtonElement {
    const made = this.button(text, look, () => {
      this.shown.audio.key();
      void press().then((answer) => {
        if (!answer) return;
        this.says.textContent = answer;
        const words = made.querySelector("span")!;
        words.textContent = answer;
        setTimeout(() => {
          if (words.textContent === answer) words.textContent = text;
          if (this.says.textContent === answer) this.says.textContent = "";
        }, ANSWERS_FOR * 1000);
      });
    });
    return made;
  }
  private pictureButton(look: Look): HTMLButtonElement {
    const text = sharesPictures() ? ON_A_CARD.send : ON_A_CARD.save;
    const made = this.answering(text, look, async () => {
      if (!this.file) {
        await this.fetchFile();
        return this.file ? null : ON_A_CARD.noPicture;
      }
      return { shared: ON_A_CARD.gone, saved: ON_A_CARD.saved, cancelled: null }[await sharePicture({ file: this.file })];
    });
    made.dataset["picture"] = text;
    if (this.isFetching) this.wait(made);
    return made;
  }
  /** A button for a picture that isn't there says so, and can't be pressed until it is or can't be had. */
  private wait(button: HTMLButtonElement): void {
    button.disabled = this.isFetching;
    button.querySelector("span")!.textContent = this.isFetching ? ON_A_CARD.oneMoment : button.dataset["picture"]!;
  }
  private async fetchFile(): Promise<void> {
    if (this.file || this.isFetching) return;
    this.isFetching = true;
    const sayHowFar = () => this.buttons.querySelectorAll<HTMLButtonElement>("[data-picture]").forEach((button) => this.wait(button));
    sayHowFar();
    this.file = await cardFile(this.shown.card, this.shown.score ?? null).catch(() => null);
    this.isFetching = false;
    sayHowFar();
  }

  /** `focus` is on what somebody with keys has next, or is on the first there is. */
  private change(shows: Shows, focus?: string): void {
    this.shows = shows;
    this.hang();
    const all = [...this.buttons.querySelectorAll<HTMLElement>("button, a")];
    (all.find(({ textContent }) => textContent === focus) ?? all[0])?.focus({ preventScroll: true });
  }
  private turn(): void {
    if (!this.back || !this.clock.isReady || this.taken) return;
    this.held.turn();
    this.shown.audio.unfold(1, 0.7);
    this.change(this.held.isTurned ? "back" : "front", ON_A_CARD.learnMore);
    if (this.held.isTurned) this.held.heading.focus({ preventScroll: true });
  }
  private ask(): void {
    this.questionSince = performance.now();
    // Not on the answer that can't be taken back.
    this.change("question", ON_A_CARD.no);
    this.says.textContent = ON_A_CARD.areYouSure.join(" ");
  }
  /** The menu of a phone, with the link: its preview is this picture, and leads here. A picture of their own has no link that shows it, so it goes itself. Without a menu, or where it was closed, there are three choices. */
  private async share(): Promise<void> {
    const { shown: { card, url, photo }, words: { text } } = this;
    if (isEnding(card)) measure({ what: "shared-card", card: card as CardId });
    const outcome = photo && sharesPictures() ? await sharePicture({ file: photo.file, words: { url, text } }) : hasShareSheet() ? await shareInMenu({ url, text }) : "none";
    if (this.taken || !this.element.isConnected || this.shows !== "front") return;
    if (outcome !== "shared") return this.change("share");
    this.says.textContent = ON_A_CARD.gone;
    const words = this.buttons.querySelector("span")!;
    words.textContent = ON_A_CARD.gone;
    setTimeout(() => (words.textContent = ON_A_CARD.share), ANSWERS_FOR * 1000);
  }

  // ---- What it does ----

  /** Resolves once somebody has taken one of the ways on, and it has gone again. */
  async open(): Promise<Way> {
    await Promise.race([this.held.hasPicture(), new Promise((done) => setTimeout(done, WAITS_FOR_PICTURE * 1000))]);
    const way = new Promise<Way>((done) => (this.done = done));
    // Whoever opened it is gone.
    if (this.isGone) return way;
    this.lay();
    const chosen = await way;
    this.remove();
    document.querySelector<HTMLElement>("#game")?.focus({ preventScroll: true });
    return chosen;
  }
  /** Shows it now. In a frame the page around it has the focus, and somebody may be reading there, so there it takes none. */
  lay(takesFocus = true): void {
    document.body.append(this.element);
    if (takesFocus) {
      this.element.showModal();
      this.title.focus({ preventScroll: true });
    } else this.element.open = true;
    this.onShown();
    addEventListener("keydown", this.onKey, true);
    this.last = performance.now();
    this.draw(0);
    this.wake();
  }
  /** For whoever laid it there and never waited for a way on. */
  dismiss(): Promise<void> {
    return new Promise((gone) => {
      this.done = () => {
        this.remove();
        gone();
      };
      this.leave("close");
    });
  }
  /** Out of the page, whatever it was doing. */
  remove(): void {
    this.isGone = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    removeEventListener("keydown", this.onKey, true);
    this.element.onclose = null;
    this.element.remove();
    const picture = this.element.querySelector("img")!.src;
    if (picture.startsWith("blob:")) URL.revokeObjectURL(picture);
  }
  /** For tests, and for whoever plays by itself: as if it had been pressed. */
  choose(way: Way): void {
    this.clock.finish();
    this.leave(way);
  }
  /** On the button of somebody who came by a link: that it is on its way, or how it went. */
  sayOnStart(text: string, isBusy: boolean): void {
    this.startSays = { text, isBusy };
    const hadFocus = this.buttons.contains(document.activeElement);
    this.hang();
    this.says.textContent = text;
    if (hadFocus || !isBusy) this.buttons.querySelector<HTMLElement>("button:enabled")?.focus({ preventScroll: true });
  }
  private leave(way: Way): void {
    if (this.taken) return;
    this.taken = way;
    this.wake();
  }

  private listen(): void {
    const { element, held } = this;
    held.onMove = () => this.wake();
    held.onPress = () => (this.clock.isReady ? this.turn() : this.press());
    held.pull.onclick = () => this.press();
    element.addEventListener("click", (event) => {
      // What was pressed may be gone from the page by now.
      const isOn = event.composedPath();
      if (isOn.includes(held.element) || isOn.includes(this.buttons)) return;
      if (!this.clock.isReady) return this.press();
      this.stepBack();
    });
    // The way back of a phone. The browser may close it all the same.
    element.oncancel = (event) => {
      event.preventDefault();
      this.stepBack();
    };
    element.onclose = () => {
      if (!element.isConnected || this.taken) return;
      element.showModal();
      this.stepBack();
    };
    // The game listens to these as well.
    for (const kind of ["pointerdown", "pointerup", "wheel"] as const) element.addEventListener(kind, (event) => event.stopPropagation());
  }
  private press(): void {
    this.act(this.clock.press());
    this.wake();
  }
  /** From the choices to the card, and from the card to where it was. Not from an ending: nothing happens there by accident. */
  private stepBack(): void {
    if (!this.clock.isReady || this.taken) return;
    if (this.shows === "share" || this.shows === "question") return this.change("front");
    if (this.shown.on?.way === "close") return this.leave("close");
    if (this.shows === "back") this.turn();
  }
  /** The game listens to every key as well, and would drive off. */
  private readonly onKey = (event: KeyboardEvent): void => {
    const { target, key } = event;
    if (target instanceof Element && target.closest(".paper-note")) return;
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { isReady } = this.clock;
    const arrow = ARROWS[key];
    if (key === "Escape") {
      event.preventDefault();
      if (isReady) this.stepBack();
      else this.press();
    } else if (key === "Enter" || key === " ") {
      if (isReady && !event.repeat) return;
      event.preventDefault();
      if (!event.repeat) this.press();
    } else if (arrow && isReady && !(this.held.isTurned && arrow[1] !== 0)) {
      event.preventDefault();
      this.held.nudge(...arrow);
    }
  };

  // ---- Every frame, while something moves ----

  private wake(): void {
    if (this.frame !== 0 || !this.element.isConnected) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }
  private readonly step = (now: number): void => {
    this.frame = 0;
    const dt = Math.min(LONGEST_STEP, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.act(this.clock.advance(dt));
    if (this.taken) this.leavingFor += dt;
    const isMoving = this.draw(dt);
    if (this.taken && this.leavingFor >= (isStill() ? 0 : LEAVES)) return this.done(this.taken);
    if (isMoving || this.taken || !this.clock.isReady) this.frame = requestAnimationFrame(this.step);
  };
  private act(beats: Beat[]): void {
    const { audio } = this.shown;
    for (const beat of beats) {
      if (beat === "comes") audio.scrape(0.7);
      else audio.tear(0.7);
    }
  }
  private draw(dt: number): boolean {
    const { clock, buttons, held, element } = this;
    if (buttons.hidden === clock.isReady) {
      const hadPull = document.activeElement === held.pull;
      buttons.hidden = !clock.isReady;
      if (hadPull) this.title.focus({ preventScroll: true });
    }
    element.classList.toggle("is-leaving", this.taken !== null);
    const gone = this.taken && !isStill() ? Math.min(1, this.leavingFor / LEAVES) : 0;
    return held.show(clock, dt, { gone, home: gone > 0 ? (this.shown.home?.() ?? null) : null });
  }
}

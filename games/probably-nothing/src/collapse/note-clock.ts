/** Seconds from the moment that the cloth has landed. */
const ARRIVES = { slides: 0.15, takes: 0.5, /** Whoever was still hammering has seen it by then. */ hears: 0.8, liftsAFlap: 1.4, opensItself: 2, ownedCanBePressed: 0.7 };
/** Seconds from the moment that it is opened. */
const OPENS = { drawing: 0.9, each: 0.25, /** Between two folds, at most: one of them may be worth a look. */ apart: 0.55, punchline: 1.4, rest: 2.1, words: 0.25, canBePressed: 2.45 };
/** Folded once, and asked for: it opens as soon as it lies there. */
const ONCE = { opensItself: 0.75, canBePressed: 0.3 };
/** Where nothing should move there are four pictures instead: folded, the drawing, the punchline, and the rest. */
const STILLS = { punchline: 0.7, rest: 1.4, canBePressed: 1.75 };
/** Seconds after the press that showed everything at once in which nothing else can be pressed. */
const DEAF_FOR = 0.35;

/** Something that is heard when it happens. `fold` counts from the first that is opened, with the punchline and the rest after those of the drawing. */
export type Beat = { what: "slides" } | { what: "opens"; fold: number };

/** When what is shown and what can be pressed, and nothing about how it looks. */
export class NoteClock {
  readonly isStill: boolean;
  private readonly isOwned: boolean;
  /** When each part begins to open. */
  private readonly begins: readonly number[];
  private readonly canBePressed: number;
  private readonly opensItself: number;
  private since = 0;
  /** Seconds since it was opened. */
  private open: number | null = null;
  private deafUntil = 0;
  /** How many of the parts have been heard to open. */
  private heard = 0;

  /** `folds` are those of the drawing. A whole one hasn't any, and all the words are opened together. An owned one is one that they have seen before: it comes in open. */
  constructor({ folds, isOwned, isStill, isWhole = false }: { folds: number; isOwned: boolean; isStill: boolean; isWhole?: boolean }) {
    [this.isOwned, this.isStill] = [isOwned, isStill];
    const apart = folds > 1 ? Math.min(OPENS.apart, (OPENS.drawing - OPENS.each) / (folds - 1)) : 0;
    const { punchline, rest, canBePressed } = isStill ? STILLS : OPENS;
    this.begins = isWhole ? [0] : [...Array.from({ length: folds }, (_, i) => (isStill ? 0 : i * apart)), punchline, rest];
    this.canBePressed = isWhole ? ONCE.canBePressed : canBePressed;
    this.opensItself = isWhole ? ONCE.opensItself : ARRIVES.opensItself;
    if (isOwned) this.open = this.canBePressed;
  }

  /** What has happened since the last time, in its order. */
  advance(dt: number): Beat[] {
    const { since } = this;
    this.since += dt;
    const beats: Beat[] = since < ARRIVES.slides && this.since >= ARRIVES.slides ? [{ what: "slides" }] : [];
    if (this.open !== null) this.open += dt;
    else if (this.since >= this.opensItself) this.open = this.since - this.opensItself;
    if (this.isOwned || this.open === null) return beats;
    for (; this.heard < this.begins.length && this.begins[this.heard]! <= this.open; this.heard++) {
      // Several that are open at the same time make one sound.
      if (this.heard === 0 || this.begins[this.heard]! > this.begins[this.heard - 1]!) beats.push({ what: "opens", fold: this.heard });
    }
    return beats;
  }
  /** The first opens it. The next shows everything, and nothing else comes of it. */
  press(): void {
    if (this.since < ARRIVES.hears || this.isReady) return;
    if (this.open === null) {
      this.open = 0;
      this.deafUntil = this.since + DEAF_FOR;
    } else if (this.since >= this.deafUntil && this.open < this.canBePressed) {
      this.open = this.canBePressed;
      this.heard = this.begins.length - 1;
      this.deafUntil = this.since + DEAF_FOR;
    }
  }
  /** Shows all of it now. */
  finish(): void {
    this.since = Math.max(this.since, this.opensItself);
    this.open = Math.max(this.open ?? 0, this.canBePressed);
  }
  /** The ways on can be pressed. */
  get isReady(): boolean {
    return this.isOwned ? this.since >= ARRIVES.ownedCanBePressed : this.open !== null && this.open >= this.canBePressed && this.since >= this.deafUntil;
  }
  get isOpen(): boolean {
    return this.open !== null;
  }
  /** Seconds since it was opened. */
  get openFor(): number {
    return this.open ?? 0;
  }
  /** 0 to 1: how far in it has been pushed. */
  get arrived(): number {
    return this.isStill ? Number(this.since >= ARRIVES.slides) : along(this.since - ARRIVES.slides, ARRIVES.takes);
  }
  /** Seconds since it lay still. */
  get lainFor(): number {
    return this.since - ARRIVES.slides - ARRIVES.takes;
  }
  /** 0 to 1 for every part, those of the drawing first, then the punchline and the rest. */
  get opened(): number[] {
    const { open } = this;
    if (open === null) return this.begins.map((_, fold) => (fold === 0 && !this.isStill && this.since >= ARRIVES.liftsAFlap ? 0.16 : 0));
    return this.begins.map((begins, fold) => (this.isStill ? Number(open >= begins) : along(open - begins, fold < this.begins.length - 2 ? OPENS.each : OPENS.words)));
  }
}
const along = (seconds: number, of: number): number => Math.min(1, Math.max(0, seconds / of));

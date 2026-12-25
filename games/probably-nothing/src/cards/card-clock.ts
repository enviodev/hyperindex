/** Seconds. It is there, and if nobody does anything it opens by itself. */
const COMES = { takes: 0.45, opensItself: 3, /** What was pressed before it came isn't for it. */ hears: 0.35 };
/** Seconds from the pull. */
const OPENS = { tears: 0.6, showsOff: 0.9 };
/** Seconds after the press that skipped to the end in which nothing else can be pressed. */
const DEAF_FOR = 0.35;

/** Something that is heard when it happens. */
export type Beat = "comes" | "tears";
/** `new`: the first time, in its wrapper. `known`: they have seen it before. `lying`: it was there before anybody could look. */
export type CardComes = "new" | "known" | "lying";

/** When a card is wrapped, torn open and ready to be pressed, and nothing about how it looks. */
export class CardClock {
  private readonly isWrapped: boolean;
  private readonly isStill: boolean;
  private readonly takes: number;
  private since = 0;
  /** Seconds since the pull. */
  private torn: number | null = null;
  private deafUntil = 0;

  /** Where nothing should move there is no wrapper either. */
  constructor({ comes, isStill }: { comes: CardComes; isStill: boolean }) {
    this.isStill = isStill;
    this.isWrapped = comes === "new" && !isStill;
    this.takes = comes === "lying" || isStill ? 0 : COMES.takes;
    this.deafUntil = comes === "lying" ? 0 : COMES.hears;
    if (!this.isWrapped) this.torn = OPENS.tears + OPENS.showsOff;
  }
  /** What has happened since the last time. */
  advance(dt: number): Beat[] {
    const isFirst = this.since === 0 && dt > 0;
    this.since += dt;
    const beats: Beat[] = isFirst && this.takes > 0 ? ["comes"] : [];
    if (this.torn !== null) this.torn += dt;
    else if (this.since >= COMES.opensItself) {
      this.torn = 0;
      beats.push("tears");
    }
    return beats;
  }
  /** The first press pulls, and the next skips to the end. Neither does anything else. */
  press(): Beat[] {
    if (this.isReady || this.since < this.deafUntil) return [];
    if (this.torn === null) {
      this.torn = 0;
      return ["tears"];
    }
    this.finish();
    this.deafUntil = this.since + DEAF_FOR;
    return [];
  }
  finish(): void {
    this.since = Math.max(this.since, this.takes);
    this.deafUntil = 0;
    this.torn = Math.max(this.torn ?? 0, OPENS.tears + OPENS.showsOff);
  }
  /** The buttons are there. */
  get isReady(): boolean {
    return this.torn !== null && this.torn >= OPENS.tears + OPENS.showsOff - 1e-6 && this.since >= this.takes && this.since >= this.deafUntil;
  }
  /** 0 to 1: how far in it has come. */
  get arrived(): number {
    return this.takes === 0 ? 1 : share(this.since, this.takes);
  }
  /** Seconds since it lay still. */
  get lainFor(): number {
    return Math.max(0, this.since - this.takes);
  }
  /** 0 to 1: how far the wrapper is off. */
  get opened(): number {
    return share(this.torn ?? 0, OPENS.tears);
  }
  /** 0 to 1: it leans over once by itself, so that one sees that it can. */
  get showsOff(): number {
    return this.isWrapped && !this.isStill ? share((this.torn ?? 0) - OPENS.tears, OPENS.showsOff) : 0;
  }
}
const share = (seconds: number, of: number): number => Math.min(1, Math.max(0, seconds / of));

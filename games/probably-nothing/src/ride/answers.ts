/** Seconds from a toot to whoever answers it: later is nobody, and sooner is an echo. */
const AFTER = 0.7;
/** At most one answer in so many seconds, however hard somebody pulls. */
const APART = 2;
/** Toots with less than this between them are toots in a row. */
const IN_A_ROW = 4;

/** `echo`: the hall itself, from far away. `early`: once, and before anybody has pulled, which nobody mentions. */
export type Answer = ((inARow: number) => void) | "echo" | "early";

/** The railway answers the whistle. It is never asked for, never counted, and nobody ever says a word about it. */
export class Answers {
  private readonly way: Answer | null;
  private readonly tootFarAway: () => void;
  private due = Infinity;
  private sinceToot = Infinity;
  private sinceAnswer = Infinity;
  private inARow = 0;
  private wasEarly = false;

  constructor(way: Answer | null, tootFarAway: () => void) {
    [this.way, this.tootFarAway] = [way, tootFarAway];
  }
  /** Somebody has blown the whistle. */
  toot(): void {
    this.inARow = this.sinceToot < IN_A_ROW ? this.inARow + 1 : 1;
    this.sinceToot = 0;
    if (this.way && this.way !== "early" && this.due === Infinity && this.sinceAnswer + AFTER >= APART) this.due = AFTER;
  }
  /** `isBusy`: somebody speaks or works, or the ride is over. An answer that is due then is not given later. */
  update(dt: number, { isBusy, isAboutToPull }: { isBusy: boolean; isAboutToPull: boolean }): void {
    this.sinceToot += dt;
    this.sinceAnswer += dt;
    this.due -= dt;
    if (this.way === "early") {
      if (this.wasEarly || isBusy || !isAboutToPull) return;
      this.wasEarly = true;
      this.tootFarAway();
      return;
    }
    if (isBusy) this.due = Infinity;
    if (this.due > 0) return;
    this.due = Infinity;
    this.sinceAnswer = 0;
    if (this.way === "echo") this.tootFarAway();
    else this.way?.(this.inARow);
  }
}
/** Rides where nobody is about, and where the only answer is the hall's own, and the one where it comes before the question. */
const FROM_FAR_AWAY: Partial<Record<string, "echo" | "early">> = { peg: "echo", halt: "echo", weekend: "echo", letters: "early" };
export const answerOf = (look: string, piece: { answerWhistle?(inARow: number): void }): Answer | null => FROM_FAR_AWAY[look] ?? (piece.answerWhistle ? (inARow) => piece.answerWhistle!(inARow) : null);

import type { Line } from "../story/script.ts";
import type { Glance, Move, Posing } from "../world/gm9.ts";

/** What there is for GM-9 to do something about, in this very frame. */
export interface Around {
  /** What he says now, or somebody else, and whether there is more of it to come. */
  line: Line | null;
  isBusy: boolean;
  /** It was said about something that the driver looks at, and nothing hangs on it. */
  isRemark: boolean;
  /** What is spoken of, or rushes by, and where that is. The same `thing` is one look. */
  sees: { thing: unknown; at: Glance } | null;
  /** What he stands on has just been pushed. */
  isRocked?: boolean;
  /** Something is coming down. */
  isFrightening: boolean;
  /** Somebody has just been given a certificate. */
  isApplauding: boolean;
  /** Seconds since anything was touched. */
  untouchedFor: number;
  /** Where the player points, -1 to 1 on both axes. */
  looksTo: { x: number; y: number };
  /** The settings are open. */
  isPaused: boolean;
  /** Where people lost what they had: no jokes, and so no faces. */
  isQuiet: boolean;
  isCloser: boolean;
  /** He looks up at whoever built all this. */
  isGoodbye: boolean;
}

const SECONDS = { glances: 0.6, explains: 1.8, deadpan: 1.2, claps: 1.2, shrugs: 1, sleepsAfter: 40 };
/** Shares of half the picture that the pointer has to move for it to be a look about, and not a hand that shakes. */
const LOOKS_ABOUT = 0.08;

/** What GM-9 does while he rides along. He only glances at a thing, and never asks anybody to look at him. */
export class Storyteller {
  private line: Line | null = null;
  private wasRemark = false;
  private lineFor = 0;
  private thing: unknown = null;
  private seenFor = Infinity;
  private at: Glance | null = null;
  private quietFor = Infinity;
  private applaudsFor = Infinity;
  private wasApplauding = false;
  private pokedFor = Infinity;
  /** Since anybody looked about or spoke. */
  private leftAloneFor = 0;
  private lookedTo = { x: 0, y: 0 };

  /** Somebody has pressed him, and he has nothing to say. */
  poke(): void {
    this.pokedFor = 0;
  }
  update(dt: number, around: Around): Posing {
    for (const clock of ["lineFor", "seenFor", "quietFor", "applaudsFor", "pokedFor", "leftAloneFor"] as const) this[clock] += dt;
    const { sees, isApplauding, looksTo: { x, y } } = around;
    if (around.isBusy || Math.hypot(x - this.lookedTo.x, y - this.lookedTo.y) > LOOKS_ABOUT) {
      this.leftAloneFor = 0;
      this.lookedTo = { x, y };
    }
    // Between two lines there is a moment with none.
    const line = around.line ?? (around.isBusy ? this.line : null);
    if (line !== this.line) {
      if (!line && this.wasRemark) this.quietFor = 0;
      this.line = line;
      this.lineFor = 0;
      this.wasRemark = line?.[0] === "gm9" && around.isRemark;
    }
    if (sees && sees.thing !== this.thing) this.seenFor = 0;
    this.thing = sees?.thing ?? null;
    if (sees) this.at = sees.at;
    if (isApplauding && !this.wasApplauding) this.applaudsFor = 0;
    this.wasApplauding = isApplauding;

    const isSpeaking = line?.[0] === "gm9";
    const isGlancing = this.seenFor < SECONDS.glances && !around.isFrightening;
    const move = this.moveNow(around, isSpeaking);
    return { move, glance: isGlancing ? this.at : null, shows: move === "explains" ? this.at : null, isCloser: around.isCloser, isSpeaking };
  }
  private moveNow({ isRocked, isFrightening, isQuiet, sees, isGoodbye, untouchedFor, isPaused }: Around, isSpeaking: boolean): Move {
    if (isFrightening) return "covers";
    if (isRocked) return "balances";
    if (isGoodbye) return isSpeaking ? "looksUp" : "sleeps";
    if (!isQuiet && this.applaudsFor < SECONDS.claps) return "claps";
    if (isSpeaking) return sees && this.lineFor < SECONDS.explains ? "explains" : "listens";
    if (!isQuiet && this.quietFor < SECONDS.deadpan) return "deadpan";
    if (!isQuiet && this.pokedFor < SECONDS.shrugs) return "shrugs";
    return isPaused || Math.min(untouchedFor, this.leftAloneFor) > SECONDS.sleepsAfter ? "sleeps" : "listens";
  }
}

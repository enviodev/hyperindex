import type { Voices } from "../engine/voices.ts";
import { CAST, type Device, type Speaker } from "./cast.ts";
import type { Line } from "./script.ts";
import { inParts } from "./spoken-parts.ts";

/** From one sentence to the next, as somebody breathes who goes on talking. */
const PAUSE_SECONDS = 0.12;
/** A slow reader, who has to find the card first. Only for whoever hears nothing: a voice is followed, and nobody waits for the card. */
const READS = { wordsPerSecond: 2, findsItIn: 2 };
export const secondsToRead = (text: string): number => READS.findsItIn + text.split(/\s+/).length / READS.wordsPerSecond;

interface Turn {
  line: Line;
  done: (() => void) | null;
  givesWay: boolean;
  /** About something that somebody looks at or has touched: it ends at once when that is something else. */
  isAboutThing: boolean;
}
/** What the card says now. */
export interface Saying {
  who: Speaker;
  name: string;
  text: string;
}

/**
 * Whoever is speaking. One at a time, and written down a little at a time: each part is up while it is said, or for as
 * long as it takes to read where no voice is heard. The last one stays until the next, or until the player goes on.
 */
export class Talk {
  /** Where each device is, -1 left to 1 right. */
  pan: Record<Device, number> = { radio: -0.4, telephone: 0.2, intercom: 0 };
  /** Told what to write each time that changes, and null once it is quiet. */
  onSaying: ((saying: Saying | null) => void) | null = null;
  private readonly voices: Voices;
  private readonly transcript = document.querySelector<HTMLElement>("#spoken")!;
  private readonly queue: Turn[] = [];
  private current: { turn: Turn; left: number; stop: () => void; parts: { text: string; until: number }[]; written: number } | null = null;
  /** Everything has been said, and the last of it can still be read. */
  private isLeftUp = false;
  private starting: Turn | null = null;
  private round = 0;

  constructor(voices: Voices) {
    this.voices = voices;
  }

  get busy(): boolean {
    return this.starting !== null || this.current !== null || this.queue.length > 0;
  }
  /** Whether somebody may be told about another thing now: nobody speaks, or only about the last one. */
  get isFreeForThings(): boolean {
    return [this.starting, this.current?.turn, ...this.queue].every((turn) => !turn || turn.isAboutThing);
  }
  /** There is something on the card, whether or not anybody still says it. */
  get isUp(): boolean {
    return this.busy || this.isLeftUp;
  }
  /** Who is speaking now. */
  get speaker(): Line[0] | null {
    return this.current?.turn.line[0] ?? null;
  }

  /** What is being said now. */
  get line(): Line | null {
    return this.current?.turn.line ?? null;
  }
  /** Seconds until that has been said. */
  get secondsLeft(): number {
    return Math.max(0, this.current?.left ?? 0);
  }

  /** Resolves when the last of them has been said, or skipped. What `givesWay` stops after the line it is at, for whatever else there is to say. */
  say(lines: Line[], { givesWay = false, isAboutThing = false } = {}): Promise<void> {
    if (lines.length === 0) return Promise.resolve();
    this.forgetWhatGivesWay();
    return new Promise((done) => {
      for (const [i, line] of lines.entries()) this.queue.push({ line, done: i === lines.length - 1 ? done : null, givesWay, isAboutThing });
    });
  }
  /** What still waits, and has come too late to be any use. The sentence that is being said is finished. */
  forgetWhatGivesWay(): void {
    for (const turn of this.queue.filter((turn) => turn.givesWay)) {
      this.queue.splice(this.queue.indexOf(turn), 1);
      turn.done?.();
    }
  }
  /** About what somebody has just turned to: at once, and in place of what was said about the last thing. Not into anything else. */
  sayOfThing(lines: Line[]): void {
    if (!this.isFreeForThings) return;
    if (this.busy) this.hush();
    void this.say(lines, { givesWay: true, isAboutThing: true });
  }
  /** An answer to what somebody has just touched: at once if only a thing was spoken of, and else right after the sentence that is being said. */
  answer(line: Line): void {
    if (this.isFreeForThings) this.sayOfThing([line]);
    else this.queue.unshift({ line, done: null, givesWay: false, isAboutThing: false });
  }
  /** They have read it: on to the next part, or the next line. */
  skip(): void {
    this.goOn();
    const { current } = this;
    if (!current) return;
    current.stop();
    current.left = current.written < current.parts.length - 1 ? current.parts[current.written]!.until : 0;
  }
  /** The player does something else: whatever has been said is put away. */
  goOn(): void {
    if (this.isLeftUp) this.onSaying?.(null);
    this.isLeftUp = false;
  }
  /** Stops talking, and lets whoever was waiting carry on. */
  hush(): void {
    this.round++;
    // Whoever hasn't begun yet is let go of in `start`.
    this.starting = null;
    this.current?.stop();
    const waiting = [...(this.current ? [this.current.turn] : []), ...this.queue.splice(0)];
    this.current = null;
    this.isLeftUp = false;
    this.onSaying?.(null);
    for (const turn of waiting) turn.done?.();
  }

  update(dt: number): void {
    if (this.current) {
      this.current.left -= dt;
      if (this.current.left > 0) return this.write();
      const { turn } = this.current;
      this.current = null;
      this.isLeftUp = true;
      turn.done?.();
    }
    if (this.starting || this.queue.length === 0) return;
    void this.start(this.queue.shift()!);
  }
  /** What is left of the line says which part of it is up. */
  private write(): void {
    const { turn, left, parts, written } = this.current!;
    const now = parts.findIndex(({ until }) => left > until);
    if (now === written || now < 0) return;
    this.current!.written = now;
    const [who] = turn.line;
    this.onSaying?.({ who, name: CAST[who].name, text: parts[now]!.text });
  }
  private async start(turn: Turn): Promise<void> {
    const { round } = this;
    this.starting = turn;
    const [who, text] = turn.line;
    const { name, device } = CAST[who];
    const said = await this.voices.say(turn.line, this.pan[device]);
    if (round !== this.round) {
      said.stop();
      return turn.done?.();
    }
    this.starting = null;
    this.isLeftUp = false;
    const texts = inParts(text);
    const letters = texts.join("").length;
    const parts = texts.map((part) => ({ text: part, for: said.seconds > 0 ? (said.seconds * part.length) / letters : secondsToRead(part) }));
    const until = (i: number) => PAUSE_SECONDS + parts.slice(i + 1).reduce((sum, part) => sum + part.for, 0);
    this.current = { turn, left: until(-1), stop: said.stop, parts: parts.map((part, i) => ({ text: part.text, until: until(i) })), written: -1 };
    this.write();
    const entry = document.createElement("p");
    entry.textContent = `${name}: ${text}`;
    this.transcript.append(entry);
    while (this.transcript.childElementCount > 12) this.transcript.firstElementChild!.remove();
  }
}

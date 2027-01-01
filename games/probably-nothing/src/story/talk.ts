import type { Voices } from "../engine/voices.ts";
import { CAST, type Device, type Speaker } from "./cast.ts";
import type { Line } from "./script.ts";
import { inParts } from "./spoken-parts.ts";

/** From one line to the next, as somebody breathes who goes on talking. */
export const PAUSE_SECONDS = 0.35;
/** Of quiet after the last word, for whoever wants to think about it and look round. Only what somebody asks for is said sooner. */
export const REST_SECONDS = 3.5;
/** Seconds at the end of a line in which nobody says anything any more. They are a part of the rest: a voice stops a breath before the next line, and whoever reads has had it quiet all along. */
const SILENT_AT_ITS_END = { heard: PAUSE_SECONDS, read: 2.5 };
/** About as long as it takes to say. */
const secondsToSay = (text: string): number => 1 + text.length * 0.055;
/** Somebody of nine, who has to find the card first. Only for whoever hears nothing: a voice is followed, and nobody waits for the card. It stays up until the next one, so whoever is slower has the quiet after it as well. */
const READS = { wordsPerSecond: 3.3, findsItIn: 0.5 };
export const secondsToRead = (text: string): number => READS.findsItIn + text.split(/\s+/).length / READS.wordsPerSecond;

interface Turn {
  line: Line;
  done: (() => void) | null;
  givesWay: boolean;
  /** About something that somebody looks at or has touched: it ends at once when that is something else. */
  isAboutThing: boolean;
  /** Seconds of quiet that it waits for. */
  after: number;
  /** Nobody gets to skip it. */
  mustBeHeard: boolean;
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
  private current: { turn: Turn; seconds: number; left: number; stop: () => void; parts: { text: string; until: number }[]; written: number } | null = null;
  /** Everything has been said, and the last of it can still be read. */
  private isLeftUp = false;
  private starting: Turn | null = null;
  private round = 0;
  /** Since the last word. */
  private quietFor = Infinity;
  private isHeard = true;

  constructor(voices: Voices) {
    this.voices = voices;
  }

  get busy(): boolean {
    return this.starting !== null || this.current !== null || this.queue.length > 0;
  }
  /** Nobody speaks, or only about a thing that somebody has looked at or touched. */
  get saysOnlyOfThings(): boolean {
    return [this.starting, this.current?.turn, ...this.queue].every((turn) => !turn || turn.isAboutThing);
  }
  /** Whether somebody may be told about another thing now. What has been begun about the last one comes to the end of what is on the card first: half a joke is none. */
  get isFreeForThings(): boolean {
    return this.saysOnlyOfThings && this.starting === null && (this.current === null || this.current.written > 0 || this.current.left <= PAUSE_SECONDS);
  }
  /** Most of what is being said has been heard. */
  get isMostlySaid(): boolean {
    return this.current !== null && this.queue.length === 0 && this.current.left < this.current.seconds / 2;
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
  /** Seconds until everything has been said, about. */
  get secondsLeft(): number {
    const waiting = this.starting ? [this.starting, ...this.queue] : this.queue;
    return Math.max(0, this.current?.left ?? 0) + this.secondsFor(waiting.map(({ line }) => line));
  }
  /** Seconds that these would take, about. */
  secondsFor(lines: readonly Line[]): number {
    return lines.reduce((sum, [, text]) => sum + PAUSE_SECONDS + (this.isHeard ? secondsToSay(text) : secondsToRead(text)), 0);
  }
  /** It has only just gone quiet, and nobody speaks up without being asked. */
  get isResting(): boolean {
    return !this.busy && this.quietFor < REST_SECONDS;
  }
  /** Seconds until somebody may speak up again. */
  get secondsUntilRested(): number {
    return this.busy ? this.secondsLeft + REST_SECONDS - this.silentAtTheEnd : Math.max(0, REST_SECONDS - this.quietFor);
  }
  private get silentAtTheEnd(): number {
    return SILENT_AT_ITS_END[this.isHeard ? "heard" : "read"];
  }

  /** Resolves when the last of them has been said, or skipped. What `givesWay` stops after the line it is at, for whatever else there is to say. The first of them waits until it has been quiet for `after` seconds. */
  say(lines: Line[], { givesWay = false, isAboutThing = false, after = 0, mustBeHeard = false } = {}): Promise<void> {
    if (lines.length === 0) return Promise.resolve();
    this.forgetWhatGivesWay();
    return new Promise((done) => {
      for (const [i, line] of lines.entries()) this.queue.push({ line, done: i === lines.length - 1 ? done : null, givesWay, isAboutThing, after: i === 0 ? after : 0, mustBeHeard });
    });
  }
  /** What still waits, and has come too late to be any use. The sentence that is being said is finished. */
  forgetWhatGivesWay(): void {
    for (const turn of this.queue.filter((turn) => turn.givesWay)) {
      this.queue.splice(this.queue.indexOf(turn), 1);
      turn.done?.();
    }
  }
  /** About what somebody has just turned to, in place of what was said about the last thing. Not into anything else. */
  sayOfThing(lines: Line[]): void {
    if (!this.isFreeForThings) return;
    if (this.busy) this.hush();
    void this.say(lines, { givesWay: true, isAboutThing: true });
  }
  /** An answer to what somebody has just touched: at once, or not at all. Whether it was given. */
  answer(line: Line): boolean {
    const mayAnswer = this.isFreeForThings;
    if (mayAnswer) this.sayOfThing([line]);
    return mayAnswer;
  }
  /** They have read it: on to the next part, or the next line. */
  skip(): void {
    this.goOn();
    const { current } = this;
    if (!current || current.turn.mustBeHeard) return;
    current.stop();
    this.quietFor = 0;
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
    this.quietFor = this.current && this.current.left > this.silentAtTheEnd ? 0 : this.quietFor + dt;
    if (this.current) {
      this.current.left -= dt;
      if (this.current.left > 0) return this.write();
      const { turn } = this.current;
      this.current = null;
      this.isLeftUp = true;
      turn.done?.();
    }
    if (this.starting || this.queue.length === 0 || this.quietFor < this.queue[0]!.after) return;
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
    this.isHeard = said.seconds > 0;
    const texts = inParts(text);
    const letters = texts.join("").length;
    const parts = texts.map((part) => ({ text: part, for: said.seconds > 0 ? (said.seconds * part.length) / letters : secondsToRead(part) }));
    const until = (i: number) => PAUSE_SECONDS + parts.slice(i + 1).reduce((sum, part) => sum + part.for, 0);
    this.current = { turn, seconds: until(-1), left: until(-1), stop: said.stop, parts: parts.map((part, i) => ({ text: part.text, until: until(i) })), written: -1 };
    this.write();
    const entry = document.createElement("p");
    entry.textContent = `${name}: ${text}`;
    this.transcript.append(entry);
    while (this.transcript.childElementCount > 12) this.transcript.firstElementChild!.remove();
  }
}

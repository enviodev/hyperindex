import type { Voices } from "../engine/voices.ts";
import { CAST, type Device, type Speaker } from "./cast.ts";
import type { Line } from "./script.ts";
import { inParts } from "./spoken-parts.ts";

const PAUSE_SECONDS = 0.28;

interface Turn {
  line: Line;
  done: (() => void) | null;
}
/** What the card says now. */
export interface Saying {
  who: Speaker;
  name: string;
  text: string;
}

/** Whoever is speaking. One at a time, and written down a little at a time. */
export class Talk {
  /** Where each device is, -1 left to 1 right. */
  pan: Record<Device, number> = { radio: -0.4, telephone: 0.2, intercom: 0, air: 0 };
  /** Told what to write each time that changes, and null once it is quiet. */
  onSaying: ((saying: Saying | null) => void) | null = null;
  private readonly voices: Voices;
  private readonly transcript = document.querySelector<HTMLElement>("#spoken")!;
  private readonly queue: Turn[] = [];
  private current: { turn: Turn; seconds: number; left: number; stop: () => void; parts: string[]; written: number } | null = null;
  private starting = false;
  /** Whether nothing more belongs to what was started last. */
  private isLastOfItsLines = true;
  private round = 0;

  constructor(voices: Voices) {
    this.voices = voices;
  }

  get busy(): boolean {
    return this.starting || this.current !== null || this.queue.length > 0;
  }
  /** Who is speaking now. */
  get speaker(): Line[0] | null {
    return this.current?.turn.line[0] ?? null;
  }

  /** What is being said now. */
  get line(): Line | null {
    return this.current?.turn.line ?? null;
  }

  /** Resolves when the last of them has been said, or skipped. */
  say(lines: Line[]): Promise<void> {
    if (lines.length === 0) return Promise.resolve();
    return new Promise((done) => {
      for (const [i, line] of lines.entries()) this.queue.push({ line, done: i === lines.length - 1 ? done : null });
    });
  }
  /** Before anything else that is waiting, but not in the middle of what somebody is telling. Resolves as `say` does. */
  interject(line: Line): Promise<void> {
    const after = this.isLastOfItsLines ? 0 : this.queue.findIndex(({ done }) => done !== null) + 1;
    return new Promise((done) => this.queue.splice(after, 0, { line, done }));
  }
  /** On to the next line. */
  skip(): void {
    this.current?.stop();
    if (this.current) this.current.left = 0;
  }
  /** Stops talking, and lets whoever was waiting carry on. */
  hush(): void {
    this.round++;
    this.starting = false;
    this.isLastOfItsLines = true;
    this.current?.stop();
    const waiting = [...(this.current ? [this.current.turn] : []), ...this.queue.splice(0)];
    this.current = null;
    this.onSaying?.(null);
    for (const turn of waiting) turn.done?.();
  }

  update(dt: number): void {
    if (this.current) {
      this.current.left -= dt;
      if (this.current.left > 0) return this.write();
      const { turn } = this.current;
      this.current = null;
      if (this.queue.length === 0) this.onSaying?.(null);
      turn.done?.();
    }
    if (this.starting || this.queue.length === 0) return;
    void this.start(this.queue.shift()!);
  }
  /** Each part stays up for its share of the line. */
  private write(): void {
    const { turn, seconds, left, parts, written } = this.current!;
    const letters = (some: string[]) => some.reduce((sum, { length }) => sum + length, 0);
    const said = ((seconds - left) / seconds) * letters(parts);
    const now = Math.max(0, parts.findLastIndex((_, i) => letters(parts.slice(0, i)) <= said));
    if (now === written) return;
    this.current!.written = now;
    const [who] = turn.line;
    this.onSaying?.({ who, name: CAST[who].name, text: parts[now]! });
  }
  private async start(turn: Turn): Promise<void> {
    const { round } = this;
    this.starting = true;
    this.isLastOfItsLines = turn.done !== null;
    const [who, text] = turn.line;
    const { name, device } = CAST[who];
    const said = await this.voices.say(turn.line, this.pan[device]);
    if (round !== this.round) {
      said.stop();
      return turn.done?.();
    }
    this.starting = false;
    this.current = { turn, seconds: said.seconds, left: said.seconds + PAUSE_SECONDS, stop: said.stop, parts: inParts(text), written: -1 };
    this.write();
    const entry = document.createElement("p");
    entry.textContent = `${name}: ${text}`;
    this.transcript.append(entry);
    while (this.transcript.childElementCount > 12) this.transcript.firstElementChild!.remove();
  }
}

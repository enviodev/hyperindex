import type { Printer } from "../world/printer.ts";
import type { Voices } from "../engine/voices.ts";
import { CAST, type Device } from "./cast.ts";
import type { Line } from "./script.ts";

const PAUSE_SECONDS = 0.28;

interface Turn {
  line: Line;
  done: (() => void) | null;
}

/** Whoever is speaking. One at a time, onto the nearest printer. */
export class Talk {
  /** Prints what is said. */
  printer: Printer | null = null;
  /** Where each device is, -1 left to 1 right. */
  pan: Record<Device, number> = { radio: -0.4, telephone: 0.2, intercom: 0, air: 0 };
  onLine: ((line: Line) => void) | null = null;
  private readonly voices: Voices;
  private readonly transcript = document.querySelector<HTMLElement>("#spoken")!;
  private readonly queue: Turn[] = [];
  private current: { turn: Turn; left: number; stop: () => void } | null = null;
  private starting = false;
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

  /** Resolves when the last of them has been said, or skipped. */
  say(lines: Line[]): Promise<void> {
    if (lines.length === 0) return Promise.resolve();
    return new Promise((done) => {
      for (const [i, line] of lines.entries()) this.queue.push({ line, done: i === lines.length - 1 ? done : null });
    });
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
    this.current?.stop();
    const waiting = [...(this.current ? [this.current.turn] : []), ...this.queue.splice(0)];
    this.current = null;
    for (const turn of waiting) turn.done?.();
  }

  update(dt: number): void {
    if (this.current) {
      this.current.left -= dt;
      if (this.current.left > 0) return;
      const { turn } = this.current;
      this.current = null;
      turn.done?.();
    }
    if (this.starting || this.queue.length === 0) return;
    void this.start(this.queue.shift()!);
  }
  private async start(turn: Turn): Promise<void> {
    const { round } = this;
    this.starting = true;
    const [who, text] = turn.line;
    const { name, device } = CAST[who];
    const said = await this.voices.say(turn.line, this.pan[device]);
    if (round !== this.round) {
      said.stop();
      return turn.done?.();
    }
    this.starting = false;
    this.current = { turn, left: said.seconds + PAUSE_SECONDS, stop: said.stop };
    this.printer?.print(name, text);
    this.onLine?.(turn.line);
    const entry = document.createElement("p");
    entry.textContent = `${name}: ${text}`;
    this.transcript.append(entry);
    while (this.transcript.childElementCount > 12) this.transcript.firstElementChild!.remove();
  }
}

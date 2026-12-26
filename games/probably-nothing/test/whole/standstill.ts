import type { CDPSession } from "playwright-core";
import type { Stacks } from "./stacks.ts";

/** Real seconds without any answer after which a page is stuck. A picture on a crowded machine without a graphics card has taken twenty. */
const NO_ANSWER_FOR = 120;
const ASKS_EVERY = 5;

interface Frame {
  functionName: string;
  location: { scriptId: string; lineNumber: number; columnNumber: number };
}

/** Throws once the page hangs in a loop that never ends, with the line that it is at. Nothing else would: whoever asks such a page for anything waits forever. */
export class Standstill {
  /** Never resolves. */
  readonly happens: Promise<never>;
  private readonly session: CDPSession;
  private readonly stacks: Stacks;
  /** Where each came from, by its number. */
  private readonly scripts: ReadonlyMap<string, string>;
  private readonly asking: ReturnType<typeof setInterval>;
  private answeredAt = Date.now();
  private isAsked = false;
  private isStuck = false;

  static async watch(session: CDPSession, stacks: Stacks): Promise<Standstill> {
    const scripts = new Map<string, string>();
    session.on("Debugger.scriptParsed", ({ scriptId, url }) => void scripts.set(scriptId, url));
    // Asked for later, a page that hangs wouldn't hear it.
    await session.send("Debugger.enable");
    return new Standstill(session, stacks, scripts);
  }
  private constructor(session: CDPSession, stacks: Stacks, scripts: ReadonlyMap<string, string>) {
    [this.session, this.stacks, this.scripts] = [session, stacks, scripts];
    let fail: (error: Error) => void;
    this.happens = new Promise((_, failed) => (fail = failed));
    // Whoever is done with the page isn't told any more.
    this.happens.catch(() => {});
    this.asking = setInterval(() => {
      if (!this.isAsked) this.ask();
      if (this.isStuck || Date.now() - this.answeredAt < NO_ANSWER_FOR * 1000) return;
      this.isStuck = true;
      void this.whereItIs().then((where) => fail(new Error(`The page hangs: for ${NO_ANSWER_FOR} real seconds it hasn't answered. It runs in a circle ${where}.`)));
    }, ASKS_EVERY * 1000);
  }
  get isHanging(): boolean {
    return this.isStuck;
  }
  stop(): void {
    clearInterval(this.asking);
  }
  private ask(): void {
    this.isAsked = true;
    const answered = () => {
      this.isAsked = false;
      this.answeredAt = Date.now();
    };
    // A page that is gone is told of elsewhere.
    this.session.send("Runtime.evaluate", { expression: "0" }).then(answered, answered);
  }
  private async whereItIs(): Promise<string> {
    const paused = new Promise<Frame[]>((done) => this.session.once("Debugger.paused", ({ callFrames }) => done(callFrames as Frame[])));
    void this.session.send("Debugger.pause").catch(() => {});
    const frames = await Promise.race([paused, new Promise<Frame[]>((done) => setTimeout(done, 10_000, []))]);
    const named = frames.slice(0, 6).map(({ functionName, location: { scriptId, lineNumber, columnNumber } }) => this.stacks.readable(`${this.scripts.get(scriptId) || functionName || "a function"}:${lineNumber + 1}:${columnNumber + 1}`));
    return named.length > 0 ? `at ${named.join(", called from ")}` : "somewhere that can't be told";
  }
}

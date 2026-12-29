// What becomes of the game when files hang, fail once, or are missing.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { download } from "../src/engine/download.ts";
import { Voices } from "../src/engine/voices.ts";
import { voiceKey } from "../src/story/lines.ts";
import type { Line } from "../src/story/script.ts";
import { Talk } from "../src/story/talk.ts";
import { loadModel } from "../src/world/assets.ts";

let imports = 0;
vi.mock("three/addons/loaders/GLTFLoader.js", () => {
  if (++imports === 1) throw new Error("The script didn't come.");
  return {
    GLTFLoader: class {
      setMeshoptDecoder() {
        return this;
      }
      parseAsync() {
        throw new Error("The loader is here.");
      }
    },
  };
});

const LINES: Line[] = [["gm9", "One."], ["gm9", "Two."]];
type Answer = "comes" | "hangs" | "fails";
/** A line on which each recording is answered like this, in turn, and the last way from then on. */
function lineWith(answers: Answer[]): { asked: () => number } {
  let asked = 0;
  vi.stubGlobal("fetch", (address: string, { signal }: RequestInit = {}) => {
    if (address.endsWith(".json")) return Promise.resolve(new Response(JSON.stringify({ dao: Object.fromEntries(LINES.map(([who, text]) => [voiceKey(who, text), [0, 2]])) })));
    const answer = answers[Math.min(asked++, answers.length - 1)]!;
    if (answer === "fails") return Promise.reject(new Error("The line is down."));
    if (answer === "comes") return Promise.resolve(new Response("a reel"));
    return new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
  });
  return { asked: () => asked };
}
/** Says both lines, and once that is over both again. */
async function sayTwice(): Promise<{ shown: string[]; spoken: number; seconds: number }> {
  const [shown, sounds] = [[] as string[], { spoken: 0 }];
  const audio = { context: { decodeAudioData: async () => ({}) }, areVoicesHeard: true, speak: () => (sounds.spoken++, () => {}) };
  const talk = new Talk(new Voices(audio as never));
  talk.onSaying = (saying) => void (saying && shown.push(saying.text));
  let seconds = 0;
  for (let round = 0; round < 2; round++) {
    let isOver = false;
    void talk.say(LINES).then(() => (isOver = true));
    for (; !isOver && seconds < 100; seconds += 0.1) {
      talk.update(0.1);
      await vi.advanceTimersByTimeAsync(100);
    }
  }
  return { shown, spoken: sounds.spoken, seconds: Math.round(seconds) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ append() {}, childElementCount: 0 }), createElement: () => ({}) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("somebody whose voice hangs is still read, and one whose voice came late or failed once is heard the next time", async () => {
  lineWith(["hangs"]);
  const hangs = await sayTwice();
  lineWith(["fails", "fails", "fails", "comes"]);
  const failsAtFirst = await sayTwice();
  lineWith(["comes"]);
  const comes = await sayTwice();
  const shown = ["One.", "Two.", "One.", "Two."];
  expect({ hangs, failsAtFirst, comes }).toEqual({ hangs: { shown, spoken: 0, seconds: 17 }, failsAtFirst: { shown, spoken: 3, seconds: 10 }, comes: { shown, spoken: 4, seconds: 10 } });
});

test("a file that goes silent is asked for three times, a slow one is waited for, and a missing one says so", async () => {
  const outcome = (file: Promise<Response>) => file.then(async (response) => [response.status, await response.text()], (error: Error) => error.message);
  const silent = lineWith(["hangs"]);
  const [hangs] = await Promise.all([outcome(download("reel")), vi.advanceTimersByTimeAsync(40_000)]);
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
    async start(control) {
      for (const letter of "slow") {
        await new Promise((done) => setTimeout(done, 9000));
        control.enqueue(new TextEncoder().encode(letter));
      }
      control.close();
    },
  })));
  const [slow] = await Promise.all([outcome(download("reel")), vi.advanceTimersByTimeAsync(40_000)]);
  vi.stubGlobal("fetch", async () => new Response("no", { status: 404 }));
  expect({ hangs, asked: silent.asked(), slow, missing: await outcome(download("reel")) }).toEqual({ hangs: "reel went silent for 10 seconds.", asked: 3, slow: [200, "slow"], missing: [404, "no"] });
});

test("a script that didn't come once is asked for again", async () => {
  lineWith(["comes"]);
  const load = () => loadModel("lemon").then(() => "", (error: Error) => ((error.cause as Error | undefined) ?? error).message);
  expect([await load(), await load()]).toEqual(["The script didn't come.", "The loader is here."]);
});

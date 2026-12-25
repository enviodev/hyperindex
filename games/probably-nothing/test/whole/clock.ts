/** What the page has under `wholeClock`. Nothing in the game moves unless `step` is called. */
export interface WholeClock {
  /** Seconds of the game since the page was opened. */
  readonly now: number;
  /** Goes on by so many pictures. After each it waits for whatever the page has asked for: files, sounds, drawings from the worker. */
  step(pictures: number, seconds: number): Promise<void>;
  /** Everything that comes by chance is the same again from here on. */
  seed(seed: number): void;
  readonly sounds: { started: number; stopped: number; playing: number };
}
declare global {
  interface Window {
    wholeClock: WholeClock;
  }
}

/** Runs in the page before anything of its own, and is sent there as text: it can use nothing from outside itself. */
export function takeOverTheClock({ seed: firstSeed, startsAt }: { seed: number; startsAt: number }): void {
  const native = { setTimeout: window.setTimeout.bind(window), now: performance.now.bind(performance) };
  /** Real milliseconds after which something that was asked for isn't coming any more. */
  const LONGEST_WAIT = 180_000;
  let now = 0;

  // ---- Chance ----

  let chance = firstSeed;
  Math.random = () => {
    chance = (chance + 0x6d2b79f5) | 0;
    let mixed = Math.imul(chance ^ (chance >>> 15), 1 | chance);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };

  // ---- Time ----

  interface Timer {
    at: number;
    every: number | null;
    run: () => void;
  }
  const timers = new Map<number, Timer>();
  const frames = new Map<number, FrameRequestCallback>();
  let lastId = 0;
  const setTimer = (repeats: boolean) => (run: TimerHandler, delay = 0, ...given: unknown[]) => {
    const wait = Math.max(repeats ? 1 : 0, Number(delay) || 0);
    timers.set(++lastId, { at: now + wait, every: repeats ? wait : null, run: () => (run as (...given: unknown[]) => void)(...given) });
    return lastId;
  };
  const clearTimer = (id?: number) => void timers.delete(id ?? -1);
  const RealDate = Date;
  class GameDate extends RealDate {
    constructor(...given: unknown[]) {
      super(...((given.length ? given : [startsAt + now]) as [number]));
    }
    static override now(): number {
      return startsAt + now;
    }
  }
  Object.assign(window, {
    setTimeout: setTimer(false), setInterval: setTimer(true), clearTimeout: clearTimer, clearInterval: clearTimer, Date: GameDate,
    requestAnimationFrame: (draw: FrameRequestCallback) => (frames.set(++lastId, draw), lastId),
    cancelAnimationFrame: (id: number) => void frames.delete(id),
  });
  performance.now = () => now;

  const attempt = (run: () => void) => {
    try {
      run();
    } catch (error) {
      reportError(error);
    }
  };
  function runTimers(): void {
    for (;;) {
      let next: [number, Timer] | null = null;
      for (const entry of timers) if (entry[1].at <= now && (!next || entry[1].at < next[1].at)) next = entry;
      if (!next) return;
      const [id, timer] = next;
      if (timer.every === null) timers.delete(id);
      else timer.at += timer.every;
      attempt(timer.run);
    }
  }
  /** What the style sheet moves goes by a clock of the browser's own. */
  const ours = new WeakSet<Animation>();
  function moveAnimations(milliseconds: number): void {
    for (const animation of document.getAnimations()) {
      if (!ours.has(animation)) {
        if (animation.playState !== "running") continue;
        animation.pause();
        animation.currentTime = 0;
        ours.add(animation);
      }
      if (animation.playState !== "paused") continue;
      const at = Number(animation.currentTime) + milliseconds;
      const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
      if (at >= end) animation.finish();
      else animation.currentTime = at;
    }
  }

  // ---- What takes real time ----

  let pending = 0;
  const awaited = <Value>(promise: Promise<Value>): Promise<Value> => {
    pending++;
    const done = () => void pending--;
    promise.then(done, done);
    return promise;
  };
  const awaitCalls = (of: object, ...names: string[]) => {
    for (const name of names) {
      const call = Reflect.get(of, name) as (...given: unknown[]) => Promise<unknown>;
      Reflect.set(of, name, function (this: unknown, ...given: unknown[]) {
        return awaited(call.apply(this, given));
      });
    }
  };
  awaitCalls(window, "fetch", "createImageBitmap");
  awaitCalls(Response.prototype, "json", "text", "arrayBuffer", "blob");
  awaitCalls(BaseAudioContext.prototype, "decodeAudioData");
  awaitCalls(FontFaceSet.prototype, "load");
  awaitCalls(WebAssembly, "instantiate", "compile");
  const source = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src")!;
  Object.defineProperty(HTMLImageElement.prototype, "src", {
    ...source,
    set(this: HTMLImageElement, address: string) {
      void awaited(new Promise<void>((done) => {
        this.addEventListener("load", () => done(), { once: true });
        this.addEventListener("error", () => done(), { once: true });
      }));
      source.set!.call(this, address);
    },
  });
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, ...given: unknown[]) {
    void awaited(new Promise<void>((done) => {
      this.addEventListener("message", () => done(), { once: true });
      this.addEventListener("error", () => done(), { once: true });
    }));
    return post.apply(this, given as Parameters<typeof post>);
  };
  // Three looks again every few milliseconds whether a shader is done, which is another number of times each time.
  const COMPLETION_STATUS = 0x91b1;
  const parameter = WebGL2RenderingContext.prototype.getProgramParameter;
  WebGL2RenderingContext.prototype.getProgramParameter = function (program: WebGLProgram, name: number) {
    if (name !== COMPLETION_STATUS) return parameter.call(this, program, name);
    parameter.call(this, program, this.LINK_STATUS);
    return true;
  };

  const turn = () =>
    new Promise<void>((done) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => done();
      port2.postMessage(null);
    });
  async function settle(): Promise<void> {
    const since = native.now();
    for (let quiet = 0; quiet < 2; ) {
      await turn();
      quiet = pending === 0 ? quiet + 1 : 0;
      if (pending > 0) await new Promise((done) => native.setTimeout(done, 2));
      if (pending > 0 && native.now() - since > LONGEST_WAIT) throw new Error(`The page has waited ${LONGEST_WAIT / 1000} real seconds for ${pending} files, sounds or drawings that don't come.`);
    }
  }

  // ---- Sound ----

  const sounds = { started: 0, stopped: 0, playing: 0 };
  const playing = new Set<AudioScheduledSourceNode>();
  const { start, stop } = AudioScheduledSourceNode.prototype;
  const quiet = (node: AudioScheduledSourceNode) => {
    playing.delete(node);
    sounds.playing = playing.size;
  };
  const started = (node: AudioScheduledSourceNode) => {
    sounds.started++;
    playing.add(node);
    sounds.playing = playing.size;
    node.addEventListener("ended", () => quiet(node), { once: true });
  };
  AudioScheduledSourceNode.prototype.start = function (...given) {
    started(this);
    return start.apply(this, given);
  };
  const startSample = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...given) {
    started(this);
    return startSample.apply(this, given);
  };
  AudioScheduledSourceNode.prototype.stop = function (...given) {
    sounds.stopped++;
    return stop.apply(this, given);
  };

  window.wholeClock = {
    get now() {
      return now / 1000;
    },
    async step(pictures, seconds) {
      await settle();
      for (let i = 0; i < pictures; i++) {
        now += seconds * 1000;
        runTimers();
        moveAnimations(seconds * 1000);
        const due = [...frames.values()];
        frames.clear();
        for (const draw of due) attempt(() => draw(now));
        await settle();
      }
    },
    seed: (seed) => void (chance = seed),
    sounds,
  };
}

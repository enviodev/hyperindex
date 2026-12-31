// What the game sounds like, without a browser and without a speaker. `hear` works the sound out, sample by sample, with the
// real GameAudio on a clock that is turned by hand. `onPaper` needs no library: it writes down what leads where, how loud, and
// what begins when.
import type { GameAudio } from "../src/engine/audio.ts";
import { Random } from "../src/engine/math.ts";

/** Samples a second of whatever is rendered. The numbers of the loudness filter are made for it. */
export const RATE = 48_000;
/** Pictures a second. */
const PICTURES = 30;

const native: typeof import("node-web-audio-api") | string = await import("node-web-audio-api").catch((error: unknown) => `Nothing is rendered, because node-web-audio-api doesn't load here: ${error}`);
/** Null where sound can be rendered. For `test.skipIf`: what is on paper is tested anyway. */
export const whyNothingIsHeard: string | null = typeof native === "string" ? native : null;
if (whyNothingIsHeard) console.warn(whyNothingIsHeard);

type Audio = new (context: AudioContext) => GameAudio;
/** Something happens at a second. */
type At = (second: number, happens: () => void) => void;
/** For how long the page draws nothing and does nothing. */
type StandsStill = (second: number) => boolean;

/** The clock goes on from `from`, one picture at a time. */
function goOn(audio: GameAudio, { from = 0, seconds, turnTo, play, standsStill = () => false }: { from?: number; seconds: number; turnTo: (second: number) => void; play: (at: At) => void; standsStill?: StandsStill }): void {
  const plans: { second: number; happens: () => void }[] = [];
  turnTo(from);
  play((second, happens) => plans.push({ second, happens }));
  plans.sort((one, other) => one.second - other.second);
  for (let picture = 0; picture < seconds * PICTURES; picture++) {
    const second = picture / PICTURES;
    turnTo(from + second);
    if (standsStill(second)) continue;
    while (plans.length > 0 && plans[0]!.second <= second) plans.shift()!.happens();
    audio.update();
  }
}
/** As random as ever, but the same each time. */
function withSeed<T>(seed: number, work: () => T): T {
  const { random } = Math;
  const same = new Random(seed);
  Math.random = () => same.next();
  try {
    return work();
  } finally {
    Math.random = random;
  }
}

/** Tells sources by the clock here when they are over. */
class Ends {
  private readonly planned = new Map<{ onended: unknown }, number>();
  plan(source: { onended: unknown }, at: number): void {
    this.planned.set(source, Math.min(at, this.planned.get(source) ?? Infinity));
  }
  tell(now: number): void {
    for (const [source, at] of this.planned) {
      if (at > now) continue;
      this.planned.delete(source);
      (source.onended as (() => void) | null)?.();
    }
  }
}

// ---- Heard ----

interface Conditions {
  standsStill?: StandsStill;
  /** Leaves out the echo of the hall, which rings on whatever is turned down. */
  isDry?: boolean;
  /** Notes made of these waves are left out. */
  without?: readonly OscillatorType[];
  seed?: number;
}
/** What comes out of the speakers, left and right. `play` is called at 0, when every toy has its sound. */
export async function hear(Audio: Audio, seconds: number, play: (audio: GameAudio, at: At) => void, { standsStill, isDry = false, without = [], seed = 1 }: Conditions = {}): Promise<Float32Array[]> {
  if (typeof native === "string") throw new Error(native);
  const context = new native.OfflineAudioContext(2, Math.round(seconds * RATE), RATE);
  const clock = { now: 0 };
  const ends = new Ends();
  // A browser may be told more than once when a source stops, and goes by the last time. This library throws, so it is told once, at the end.
  const stops = new Map<(at: number) => void, number>();
  // For the library it is 0 until all of it is worked out in one go. So "now" is said in numbers, and what is over is told here.
  const onThisClock = <Source extends AudioBufferSourceNode | OscillatorNode>(source: Source): Source => {
    const start = source.start.bind(source) as AudioBufferSourceNode["start"];
    const stop = source.stop.bind(source);
    const isLeftOut = () => "type" in source && without.includes(source.type);
    source.start = (at = 0, ...piece: [from?: number, length?: number]) => {
      if (piece[1] !== undefined) ends.plan(source, Math.max(at, clock.now) + piece[1]);
      if (!isLeftOut()) start(Math.max(at, clock.now), ...piece);
    };
    source.stop = (at = 0) => {
      ends.plan(source, Math.max(at, clock.now));
      if (!isLeftOut()) stops.set(stop, Math.max(at, clock.now));
    };
    return Object.defineProperty(source, "onended", { value: null, writable: true });
  };
  // While a value has still to begin nearing another one, this library has it wrong. So all that a setting is told goes onto paper, and from there into the library in a form that it gets right.
  const settings: { paper: PaperSetting; real: AudioParam }[] = [];
  const withSettings = <Node extends AudioNode>(node: Node): Node => {
    for (const name of SETTINGS) {
      const real = (node as unknown as Record<string, unknown>)[name];
      if (!(real instanceof native.AudioParam)) continue;
      const paper = new PaperSetting(clock, real.value);
      settings.push({ paper, real });
      for (const order of ORDERS) Object.defineProperty(real, order, { value: (...given: [number, number, number]) => paper[order](...given), configurable: true });
      Object.defineProperty(real, "value", { get: () => paper.value, set: (value: number) => (paper.value = value), configurable: true });
    }
    return node;
  };
  const make = (["createGain", "createBiquadFilter", "createStereoPanner", "createBufferSource", "createOscillator"] as const).map((name) => {
    const real: () => AudioNode = context[name].bind(context);
    return [name, { value: () => (name === "createBufferSource" || name === "createOscillator" ? onThisClock(withSettings(real() as OscillatorNode)) : withSettings(real())) }] as const;
  });
  Object.defineProperties(context, {
    currentTime: { get: () => clock.now },
    state: { value: "running" },
    suspend: { value: async () => {} },
    resume: { value: async () => {} },
    ...Object.fromEntries(make),
    ...(isDry && { createConvolver: { value: () => new native.GainNode(context, { gain: 0 }) } }),
  });
  const audio = withSeed(seed, () => new Audio(context as unknown as AudioContext));
  await audio.whenToysSound;
  withSeed(seed, () =>
    goOn(audio, {
      seconds,
      turnTo: (second) => {
        clock.now = second;
        ends.tell(clock.now);
      },
      play: (at) => play(audio, at),
      ...(standsStill && { standsStill }),
    }),
  );
  for (const [stop, at] of stops) stop(at);
  for (const { paper, real } of settings) {
    for (const name of [...ORDERS, "value"]) Reflect.deleteProperty(real, name);
    paper.tell(real, seconds);
  }
  const heard = await context.startRendering();
  // Copies: the library gives the memory of a buffer to the next one as soon as nobody holds it, also while its samples are still read.
  return [heard.getChannelData(0).slice(), heard.getChannelData(1).slice()];
}

const decibels = (amplitude: number) => 20 * Math.log10(Math.max(amplitude, 1e-12));
/** The highest sample between two seconds, in dBFS. */
export function peakOf(heard: readonly Float32Array[], from = 0, to = Infinity): number {
  let most = 0;
  for (const samples of heard) for (let i = Math.round(from * RATE); i < Math.min(samples.length, to * RATE); i++) most = Math.max(most, Math.abs(samples[i]!));
  return decibels(most);
}

/** Two filters after one another that hear the way people do: https://www.itu.int/rec/R-REC-BS.1770 */
const EARS = [
  { now: [1.53512485958697, -2.69169618940638, 1.19839281085285], before: [-1.69065929318241, 0.73248077421585] },
  { now: [1, -2, 1], before: [-1.99004745483398, 0.99007225036621] },
] as const;
const WINDOW = { seconds: 0.4, every: 0.1 };
/** Blocks under this many LUFS don't count, and neither do those this much under the rest. */
const GATE = { least: -70, underTheRest: 10 };
/** In LUFS, between two seconds: `whole` is how loud it is all in all, `most` the loudest 400 ms of it. */
export function loudnessOf(heard: readonly Float32Array[], from = 0, to = Infinity): { whole: number; most: number } {
  const filtered = heard.map((samples) =>
    EARS.reduce((into, { now: [a, b, c], before: [d, e] }) => {
      const out = new Float64Array(into.length);
      let [x1, x2, y1, y2] = [0, 0, 0, 0];
      for (let i = 0; i < into.length; i++) {
        const x = into[i]!;
        const y = a * x + b * x1 + c * x2 - d * y1 - e * y2;
        [x2, x1, y2, y1] = [x1, x, y1, y];
        out[i] = y;
      }
      return out;
    }, Float64Array.from(samples)),
  );
  const [length, every] = [WINDOW.seconds * RATE, WINDOW.every * RATE];
  const blocks: number[] = [];
  for (let i = Math.round(from * RATE); i + length <= Math.min(filtered[0]!.length, to * RATE); i += every) {
    blocks.push(filtered.reduce((sum, samples) => sum + samples.subarray(i, i + length).reduce((all, sample) => all + sample * sample, 0) / length, 0));
  }
  const inLufs = (power: number) => -0.691 + 10 * Math.log10(Math.max(power, 1e-14));
  const mean = (powers: readonly number[]) => powers.reduce((sum, power) => sum + power, 0) / Math.max(1, powers.length);
  const audible = blocks.filter((power) => inLufs(power) > GATE.least);
  const gate = inLufs(mean(audible)) - GATE.underTheRest;
  return { whole: inLufs(mean(audible.filter((power) => inLufs(power) > gate))), most: inLufs(Math.max(0, ...blocks)) };
}

// ---- On paper ----

const SETTINGS = ["gain", "frequency", "Q", "detune", "playbackRate", "pan", "threshold", "knee", "ratio", "attack", "release", "offset", "delayTime"] as const;
const ORDERS = ["setValueAtTime", "linearRampToValueAtTime", "exponentialRampToValueAtTime", "setTargetAtTime", "cancelScheduledValues"] as const;
type Way = "set" | "straight" | "bent" | "nears";
/** A knob, with everything that it has been told to do. */
export class PaperSetting {
  private first: number;
  private readonly orders: { way: Way; value: number; at: number; pace: number }[] = [];
  private readonly clock: { now: number };
  constructor(clock: { now: number }, first = 1) {
    this.clock = clock;
    this.first = first;
  }
  get value(): number {
    return this.valueAt(this.clock.now);
  }
  set value(value: number) {
    if (this.orders.length === 0) this.first = value;
    else this.order("set", value, this.clock.now);
  }
  private order(way: Way, value: number, at: number, pace = 0): void {
    this.orders.push({ way, value, at: Math.max(at, this.clock.now), pace });
  }
  setValueAtTime(value: number, at: number): void {
    this.order("set", value, at);
  }
  linearRampToValueAtTime(value: number, at: number): void {
    this.order("straight", value, at);
  }
  exponentialRampToValueAtTime(value: number, at: number): void {
    this.order("bent", value, at);
  }
  setTargetAtTime(value: number, at: number, pace: number): void {
    this.order("nears", value, at, pace);
  }
  cancelScheduledValues(from: number): void {
    const kept = this.orders.filter(({ at }) => at < from);
    this.orders.splice(0, Infinity, ...kept);
  }
  /** Tells it all to a real one, with short straight lines where it nears a value. */
  tell(real: Omit<AudioParam, "value"> & { value: number }, until: number): void {
    real.value = this.first;
    for (const [i, { way, value, at, pace }] of this.orders.entries()) {
      if (way === "set") real.setValueAtTime(value, at);
      if (way === "straight") real.linearRampToValueAtTime(value, at);
      if (way === "bent") real.exponentialRampToValueAtTime(value, at);
      if (way !== "nears") continue;
      const arrives = at + pace * 12;
      const end = Math.min(this.orders[i + 1]?.at ?? until, arrives);
      real.setValueAtTime(this.valueAt(at), at);
      for (let second = at + pace / 8; second < end; second += pace / 8) real.linearRampToValueAtTime(this.valueAt(second), second);
      // Left a hair beside the value, the library goes on with noise at full scale.
      if (end === arrives) real.setValueAtTime(value, arrives);
    }
  }
  valueAt(second: number): number {
    let [value, since] = [this.first, 0];
    let nears: { value: number; pace: number } | null = null;
    const nearer = (at: number) => (nears ? nears.value + (value - nears.value) * Math.exp((since - at) / nears.pace) : value);
    for (const { way, value: target, at, pace } of this.orders) {
      if (at > second) {
        const part = (second - since) / (at - since);
        if (way === "straight") return value + (target - value) * part;
        if (way === "bent") return value * (target / value) ** part;
        break;
      }
      value = way === "nears" ? nearer(at) : target;
      nears = way === "nears" ? { value: target, pace } : null;
      since = at;
    }
    return nearer(second);
  }
}

/** Any node there is. */
export class PaperNode {
  readonly kind: string;
  readonly context: unknown;
  readonly leadsTo = new Set<PaperNode | PaperSetting>();
  /** Null until it is told to sound. */
  startsAt: number | null = null;
  stopsAt = Infinity;
  onended: (() => void) | null = null;
  loop = false;
  type = "";
  buffer: { duration: number } | null = null;
  private readonly settings = new Map<string, PaperSetting>();
  private readonly clock: { now: number };
  private readonly book: Pick<Paper, "sources" | "ends">;
  constructor(kind: string, context: unknown, clock: { now: number }, book: Pick<Paper, "sources" | "ends">) {
    this.kind = kind;
    this.context = context;
    this.clock = clock;
    this.book = book;
  }
  static {
    for (const name of SETTINGS) {
      Object.defineProperty(this.prototype, name, {
        get(this: PaperNode) {
          return this.setting(name);
        },
      });
    }
  }
  setting(name: (typeof SETTINGS)[number]): PaperSetting {
    let setting = this.settings.get(name);
    if (!setting) this.settings.set(name, (setting = new PaperSetting(this.clock)));
    return setting;
  }
  connect(to: PaperNode | PaperSetting): PaperNode | PaperSetting {
    this.leadsTo.add(to);
    return to;
  }
  /** From one of them, or from all. */
  disconnect(to?: PaperNode | PaperSetting): void {
    if (to) this.leadsTo.delete(to);
    else this.leadsTo.clear();
  }
  start(at = 0, _from = 0, length = Infinity): void {
    this.startsAt = Math.max(at, this.clock.now);
    this.book.sources.push(this);
    if (length < Infinity) this.stop(this.startsAt + length);
  }
  stop(at = 0): void {
    this.stopsAt = Math.min(this.stopsAt, Math.max(at, this.clock.now));
    this.book.ends.plan(this, this.stopsAt);
  }
  getFloatTimeDomainData(samples: Float32Array): void {
    samples.fill(0);
  }
}

export interface Paper {
  context: AudioContext;
  /** Everything that was told to sound, in that order. */
  sources: PaperNode[];
  ends: Ends;
  /** The clock, for whoever turns it. */
  clock: { now: number };
}
/** A context that makes no sound and forgets nothing. */
export function onPaper(): Paper {
  const clock = { now: 0 };
  const paper = { sources: [] as PaperNode[], ends: new Ends(), clock };
  const made = new Map<string, () => PaperNode>();
  // So coarse that the noise is made at once. Nobody listens.
  const own = {
    sampleRate: 1000,
    state: "running" as AudioContextState,
    get currentTime() {
      return clock.now;
    },
    destination: null as PaperNode | null,
    async suspend() {
      own.state = "suspended";
    },
    async resume() {
      own.state = "running";
    },
    createBuffer: (_channels: number, length: number, rate: number) => ({ length, duration: length / rate, getChannelData: () => new Float32Array(length), copyToChannel() {} }),
  };
  const context = new Proxy(own, {
    get(known, name) {
      if (name in known) return Reflect.get(known, name);
      if (typeof name !== "string" || !name.startsWith("create")) return undefined;
      let make = made.get(name);
      if (!make) made.set(name, (make = () => new PaperNode(name.slice("create".length), context, clock, paper)));
      return make;
    },
  });
  own.destination = new PaperNode("Destination", context, clock, paper);
  return { ...paper, context: context as unknown as AudioContext };
}
/** Goes on for some seconds, from where the clock is. */
export function goOnPaper({ clock, ends }: Paper, audio: GameAudio, seconds: number, play: (at: At) => void, standsStill?: StandsStill): void {
  goOn(audio, {
    from: clock.now,
    seconds,
    turnTo: (second) => {
      clock.now = second;
      ends.tell(second);
    },
    play,
    ...(standsStill && { standsStill }),
  });
}

/** Every way from a source to the speakers, and what is left of the source at its end. */
export function listOfPaths(source: PaperNode, second: number): { nodes: PaperNode[]; share: number }[] {
  if (source.kind === "Destination") return [{ nodes: [source], share: 1 }];
  const own = source.kind === "Gain" ? Math.abs(source.setting("gain").valueAt(second)) : 1;
  return [...source.leadsTo].flatMap((to) => (to instanceof PaperNode ? listOfPaths(to, second) : [])).map(({ nodes, share }) => ({ nodes: [source, ...nodes], share: share * own }));
}
/** What is left of a source at the speakers. */
export const shareOf = (source: PaperNode, second: number): number => listOfPaths(source, second).reduce((sum, { share }) => sum + share, 0);

import type { GameAudio } from "../engine/audio.ts";
import { approach, clamp, Random, smoothstep } from "../engine/math.ts";

/** Somebody at rest who has all the time there is. In seconds, and the rest of a breath is nothing at all. */
export const BREATH = { seconds: 6.6, in: 2.2, pause: 0.3, out: 3.6 } as const;

/** 0 with no air in it, 1 full. */
export function filled(time: number): number {
  const at = ((time % BREATH.seconds) + BREATH.seconds) % BREATH.seconds;
  return smoothstep(0, BREATH.in, at) * (1 - smoothstep(BREATH.in + BREATH.pause, BREATH.in + BREATH.pause + BREATH.out, at));
}

/** One breath in and out through a mouth: noise in three bands. In is higher and thinner than out. It begins and ends in silence, so it can go round and round. */
export function breathing(rate: number): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round(rate * BREATH.seconds));
  const random = new Random("breathing");
  const mouth = [{ in: 1250, out: 520, width: 0.42, share: 1 }, { in: 2300, out: 1180, width: 0.3, share: 0.5 }, { in: 3500, out: 2350, width: 0.3, share: 0.16 }].map((band) => ({ ...band, low: 0, now: 0 }));
  const outFrom = BREATH.in + BREATH.pause;
  let rough = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    const isIn = t < outFrom;
    const share = clamp(isIn ? t / BREATH.in : (t - outFrom) / BREATH.out, 0, 1);
    // It swells and falls as slowly as it can for as long as it takes: nothing in the dark comes suddenly.
    const flow = (isIn ? 0.38 : 1) * Math.sin(Math.PI * share) ** 1.5;
    // Air never flows quite evenly.
    rough += (random.next() * 2 - 1 - rough) * (30 / rate);
    const noise = (random.next() * 2 - 1) * flow * (1 + rough * 3);
    for (const band of mouth) {
      const hertz = isIn ? band.in * (0.85 + 0.3 * share) : band.out * (1.12 - 0.3 * share);
      const step = Math.sin((Math.PI * hertz) / rate) * 2;
      band.low += step * band.now;
      band.now += step * (noise - band.low - band.width * band.now);
      samples[i]! += band.now * band.share;
    }
  }
  const most = samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 1e-9);
  return samples.map((sample, i) => (sample / most) * 0.7 * Math.min(1, i / 400, (samples.length - 1 - i) / 400));
}

/** How fast it comes nearer or goes away, and how fast it is gone once somebody holds their breath. */
const PACE = { usual: 0.9, held: 16 };
/** Somebody at the other end of the line, or behind a door. */
export class Breathing {
  /** 0 to 1, and it takes its time to get there: nobody jumps. */
  level = 0;
  private shown = 0;
  private pace = PACE.usual;
  private time = 0;
  /** The first breath begins once there is somebody to hear it. */
  private startedAt: number | null = null;
  private readonly audio: GameAudio;
  private readonly source: AudioBufferSourceNode;
  private readonly gain: GainNode;
  constructor(audio: GameAudio, pan: number) {
    this.audio = audio;
    const { context } = audio;
    const samples = breathing(context.sampleRate);
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.copyToChannel(samples, 0);
    this.source = new AudioBufferSourceNode(context, { buffer, loop: true });
    const mouth = new BiquadFilterNode(context, { type: "lowpass", frequency: 3000 });
    this.gain = new GainNode(context, { gain: 0 });
    this.source.connect(new BiquadFilterNode(context, { type: "highpass", frequency: 260 })).connect(mouth).connect(this.gain).connect(new StereoPannerNode(context, { pan })).connect(audio.elsewhere);
  }
  /** 0 to 1, in time with what is heard: for whatever moves with it. */
  get swell(): number {
    return filled(this.time) * this.shown;
  }
  /** Quiet at once. */
  hold(): void {
    this.level = 0;
    this.pace = PACE.held;
  }
  update(dt: number): void {
    if (this.startedAt === null && this.level === 0) return;
    const { context } = this.audio;
    if (this.startedAt === null) {
      this.startedAt = context.currentTime;
      this.source.start();
    }
    // A browser that hasn't been touched yet has no clock for sounds.
    this.time = context.state === "running" ? context.currentTime - this.startedAt : this.time + dt;
    this.shown = approach(this.shown, this.level, this.pace, dt);
    this.gain.gain.value = this.shown * 0.5;
  }
  dispose(): void {
    if (this.startedAt !== null) this.source.stop();
    this.gain.disconnect();
  }
}

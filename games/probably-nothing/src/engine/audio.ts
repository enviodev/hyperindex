import type { Device } from "../story/cast.ts";
import { clamp } from "./math.ts";
import * as toys from "./toy-sounds.ts";

interface Song {
  bpm: number;
  /** MIDI note of the tonic. */
  root: number;
  scale: number[];
  /** Scale degrees, one chord every two bars. */
  chords: number[];
  /** Notes in a bar, out of eight. */
  busy: number;
  brightness: number;
}

const MINOR = [0, 2, 3, 5, 7, 8, 10];
const DORIAN = [0, 2, 3, 5, 7, 9, 10];
const PHRYGIAN = [0, 1, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const LYDIAN = [0, 2, 4, 6, 7, 9, 11];

const SONGS = {
  cabin: { bpm: 84, root: 45, scale: DORIAN, chords: [0, 3, 5, 4], busy: 3, brightness: 0.3 },
  bright: { bpm: 96, root: 48, scale: LYDIAN, chords: [0, 4, 1, 5], busy: 4, brightness: 0.5 },
  silly: { bpm: 112, root: 50, scale: MAJOR, chords: [0, 5, 3, 4], busy: 6, brightness: 0.6 },
  grand: { bpm: 104, root: 43, scale: MINOR, chords: [0, 5, 2, 6], busy: 6, brightness: 0.55 },
  grief: { bpm: 60, root: 45, scale: MINOR, chords: [0, 5, 3, 4], busy: 2, brightness: 0.2 },
  engine: { bpm: 100, root: 40, scale: PHRYGIAN, chords: [0, 0, 1, 0], busy: 5, brightness: 0.35 },
  uneasy: { bpm: 72, root: 42, scale: PHRYGIAN, chords: [0, 1, 0, 6], busy: 2, brightness: 0.18 },
  // The machine has kept this time all along.
  together: { bpm: 84, root: 48, scale: MAJOR, chords: [0, 4, 5, 3], busy: 6, brightness: 0.55 },
} satisfies Record<string, Song>;
export type SongId = keyof typeof SONGS;

const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const CRYO_BPM = 84;
const LOOKAHEAD_SECONDS = 0.2;

/** Everything there is to hear. The voices are recorded; the rest is made here, and the tune is the hash of the block you're in. */
export class GameAudio {
  readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly music: GainNode;
  /** After the music, so silencing it never touches the player's volume. */
  private readonly gate: GainNode;
  private readonly hush: GainNode;
  /** Makes room for whoever is speaking. */
  private readonly duck: GainNode;
  private speaking = 0;
  private readonly effects: GainNode;
  private readonly voices: GainNode;
  private readonly hall: ConvolverNode;
  private readonly room: GainNode;
  private readonly noise: AudioBuffer;
  private readonly crackle: AudioBuffer;
  private readonly rumble: { gain: GainNode; filter: BiquadFilterNode };
  private readonly wind: GainNode;
  private readonly rigs: GainNode;
  private readonly steam: GainNode;
  private readonly humming: GainNode;
  /** The musical box has its own way out, so that it plays on when the music is silenced. */
  private readonly boxVolume: GainNode;
  private readonly box: GainNode;
  private boxLevel = 0;
  private readonly toys: ReturnType<typeof makeToys>;
  private readonly lastImpact = new Map<toys.MadeOf, number>();
  private song: Song = SONGS.cabin;
  private songId: SongId | null = null;
  private step = 0;
  private nextStepAt = 0;
  private cryoVolume = 0;
  private nextChirpAt = 0;
  private digits: number[] = Array.from({ length: 16 }, (_, i) => (i * 7) % 16);

  constructor(context: AudioContext) {
    this.context = context;
    const gain = (value: number, to?: AudioNode) => {
      const node = context.createGain();
      node.gain.value = value;
      if (to) node.connect(to);
      return node;
    };
    this.master = gain(0.9);
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
    this.master.connect(limiter).connect(context.destination);
    this.hush = gain(1, this.master);
    this.gate = gain(1, this.hush);
    this.duck = gain(1, this.gate);
    this.music = gain(0.5, this.duck);
    this.effects = gain(0.8, this.master);
    this.voices = gain(1, this.master);

    this.hall = context.createConvolver();
    this.hall.buffer = this.impulse(2.8);
    this.room = gain(0.4);
    this.hall.connect(this.room).connect(this.master);
    const send = gain(0.35, this.hall);
    this.effects.connect(send);

    this.noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.crackle = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
    const clicks = this.crackle.getChannelData(0);
    for (let i = 0; i < clicks.length; i++) clicks[i] = Math.random() < 0.0012 ? (Math.random() * 2 - 1) * Math.random() : (Math.random() * 2 - 1) * 0.02;

    this.rumble = { gain: gain(0, this.effects), filter: context.createBiquadFilter() };
    this.rumble.filter.type = "lowpass";
    this.rumble.filter.frequency.value = 90;
    this.loop(this.noise).connect(this.rumble.filter).connect(this.rumble.gain);
    this.wind = gain(0, this.master);
    const howl = context.createBiquadFilter();
    howl.type = "bandpass";
    howl.frequency.value = 320;
    howl.Q.value = 1.4;
    const drift = context.createOscillator();
    drift.frequency.value = 0.07;
    const depth = gain(160);
    depth.connect(howl.frequency);
    drift.connect(depth);
    drift.start();
    this.loop(this.noise).connect(howl).connect(this.wind);
    this.rigs = gain(0, this.effects);
    for (const [hertz, volume] of [[47, 0.5], [94.6, 0.3], [141, 0.16], [212, 0.08]] as const) {
      const motor = context.createOscillator();
      motor.type = "sawtooth";
      motor.frequency.value = hertz;
      const soft = context.createBiquadFilter();
      soft.type = "lowpass";
      soft.frequency.value = 420;
      motor.connect(soft).connect(gain(volume, this.rigs));
      motor.start();
    }
    const fans = context.createBiquadFilter();
    fans.type = "bandpass";
    fans.frequency.value = 700;
    this.loop(this.noise).connect(fans).connect(gain(0.7, this.rigs));
    this.steam = gain(0, this.effects);
    const hiss = context.createBiquadFilter();
    hiss.type = "highpass";
    hiss.frequency.value = 2600;
    this.loop(this.noise).connect(hiss).connect(this.steam);

    this.toys = makeToys(context);
    this.humming = gain(0, this.effects);
    this.loop(this.toys.hum).connect(this.humming);
    this.boxVolume = gain(0.5, this.master);
    this.box = gain(0, this.boxVolume);
    this.box.connect(gain(0.3, this.hall));

    // No frame says that the wagon has stopped while nobody is looking, so everything stops.
    let wasRunning = false;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        wasRunning = context.state === "running";
        if (wasRunning) void context.suspend();
      } else if (wasRunning) void context.resume();
    });
  }

  private loop(buffer: AudioBuffer): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start(0, Math.random());
    return source;
  }
  private impulse(seconds: number): AudioBuffer {
    const { sampleRate } = this.context;
    const buffer = this.context.createBuffer(2, sampleRate * seconds, sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      let low = 0;
      for (let i = 0; i < data.length; i++) {
        // Rock swallows the high end first.
        const t = i / data.length;
        low += ((Math.random() * 2 - 1) - low) * (0.6 - t * 0.5);
        data[i] = low * (1 - t) ** 3;
      }
    }
    return buffer;
  }
  private glide(param: AudioParam, value: number, seconds: number): void {
    param.cancelScheduledValues(this.context.currentTime);
    param.setTargetAtTime(value, this.context.currentTime, Math.max(0.01, seconds / 3));
  }

  setVolume(music: number, effects: number, voices: number): void {
    this.glide(this.music.gain, music * 0.65, 0.1);
    this.glide(this.boxVolume.gain, music * 0.65, 0.1);
    this.glide(this.effects.gain, effects, 0.1);
    this.glide(this.voices.gain, voices * 1.5, 0.1);
  }
  /** 0 is a small warm room, 1 is a mine. */
  setSpace(size: number): void {
    this.glide(this.room.gain, 0.12 + size * 0.5, 1);
  }

  /** Where sounds go in that are made elsewhere, such as the breathing in the dark. They keep to the player's volume for effects. */
  get elsewhere(): AudioNode {
    return this.effects;
  }

  // ---- The things that are always there ----

  /** How fast the cart is going, in metres a second. */
  setCart(speed: number): void {
    this.glide(this.rumble.gain.gain, clamp(speed / 9, 0, 1.4) * 0.55, 0.3);
    this.glide(this.rumble.filter.frequency, 60 + speed * 11, 0.3);
  }
  setWind(volume: number): void {
    this.glide(this.wind.gain, volume, 1.5);
  }
  setRigs(volume: number, seconds = 0.4): void {
    this.glide(this.rigs.gain, volume, seconds);
  }
  setSteam(volume: number): void {
    this.glide(this.steam.gain, volume, 0.2);
  }
  /** A letter that knows whose it is. 0 to 1. */
  hum(level: number): void {
    this.glide(this.humming.gain, level * 0.3, 0.25);
  }
  /** The machine's cooler: a pulse tube, two dry breaths, 84 a minute. */
  cryo(volume: number): void {
    this.cryoVolume = volume;
  }

  // ---- Music ----

  play(id: SongId): void {
    if (this.songId === id) return;
    this.songId = id;
    this.song = SONGS[id];
    this.step = 0;
    this.nextStepAt = this.context.currentTime + 0.3;
  }
  stop(): void {
    this.songId = null;
  }
  /** Fades the music out or in and leaves everything else. For the story. */
  gateMusic(level: number, seconds: number): void {
    this.glide(this.gate.gain, level, seconds);
  }
  /** Turns the music down while the brake is on, whatever the story has made of it. */
  hushMusic(level: number, seconds: number): void {
    this.glide(this.hush.gain, level, seconds);
  }
  /** Plays the tune on a musical box as well, and goes on when the music is silenced. 0 to 1. */
  musicBox(level: number): void {
    this.boxLevel = level;
    this.glide(this.box.gain, level, 0.4);
  }
  /** The next sixteen notes. */
  setHash(hash: string): void {
    const hex = hash.replace(/^0x/, "");
    this.digits = Array.from({ length: 16 }, (_, i) => parseInt(hex[(i * 3 + 7) % hex.length] ?? "0", 16));
  }

  /** Call every frame. Notes go in a little ahead of time, so a slow frame never makes one late. */
  update(): void {
    const { currentTime } = this.context;
    const until = currentTime + LOOKAHEAD_SECONDS;
    if (this.nextChirpAt < currentTime - 0.5) this.nextChirpAt = currentTime + 0.05;
    while (this.nextChirpAt < until) {
      if (this.cryoVolume > 0) {
        // Straight to the master: it has no echo. Everything else in here does.
        this.noiseHit(this.nextChirpAt, this.cryoVolume, 0.18, "bandpass", 900, this.master, 500);
        this.noiseHit(this.nextChirpAt + 0.3, this.cryoVolume * 0.6, 0.18, "bandpass", 500, this.master, 900);
      }
      this.nextChirpAt += 60 / CRYO_BPM;
    }
    if (!this.songId) return;
    if (this.nextStepAt < currentTime - 0.5) this.nextStepAt = currentTime + 0.05;
    while (this.nextStepAt < until) {
      this.playStep(this.step++, this.nextStepAt);
      this.nextStepAt += 30 / this.song.bpm;
    }
  }
  private degree(degree: number, octave = 0): number {
    const { scale, root } = this.song;
    const index = ((degree % scale.length) + scale.length) % scale.length;
    return root + scale[index]! + 12 * (Math.floor(degree / scale.length) + octave);
  }
  private get chord(): number {
    return this.song.chords[Math.floor(this.step / 16) % this.song.chords.length]!;
  }
  private playStep(step: number, time: number): void {
    const beat = step % 16;
    const { chord } = this;
    const length = 30 / this.song.bpm;
    if (beat === 0) {
      for (const note of [0, 2, 4]) this.pad(this.degree(chord + note, 0), time, length * 16, 0.05);
      this.string(this.degree(chord, -1), time, 0.2, 2.6);
    }
    if (beat === 10 && this.song.busy > 3) this.string(this.degree(chord + 4, -1), time, 0.12, 1.8);
    const digit = this.digits[beat]!;
    if ((digit + step * 3) % 8 < this.song.busy) {
      const note = [0, 2, 4, 6, 7, 9, 11, 14][digit % 8]!;
      const loud = 0.06 + (beat % 4 === 0 ? 0.03 : 0);
      this.piano(this.degree(chord + note, 1), time + digit * 0.0015, loud);
      if (this.boxLevel > 0) this.playToy(this.toys.tine, { volume: loud * 4, pitch: frequency(this.degree(chord + note, 2)) / 440, at: time, to: this.box });
    }
  }

  private envelope(time: number, peak: number, attack: number, release: number): GainNode {
    const node = this.context.createGain();
    node.gain.setValueAtTime(0.0001, time);
    node.gain.linearRampToValueAtTime(peak, time + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, time + attack + release);
    return node;
  }
  private oscillator(type: OscillatorType, hertz: number, time: number, length: number, detune = 0): OscillatorNode {
    const node = this.context.createOscillator();
    node.type = type;
    node.frequency.setValueAtTime(hertz, time);
    node.detune.value = detune;
    node.start(time);
    node.stop(time + length);
    return node;
  }
  /** Felt on strings: a soft fundamental, quickly fading harmonics, and the knock of the key. */
  private piano(midi: number, time: number, volume: number): void {
    const hertz = frequency(midi);
    for (const [ratio, share, ring] of [[1, 1, 2.4], [2.001, 0.42, 1.3], [3.004, 0.16, 0.7], [4.01, 0.07 * this.song.brightness * 2, 0.4]] as const) {
      const gain = this.envelope(time, volume * share, 0.006, ring);
      this.oscillator("sine", hertz * ratio, time, ring + 0.1).connect(gain);
      gain.connect(this.music);
      gain.connect(this.hall);
    }
    this.noiseHit(time, volume * 0.22, 0.03, "lowpass", 500, this.music);
  }
  private string(midi: number, time: number, volume: number, ring: number): void {
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(500, time);
    filter.frequency.exponentialRampToValueAtTime(120, time + ring);
    const gain = this.envelope(time, volume, 0.012, ring);
    this.oscillator("triangle", frequency(midi), time, ring + 0.1).connect(filter).connect(gain).connect(this.music);
  }
  private pad(midi: number, time: number, length: number, volume: number): void {
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(220 + this.song.brightness * 500, time);
    filter.frequency.linearRampToValueAtTime(320 + this.song.brightness * 1100, time + length * 0.6);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume, time + length * 0.35);
    gain.gain.linearRampToValueAtTime(0.0001, time + length * 1.2);
    for (const detune of [-7, 6]) this.oscillator("sawtooth", frequency(midi), time, length * 1.25, detune).connect(filter);
    filter.connect(gain);
    gain.connect(this.music);
    gain.connect(this.hall);
  }
  private noiseHit(time: number, volume: number, length: number, type: BiquadFilterType, hertz: number, to: AudioNode, sweepTo?: number, resonance = 1): void {
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = this.context.createBiquadFilter();
    filter.type = type;
    filter.Q.value = resonance;
    filter.frequency.setValueAtTime(hertz, time);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, time + length);
    source.connect(filter).connect(this.envelope(time, volume, 0.003, length)).connect(to);
    source.start(time, Math.random());
    source.stop(time + length + 0.05);
  }

  // ---- Voices ----

  /** Plays part of a reel through whatever it is coming out of. `pan` is -1 left to 1 right. Returns how to stop it. */
  speak(reel: AudioBuffer, start: number, length: number, device: Device, pan: number): () => void {
    const { context } = this;
    const source = context.createBufferSource();
    source.buffer = reel;
    const panner = context.createStereoPanner();
    panner.pan.value = clamp(pan, -0.8, 0.8);
    const filter = (type: BiquadFilterType, hertz: number, q = 0.7, gain = 0) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = hertz;
      node.Q.value = q;
      node.gain.value = gain;
      return node;
    };
    const chain: AudioNode[] =
      device === "radio"
        ? [filter("highpass", 260), filter("lowpass", 3900), filter("peaking", 1500, 0.9, 5), drive(context, 2.2)]
        : device === "telephone"
          ? [filter("highpass", 480, 0.9), filter("lowpass", 2700, 0.9), filter("peaking", 1100, 1.2, 7), drive(context, 3.4)]
          : device === "intercom"
            ? [filter("highpass", 200), filter("lowpass", 2300), drive(context, 5)]
            : [filter("lowpass", 8000)];
    let last: AudioNode = source;
    for (const node of chain) last = last.connect(node);
    last.connect(panner).connect(this.voices);
    const wet = context.createGain();
    wet.gain.value = device === "intercom" ? 0.9 : device === "air" ? 0.25 : 0.16;
    panner.connect(wet).connect(this.hall);
    source.start(context.currentTime + 0.04, start, length + 0.12);
    this.speaking++;
    this.glide(this.duck.gain, 0.42, 0.25);
    source.onended = () => {
      this.speaking--;
      if (this.speaking === 0) this.glide(this.duck.gain, 1, 1.2);
    };
    let line: AudioBufferSourceNode | null = null;
    if (device === "telephone" || device === "radio") {
      line = context.createBufferSource();
      line.buffer = this.crackle;
      const level = context.createGain();
      level.gain.value = device === "telephone" ? 0.11 : 0.05;
      line.connect(level).connect(panner);
      line.start(context.currentTime, Math.random() * 2, length + 0.3);
    }
    return () => {
      source.stop();
      line?.stop();
    };
  }

  // ---- Effects ----

  private tone(type: OscillatorType, from: number, to: number, length: number, volume: number, delay = 0, output: AudioNode = this.effects): void {
    const time = this.context.currentTime + delay;
    const node = this.oscillator(type, from, time, length + 0.05);
    node.frequency.exponentialRampToValueAtTime(Math.max(20, to), time + length);
    node.connect(this.envelope(time, volume, 0.004, length)).connect(output);
  }
  private get now(): number {
    return this.context.currentTime;
  }

  /** A small bulb comes on: a glass tick, and a note of the chord that is playing. */
  read(run: number): void {
    this.piano(this.degree(this.chord + [0, 2, 4, 7, 9, 11, 14, 16][run % 8]!, 2), this.now, 0.13);
    this.noiseHit(this.now, 0.1, 0.02, "highpass", 5200, this.effects);
  }
  /** A hall lamp: the relay, then the ballast. */
  clunk(volume = 1): void {
    this.noiseHit(this.now, 0.7 * volume, 0.07, "lowpass", 900, this.effects, 160);
    this.tone("sine", 128, 62, 0.16, 0.5 * volume);
    this.noiseHit(this.now + 0.012, 0.2 * volume, 0.05, "bandpass", 2300, this.effects, 1500, 6);
    this.tone("sawtooth", 100, 100, 0.9, 0.018 * volume, 0.1);
  }
  /** Flat. No note, and hardly any echo. */
  coldLamp(): void {
    this.noiseHit(this.now, 0.18, 0.03, "highpass", 1800, this.master);
  }
  railJoint(speed: number): void {
    for (const delay of [0, 0.62 / Math.max(2, speed)]) this.noiseHit(this.now + delay, 0.16, 0.05, "bandpass", 420, this.effects, 210, 2.4);
  }
  strike(): void {
    this.noiseHit(this.now, 0.055 + Math.random() * 0.03, 0.018, "bandpass", 2400 + Math.random() * 900, this.effects, undefined, 3);
  }
  ring(): void {
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 14; j++) {
        this.tone("sine", 1240, 1236, 0.09, 0.07, i * 0.62 + j * 0.032);
        this.tone("sine", 1560, 1554, 0.08, 0.05, i * 0.62 + j * 0.032 + 0.016);
      }
    }
  }
  pickUp(): void {
    this.noiseHit(this.now, 0.3, 0.04, "bandpass", 1500, this.effects, 700, 2);
    this.noiseHit(this.now + 0.09, 0.16, 0.05, "bandpass", 900, this.effects, 500, 2);
  }
  /** A teller's bell. */
  bell(volume = 1): void {
    for (const [ratio, share, ring] of [[1, 1, 1.9], [2.76, 0.5, 0.9], [5.4, 0.25, 0.4]] as const) {
      const gain = this.envelope(this.now, 0.13 * volume * share, 0.002, ring);
      this.oscillator("sine", 1568 * ratio, this.now, ring + 0.1).connect(gain);
      gain.connect(this.effects);
    }
  }
  brake(): void {
    this.noiseHit(this.now, 0.24, 0.9, "bandpass", 2900, this.effects, 1900, 14);
    this.noiseHit(this.now, 0.3, 0.5, "lowpass", 500, this.effects, 90);
  }
  fastGear(): void {
    this.noiseHit(this.now, 0.3, 0.06, "lowpass", 800, this.effects, 200);
    this.tone("triangle", 70, 190, 1.1, 0.12);
  }
  key(): void {
    this.noiseHit(this.now, 0.22, 0.025, "bandpass", 1900 + Math.random() * 700, this.effects, undefined, 2);
    this.noiseHit(this.now + 0.055, 0.1, 0.02, "bandpass", 1300, this.effects, undefined, 2);
  }
  denied(): void {
    for (const delay of [0, 0.17]) this.tone("square", 132, 128, 0.12, 0.09, delay);
  }
  confirm(): void {
    this.bell(0.7);
    this.noiseHit(this.now + 0.05, 0.4, 0.12, "lowpass", 700, this.effects, 130);
  }
  plate(): void {
    for (const [i, hertz] of [880, 1318, 1760].entries()) this.tone("sine", hertz, hertz * 0.998, 1.4 - i * 0.2, 0.09, i * 0.11);
    this.noiseHit(this.now, 0.2, 0.05, "bandpass", 3400, this.effects, undefined, 8);
  }
  meow(volume = 1, pitch = 1): void {
    this.tone("triangle", (620 + Math.random() * 180) * pitch, 340 * pitch, 0.24, 0.05 * volume);
  }
  scrape(volume = 1): void {
    this.noiseHit(this.now, 0.16 * volume, 0.35, "bandpass", 340 + Math.random() * 160, this.effects, 240, 5);
  }
  /** A sheet of paper is folded open. */
  unfold(pitch = 1, volume = 1): void {
    this.noiseHit(this.now, 0.2 * volume, 0.11, "bandpass", 1300 * pitch, this.effects, 3400 * pitch, 1.4);
  }
  door(seconds: number): void {
    this.noiseHit(this.now, 0.5, seconds, "lowpass", 180, this.effects, 90);
    this.noiseHit(this.now + 0.3, 0.06, seconds * 0.8, "bandpass", 760, this.effects, 520, 18);
    this.noiseHit(this.now + seconds, 0.8, 0.5, "lowpass", 240, this.effects, 60);
  }
  powerDown(): void {
    this.tone("sawtooth", 94, 22, 3.4, 0.16);
    this.noiseHit(this.now, 0.3, 3, "bandpass", 700, this.effects, 70);
  }
  horn(): void {
    for (const hertz of [116, 147, 233]) this.tone("sawtooth", hertz, hertz * 0.99, 0.9, 0.06);
  }

  // ---- Toys ----

  private playToy(buffer: AudioBuffer, { volume = 1, pitch = 1, at = this.now, below = 0, pan = 0, to = this.effects }: { volume?: number; pitch?: number; at?: number; /** Leaves out what is higher, in hertz. */ below?: number; pan?: number; to?: AudioNode } = {}): void {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    let last: AudioNode = source;
    if (below) {
      const filter = this.context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = Math.min(below, this.context.sampleRate / 2);
      last = last.connect(filter);
    }
    if (pan) {
      const panner = this.context.createStereoPanner();
      panner.pan.value = clamp(pan, -0.8, 0.8);
      last = last.connect(panner);
    }
    const level = this.context.createGain();
    level.gain.value = volume;
    last.connect(level).connect(to);
    source.start(at);
  }
  /** Two wooden blocks meet. Each `step` is a note higher than the one before. */
  tock(step = 0, volume = 1): void {
    const note = Math.round(step);
    this.playToy(this.toys.tock, { volume: 0.8 * volume, pitch: 2 ** ([0, 2, 4, 7, 9][((note % 5) + 5) % 5]! / 12 + Math.floor(note / 5)) });
  }
  /** That doesn't go there. */
  boing(volume = 1, pitch = 1): void {
    this.playToy(this.toys.boing, { volume: 0.6 * volume, pitch: pitch * (0.94 + Math.random() * 0.12) });
  }
  /** Small things, all at once and then not. `count` marbles take `seconds` to come to rest. */
  rattle(count: number, seconds: number, madeOf: toys.MadeOf = "glass"): void {
    // More than this many a second are heard as one noise anyway.
    const hits = Math.min(count * 3, Math.ceil(seconds * 45), 140);
    for (let i = 0; i < hits; i++) {
      const part = Math.random() ** 1.7;
      this.playToy(this.toys[madeOf], { at: this.now + part * seconds, volume: (0.07 + Math.random() * 0.2) * (1 - part * 0.75), pitch: 0.8 + Math.random() * 0.5, pan: Math.random() - 0.5 });
    }
  }
  /** Dry wood, turning under a weight. */
  creak(seconds = 1, volume = 1): void {
    this.playToy(this.toys.creak, { volume: 0.3 * volume, pitch: clamp(1 / seconds, 0.55, 1.8) * (0.94 + Math.random() * 0.12) });
  }
  pop(pitch = 1, volume = 1): void {
    this.playToy(this.toys.pop, { volume: 0.7 * volume, pitch: pitch * (0.93 + Math.random() * 0.14) });
  }
  /** One click of a handle. `part` is how far along it is, 0 to 1. */
  ratchet(part: number): void {
    this.playToy(this.toys.tooth, { volume: 0.4 + part * 0.15, pitch: 0.92 + part * 0.3 });
  }
  /** The duck, or a new wheel: the lower the bigger. */
  squeak(pitch = 1, volume = 1): void {
    this.playToy(this.toys.squeak, { volume: 0.4 * volume, pitch: pitch * (0.95 + Math.random() * 0.1) });
  }
  /** The wagon's whistle. `far` is 0 for this one, and 1 for one that answers from the other end of the line. */
  toot(volume = 1, far = 0): void {
    const below = far ? 5000 - far * 3400 : 0;
    this.playToy(this.toys.toot, { volume: volume * 0.36 * (1 - far * 0.8), below });
    if (far) this.playToy(this.toys.toot, { volume: volume * far * 0.45, below, at: this.now + far * 0.09, to: this.hall });
  }
  /** A kettle that has been told it's a train: two short, one that is much too high, and then it loses its breath. */
  kettle(volume = 1): void {
    for (const [at, pitch] of [[0, 1.7], [0.17, 1.7], [0.36, 2.35]] as const) this.playToy(this.toys.toot, { volume: volume * 0.26, pitch, at: this.now + at });
    this.playToy(this.toys.squeak, { volume: volume * 0.3, pitch: 1.55, at: this.now + 0.86 });
    this.playToy(this.toys.squeak, { volume: volume * 0.2, pitch: 1.2, at: this.now + 1.08 });
  }
  /** Somebody very small with a very small trumpet, for something very easy. */
  fanfare(): void {
    for (const [at, pitch] of [[0, 1], [0.15, 1], [0.3, 1], [0.45, 4 / 3], [0.78, 1.122], [0.93, 1.5]] as const) this.playToy(this.toys.toot, { volume: 0.3, pitch, at: this.now + at });
  }
  /** The wagon comes down on its axle. */
  thump(volume = 1): void {
    this.playToy(this.toys.felt, { volume: 0.9 * volume, pitch: 0.62 });
    this.playToy(this.toys.box, { volume: 0.7 * volume, pitch: 0.55, at: this.now + 0.006 });
    // Everything on it jumps.
    this.rattle(6, 0.35, "wood");
  }
  /** Somebody enormous puts a foot down. */
  stomp(volume = 1, pitch = 1): void {
    this.playToy(this.toys.stomp, { volume: volume * 0.85, pitch });
    this.playToy(this.toys.stomp, { volume: volume * 0.35, pitch, at: this.now + 0.03, to: this.hall });
  }
  /** A step of the giant. `near` is how loud it is, up to 1: until 0.9 it is somewhere out there and only felt, and then it is here. */
  giantStep(near: number): void {
    const isHere = near >= 0.9;
    const below = isHere ? 900 : 90 + 160 * near;
    // What is so low is hardly heard on a small speaker, so its echo says the rest.
    this.playToy(this.toys.stomp, { volume: near * (isHere ? 1 : 1.5), pitch: 0.45, below });
    this.playToy(this.toys.stomp, { volume: near * 0.7, pitch: 0.45, below: below * 2, at: this.now + 0.05, to: this.hall });
    if (!isHere) return;
    // The heel, and then the rest of it, and then what was standing on the floor.
    this.playToy(this.toys.stomp, { volume: near * 0.5, pitch: 0.6, below: 500, at: this.now + 0.09 });
    for (const [at, step] of [[0.4, 1], [0.62, 0], [0.95, 2]] as const) this.playToy(this.toys.tock, { volume: 0.22 * near, pitch: 0.7 + step * 0.12, at: this.now + at, pan: step * 0.4 - 0.4 });
  }
  /** It breathes in, waits, and breathes out: nine seconds, and only once in an ending. */
  giantBreath(volume = 1): void {
    this.playToy(this.toys.sigh, { volume: 0.5 * volume });
    this.playToy(this.toys.sigh, { volume: 0.3 * volume, at: this.now + 0.08, to: this.hall });
  }
  /** Old wood that moves, for as long as the giant does. */
  giantCreak(seconds = 1.6, volume = 1): void {
    const pitch = clamp(1.12 / seconds, 0.35, 0.8);
    this.playToy(this.toys.creak, { volume: 0.34 * volume, pitch, below: 1400 });
    this.playToy(this.toys.creak, { volume: 0.2 * volume, pitch: pitch * 0.8, below: 700, at: this.now + 0.12, to: this.hall });
  }
  /** Something round and enormous comes nearer over boards. */
  roll(volume = 1, pitch = 1): void {
    this.playToy(this.toys.roll, { volume: 0.8 * volume, pitch });
  }
  tear(volume = 1, pitch = 1): void {
    this.playToy(this.toys.tear, { volume: 0.8 * volume, pitch });
  }
  /** Parcel tape, off the roll and once round. */
  tape(volume = 1, pitch = 1): void {
    this.playToy(this.toys.tape, { volume: 0.8 * volume, pitch });
  }
  /** Something large goes backwards, and wants everybody to know. */
  beep(volume = 1, pitch = 1): void {
    this.playToy(this.toys.beep, { volume: 0.32 * volume, pitch });
  }
  /** Somebody next door hums to themselves. */
  humThroughWall(volume = 1, pitch = 1): void {
    this.playToy(this.toys.humThroughWall, { volume: 0.3 * volume, pitch });
  }
  /** Something lands: `mass` in kilograms, `speed` in metres a second. Heavy is low, and hard is bright. */
  impact(mass: number, speed: number, madeOf: toys.MadeOf = "wood", pan = 0): void {
    const volume = clamp(speed / 6, 0, 1) ** 1.3 * clamp((mass / 0.2) ** 0.25, 0.4, 1.4) * 0.6;
    // A thing that has come to rest goes on touching the floor, and a heap lands as one.
    if (volume < 0.012 || this.now - (this.lastImpact.get(madeOf) ?? -1) < 0.035) return;
    this.lastImpact.set(madeOf, this.now);
    this.playToy(this.toys[madeOf], { volume, pitch: clamp((0.2 / mass) ** (1 / 3), 0.5, 1.9) * (0.94 + Math.random() * 0.12), below: 900 + speed * 2200, pan });
  }
}

/** Samples a second: enough for what is no higher than a breath, and the least that every browser takes. */
const AIR_RATE = 8000;
function makeToys(context: BaseAudioContext) {
  const { sampleRate } = context;
  const buffer = (samples: Float32Array<ArrayBuffer>) => {
    const made = context.createBuffer(1, samples.length, sampleRate);
    made.copyToChannel(samples, 0);
    return made;
  };
  // There is nothing high in it, and it is long.
  const airy = (samples: Float32Array<ArrayBuffer>) => {
    const made = context.createBuffer(1, samples.length, AIR_RATE);
    made.copyToChannel(samples, 0);
    return made;
  };
  const { tock, boing, creak, pop, tooth, squeak, hum, tine, toot, hit, stomp, sigh, roll, tear, tape, beep, humThroughWall } = toys;
  const struck = Object.fromEntries(Object.keys(toys.MADE_OF).map((madeOf) => [madeOf, buffer(hit(sampleRate, madeOf as toys.MadeOf))])) as Record<toys.MadeOf, AudioBuffer>;
  return {
    ...struck,
    tock: buffer(tock(sampleRate)),
    boing: buffer(boing(sampleRate)),
    creak: buffer(creak(sampleRate)),
    pop: buffer(pop(sampleRate)),
    tooth: buffer(tooth(sampleRate)),
    squeak: buffer(squeak(sampleRate)),
    hum: buffer(hum(sampleRate)),
    tine: buffer(tine(sampleRate)),
    toot: buffer(toot(sampleRate)),
    stomp: buffer(stomp(sampleRate)),
    sigh: airy(sigh(AIR_RATE)),
    roll: buffer(roll(sampleRate)),
    tear: buffer(tear(sampleRate)),
    tape: buffer(tape(sampleRate)),
    beep: buffer(beep(sampleRate)),
    humThroughWall: buffer(humThroughWall(sampleRate)),
  };
}

/** A small speaker, being asked for more than it has. */
function drive(context: BaseAudioContext, amount: number): WaveShaperNode {
  const node = context.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) curve[i] = Math.tanh((i / 511.5 - 1) * amount) / Math.tanh(amount);
  node.curve = curve;
  return node;
}

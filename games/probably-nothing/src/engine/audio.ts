import type { Device } from "../story/cast.ts";
import type { WheelState } from "../world/wagon.ts";
import { Echoes } from "./echoes.ts";
import { type Ear, type Heard, heardFrom, type Point } from "./from-there.ts";
import { atOnce, inSlices } from "./in-slices.ts";
import { frequency, inTuneWith, LYDIAN, MAJOR, MINOR, NOTES_IN, PHRYGIAN, type Tuned, tuning } from "./in-tune.ts";
import { clamp, lerp } from "./math.ts";
import { Beat, Part } from "./notes-ahead.ts";
import { turnDown, wake } from "./open-sound.ts";
import { type Place, Places, staysFor } from "./places.ts";
import type { RoomId } from "./room.ts";
import { musicLevel, Theme } from "./theme.ts";
import { DUCKS, type MadeOf, TOY_SOUNDS, type ToySound } from "./toy-sounds.ts";
import { bedOf, type Hit, HowOften, pairAt, wheelsIn } from "./wheels.ts";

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
  /** What makes it as loud as the others: a slow song has fewer notes, and a dark one is heard less. */
  volume: number;
}

const SONGS = {
  // Its notes are those of the theme, which goes round by itself.
  cabin: { bpm: 84, root: 48, scale: MAJOR, chords: [0, 3, 5, 4], busy: 0, brightness: 0.3, volume: 1 },
  bright: { bpm: 96, root: 48, scale: LYDIAN, chords: [0, 4, 1, 5], busy: 4, brightness: 0.5, volume: 1.09 },
  silly: { bpm: 112, root: 50, scale: MAJOR, chords: [0, 5, 3, 4], busy: 6, brightness: 0.6, volume: 0.95 },
  grand: { bpm: 104, root: 43, scale: MINOR, chords: [0, 5, 2, 6], busy: 6, brightness: 0.55, volume: 1.07 },
  grief: { bpm: 60, root: 45, scale: MINOR, chords: [0, 5, 3, 4], busy: 2, brightness: 0.2, volume: 1.37 },
  engine: { bpm: 100, root: 40, scale: PHRYGIAN, chords: [0, 0, 1, 0], busy: 5, brightness: 0.35, volume: 1.13 },
  uneasy: { bpm: 72, root: 42, scale: PHRYGIAN, chords: [0, 1, 0, 6], busy: 2, brightness: 0.18, volume: 1.3 },
  // The machine has kept this time all along.
  together: { bpm: 84, root: 48, scale: MAJOR, chords: [0, 4, 5, 3], busy: 6, brightness: 0.55, volume: 1.05 },
} satisfies Record<string, Song>;
export type SongId = keyof typeof SONGS;

const CRYO_BPM = 84;
/** Seconds that notes go in ahead of time: longer than any pause of the page that we have measured, on the way and while a place loads. */
const AHEAD = { onTheWay: 1.2, loading: 4 };
/** Seconds in which notes go that were in already when another song begins: of the tune, and of the ground under it. */
const TAKEN_BACK_IN = { tune: 0.12, ground: 0.4 };
/** Seconds from asking for a song to its first note. */
const BEGINS_IN = 0.3;
/** Seconds after the last word in which the wheels still hold back: REST_SECONDS in src/story/talk.ts. That quiet belongs to whoever listened. */
const REST_AFTER_WORDS = 3.5;
/** Makes a pair of knocks as loud as loudness.ts says. */
const WHEELS_AT = 0.165;
/** How loud the song and the rigs go on while somebody speaks, and in how many seconds they get there: a line may be over in one. */
const UNDER_A_VOICE = { song: 0.29, rigs: 0.5, within: 0.15 };
/** What goes on by itself, where people lost what they had: 3 dB less. */
const QUIETER = 0.71;
/** After the limiter, which makes up for what it takes away and a little more. */
const AFTER_LIMITER = 0.9;
/** The limiter takes 3 ms to notice a bang. What is over `from` until then is bent, and nothing ever gets over `most`: 1 dB under the top. `hears` is how much more than the top it can be given. */
const CEILING = { from: 0.7, most: 0.88, hears: 4 } as const;
/** Seconds in which the same sound again is a crowd of them. */
const CROWDED_WITHIN = 0.1;
/** Seconds from the moment that everything is turned down until nothing is worked out any more. */
const STILL_AFTER = 0.3;
/** Seconds that the hum takes to join in when it is worked out after somebody wanted to hear it. */
const HUM_JOINS_IN = 0.5;
/** Those that take under 5 ms. They are made on the spot if they are wanted before their turn. */
const QUICK: ReadonlySet<ToySound> = new Set(["tock", "pop", "tooth", "tape", "creak", "wood", "box", "glass", "felt", "rubber", "paper"]);

/** What each of the three volumes in the settings is for. */
type Group = "music" | "effects" | "voices";
/** Where sounds go in. The musical box keeps to the volume of the music, but not to what the story does with it. The world is what goes on by itself, and rigs make way for a voice. */
type Entrance = Group | "musicalBox" | "world" | "rigs";

/** The way straight out and the way through the echo. They are always turned together, or the echo would give away what has been turned down. */
class Ways {
  readonly dry: GainNode;
  readonly wet: GainNode;
  constructor(context: AudioContext, to: { dry: AudioNode; wet: AudioNode }, level = 1) {
    const way = (onwards: AudioNode) => {
      const node = context.createGain();
      node.gain.value = level;
      node.connect(onwards);
      return node;
    };
    [this.dry, this.wet] = [way(to.dry), way(to.wet)];
  }
  /** Without `seconds` it is so at once. */
  turn(level: number, seconds = 0): void {
    for (const { gain } of [this.dry, this.wet]) glide(gain, level, seconds, this.dry.context.currentTime);
  }
}
function glide(param: AudioParam, value: number, seconds: number, now: number): void {
  param.cancelScheduledValues(now);
  if (seconds > 0) param.setTargetAtTime(value, now, Math.max(0.01, seconds / 3));
  else param.setValueAtTime(value, now);
}

/** How much of each goes into the room, for all of it that goes straight out. */
const ECHO = { music: 0.45, theme: 0.1, musicalBox: 0.3, voices: 0.16, intercom: 0.9, effects: 0.35 };
/** What goes in with this much is heard as loud as it says, at the usual volume for effects. */
const AS_IT_IS = 1.25;
/** Root mean square of the words of a line before it goes into a speaker. Each is brought to it, for no two were recorded equally loud. */
const SPOKEN_AT = 0.13;
/** What brings the words out of each speaker to the same loudness. */
const COMES_OUT_AT: Record<Device, number> = { radio: 0.61, telephone: 0.59, intercom: 0.36 };
/** Root mean square of his loud syllables, once his small speaker is through with them: 19 in 20 moments of his recordings are under it. */
const HIS_LOUDEST = 0.4;

/** How loud the foot of the giant is, and the cups on the shelf that tremble under it, by how near it is. */
const GIANT_STEPS = [{ near: 0, foot: 0, cups: 0 }, { near: 0.15, foot: 0.045, cups: 0.24 }, { near: 0.3, foot: 0.087, cups: 0.39 }, { near: 0.55, foot: 0.19, cups: 0.52 }, { near: 0.9, foot: 0.42, cups: 0.62 }, { near: 1, foot: 0.47, cups: 0.68 }] as const;
function stepAt(near: number): { foot: number; cups: number } {
  const next = GIANT_STEPS.findIndex((step) => step.near >= near);
  const [from, to] = [GIANT_STEPS[Math.max(0, next - 1)]!, GIANT_STEPS.at(next)!];
  const t = clamp((near - from.near) / (to.near - from.near || 1), 0, 1);
  return { foot: lerp(from.foot, to.foot, t), cups: lerp(from.cups, to.cups, t) };
}

/** What falls on a rug or on felt loses its edge, and the cloth is heard as well. */
const ON_CLOTH = { volume: 0.42, below: 500, perSpeed: 80, joins: 0.45, joined: { below: 300, pitch: 0.8 } };
/** Rubber that lands faster than this, in metres a second, squeaks for a moment. */
const SQUEAKS = { from: 2, volume: 0.25, pitch: 1.15, seconds: 0.12 };

/** Seconds without a camera after which nobody listens from there any more. */
const LISTENS_FOR = 1;
/** Of a voice: how far aside, and the time constant with which it follows a head that turns. */
const MOST_ASIDE = 0.5;
const TURNS_IN = 0.12;
/** Brings what is on the line to where it is drawn. */
interface Bend {
  toWorld(point: Point): Point;
}

/** Where whoever speaks sits, asked anew whenever somebody listens. */
type Seats = Partial<Record<Device, () => Point>>;

interface HowPlayed {
  volume?: number;
  pitch?: number;
  at?: number;
  /** Leaves out what is higher, in hertz. */
  below?: number;
  /** Leaves out what is lower. */
  above?: number;
  pan?: number;
  to?: AudioNode;
  /** No more of it than this. */
  seconds?: number;
}
interface Played {
  source: AudioBufferSourceNode;
  level: AudioParam;
  at: number;
  volume: number;
}
/** What somebody does with a whistle that is blowing. */
export interface Toot {
  /** The cord goes up. */
  release(): void;
  /** Its pitch, as a share of its own. */
  bend(share: number): void;
}
/** Seconds: a whistle that is let go before the first of them stops then, and is gone after the others. */
const PIP = { under: 0.2, fades: 0.07 };
/** Seconds in which a whistle gets to another pitch. */
const BENDS_IN = 0.06;
/** Seconds in which a sound goes that is cut off. */
const CUT_IN = 0.03;
function endAfter({ source, level, at, volume }: Played, seconds: number, fades: number): void {
  level.setValueAtTime(volume, at + seconds - fades);
  level.linearRampToValueAtTime(0, at + seconds);
  source.stop(at + seconds);
}

/** Everything there is to hear. The voices are recorded; the rest is made here, and the tune is the hash of the block you're in. */
export class GameAudio {
  readonly context: AudioContext;
  private readonly faders: Record<Group, Ways>;
  /** After the story's own, so what is asked for while the settings are open leaves that alone. */
  private readonly hush: Ways;
  private readonly gate: Ways;
  /** Make room for whoever is speaking. */
  private readonly duck: Ways;
  private readonly rigsDuck: Ways;
  /** Softer where people lost what they had. */
  private readonly world: Ways;
  private readonly entrances: Record<Entrance, Ways>;
  private readonly waysIn = new Map<string, AudioNode>();
  /** How to stop each recording that is playing. */
  private readonly speaking = new Set<() => void>();
  private hasVolume = false;
  private stillness: ReturnType<typeof setTimeout> | undefined;
  /** Where nearly every effect goes in, and what goes on by itself, whether or not anybody touches it: from nowhere in particular. */
  private readonly nowhere: { effects: AudioNode; around: AudioNode };
  private readonly places: Places;
  /** Where whatever sounds now comes from. */
  private place: Place | null = null;
  /** Whoever listens, since when, and how what is on the line is bent into the world. */
  private listener: { ear: Ear; since: number; bend: Bend | null } | null = null;
  private seats: Seats = {};
  /** The voices that are to be heard now, and where from. */
  private readonly voices = new Map<StereoPannerNode, Device>();
  /** For what is only heard from the other end of the line, or a moment after the sound itself. */
  private readonly echoes: AudioNode;
  private theme: Theme | null;
  private readonly rooms: Echoes;
  private readonly noise: AudioBuffer;
  private readonly crackle: AudioBuffer;
  private readonly rumble: { gain: GainNode; filter: BiquadFilterNode };
  private readonly wind: GainNode;
  private readonly cooler: GainNode;
  private readonly breaths: Beat;
  private readonly rigs: GainNode;
  private readonly steam: GainNode;
  private readonly humming: GainNode;
  private readonly box: GainNode;
  private boxLevel = 0;
  private readonly made = new Map<ToySound, AudioBuffer>();
  /** Resolves once every toy has its sound. */
  readonly whenToysSound: Promise<void>;
  private goOnMaking: (() => void) | null = null;
  /** When each of the sounds that come in crowds was begun lately. */
  private readonly crowds = new Map<ToySound, number[]>();
  private readonly lastImpact = new Map<MadeOf, number>();
  /** What the robot says, as it is recorded: before its volume, for that has nothing to do with how he moves. */
  private readonly ear: AnalyserNode;
  private readonly heardByEar: Float32Array<ArrayBuffer>;
  private song: Song = SONGS.cabin;
  /** How fast each toy is played for its notes to be those of the song. A sound keeps the rate that it began with. */
  private tuned: Tuned = inTuneWith(SONGS.cabin);
  private lastBrass = 0;
  private hums: AudioBufferSourceNode | null = null;
  private songId: SongId | null = null;
  /** The quarters of the song, or of the room's own time without one. The wheels take their places on them. */
  private quarters!: Beat;
  private beatSeconds!: number;
  private readonly howOften = new HowOften();
  private wheelSpeed = 0;
  private wheel: WheelState = "fine";
  private bed = bedOf("cabin");
  /** The beat that the wagon set off on, or null while it stands. */
  private setsOff: number | null = null;
  /** What the wheels are still to do. */
  private toCome: Played[] = [];
  /** When somebody spoke last. */
  private lastWord = -Infinity;
  /** The eighths of the song that is playing. */
  private eighths: Beat | null = null;
  private readonly ground: Part;
  private readonly tune: Part;
  /** The tune once more, on the musical box. */
  private readonly tines: Part;
  private isBusyLoading: boolean;
  private coolerLevel = 0;
  private digits: number[] = Array.from({ length: 16 }, (_, i) => (i * 7) % 16);

  /** `theme` may be playing already, since the first screen. `isLoading`: the sounds of the toys wait until the first place is there. */
  constructor(context: AudioContext, { theme = null, isLoading = false }: { theme?: Theme | null; isLoading?: boolean } = {}) {
    this.context = context;
    this.theme = theme;
    this.isBusyLoading = isLoading;
    const gain = (value: number, to?: AudioNode) => {
      const node = context.createGain();
      node.gain.value = value;
      if (to) node.connect(to);
      return node;
    };
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    const ceiling = context.createWaveShaper();
    ceiling.curve = ceilingCurve();
    ceiling.connect(context.destination);
    limiter.connect(gain(AFTER_LIMITER / CEILING.hears, ceiling));
    this.rooms = new Echoes(context, limiter, "cabin");

    const out = { dry: limiter, wet: this.rooms.entrance };
    this.faders = { music: new Ways(context, out, 0.5), effects: new Ways(context, out, 0.8), voices: new Ways(context, out) };
    this.hush = new Ways(context, this.faders.music);
    this.gate = new Ways(context, this.hush);
    this.duck = new Ways(context, this.gate);
    this.world = new Ways(context, this.faders.effects);
    this.rigsDuck = new Ways(context, this.world);
    this.entrances = { ...this.faders, music: this.duck, musicalBox: this.faders.music, world: this.world, rigs: this.rigsDuck };
    this.nowhere = { effects: this.out("effects", ECHO.effects), around: this.out("world", ECHO.effects) };
    this.places = new Places(context, this.faders.effects);
    this.echoes = this.out("effects", AS_IT_IS, 0);
    this.ground = new Part(this.out("music", ECHO.music));
    this.tune = new Part(this.out("music", ECHO.music));
    this.ear = context.createAnalyser();
    this.ear.fftSize = 2048;
    this.heardByEar = new Float32Array(this.ear.fftSize);

    this.noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    this.crackle = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
    const clicks = this.crackle.getChannelData(0);
    for (let i = 0; i < clicks.length; i++) clicks[i] = Math.random() < 0.0012 ? (Math.random() * 2 - 1) * Math.random() : (Math.random() * 2 - 1) * 0.02;

    this.rumble = { gain: gain(0, this.around), filter: context.createBiquadFilter() };
    this.rumble.filter.type = "lowpass";
    this.rumble.filter.frequency.value = 90;
    this.loop(this.noise).connect(this.rumble.filter).connect(this.rumble.gain);
    this.wind = gain(0, this.out("world", 0));
    this.cooler = gain(0, this.out("world", 0));
    this.breaths = new Beat(context.currentTime, 60 / CRYO_BPM);
    this.keepTime(context.currentTime, SONGS.cabin);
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
    this.rigs = gain(0, this.out("rigs", ECHO.effects));
    for (const [hertz, volume] of [[47, 0.105], [94.6, 0.063], [141, 0.034], [212, 0.017]] as const) {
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
    this.loop(this.noise).connect(fans).connect(gain(0.147, this.rigs));
    this.steam = gain(0, this.around);
    const hiss = context.createBiquadFilter();
    hiss.type = "highpass";
    hiss.frequency.value = 2600;
    this.loop(this.noise).connect(hiss).connect(gain(0.12, this.steam));

    this.humming = gain(0, this.around);
    this.box = gain(0, this.out("musicalBox", ECHO.musicalBox));
    this.tines = new Part(this.box);
    theme?.leadTo(this.wayForTheme);
    this.whenToysSound = this.makeToys();
  }

  /** The only way in for whatever makes a sound: `dry` of it straight, and `echo` of it into the room. Both keep to the volume of their group. */
  private out(to: Entrance, echo: number, dry = 1): AudioNode {
    const name = `${to} ${echo} ${dry}`;
    let entrance = this.waysIn.get(name);
    if (!entrance) {
      const { context, entrances: { [to]: ways } } = this;
      entrance = context.createGain();
      for (const [share, way] of [[dry, ways.dry], [echo, ways.wet]] as const) {
        if (share === 0) continue;
        const part = context.createGain();
        part.gain.value = share;
        entrance.connect(part).connect(way);
      }
      this.waysIn.set(name, entrance);
    }
    return entrance;
  }

  /** A little softer than it is on the first screen, or it would lead more than any other song. */
  private get wayForTheme(): AudioNode {
    return this.out("music", ECHO.theme, 0.85);
  }

  private loop(buffer: AudioBuffer): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start(0, Math.random());
    return source;
  }
  private glide(param: AudioParam, value: number, seconds: number): void {
    glide(param, value, seconds, this.context.currentTime);
  }

  /** As long as a place is being fetched and built: notes go in further ahead, and nothing is worked out that can wait. */
  get isLoading(): boolean {
    return this.isBusyLoading;
  }
  set isLoading(isLoading: boolean) {
    this.isBusyLoading = isLoading;
    this.goOnMaking?.();
    // What comes next may stop the page for longer than until the next picture.
    this.update();
  }
  private async makeToys(): Promise<void> {
    for (const name of Object.keys(TOY_SOUNDS) as ToySound[]) {
      while (this.isBusyLoading) await new Promise<void>((done) => (this.goOnMaking = done));
      if (this.made.has(name)) continue;
      const { make, rate = this.context.sampleRate } = TOY_SOUNDS[name];
      this.keep(name, await inSlices(make(rate)));
      if (name !== "hum") continue;
      const joinsIn = this.context.createGain();
      joinsIn.gain.setValueAtTime(0, this.now);
      joinsIn.gain.linearRampToValueAtTime(1, this.now + HUM_JOINS_IN);
      this.hums = this.loop(this.made.get(name)!);
      this.hums.playbackRate.value = this.tuned.rates.hum;
      this.hums.connect(joinsIn).connect(this.humming);
    }
  }
  private keep(name: ToySound, samples: Float32Array<ArrayBuffer>): AudioBuffer {
    const buffer = this.context.createBuffer(1, samples.length, TOY_SOUNDS[name].rate ?? this.context.sampleRate);
    buffer.copyToChannel(samples, 0);
    this.made.set(name, buffer);
    return buffer;
  }
  /** Null if it isn't made yet and would hold up the picture. */
  private soundOf(name: ToySound): AudioBuffer | null {
    return this.made.get(name) ?? (QUICK.has(name) ? this.keep(name, atOnce(TOY_SOUNDS[name].make(this.context.sampleRate))) : null);
  }

  /** Each 0 to 1. Has to come out of a press if there was nothing to hear before. */
  setVolume(music: number, effects: number, voices: number): void {
    // The first time nobody has heard it any other way, and whoever wants none would hear it fade.
    const seconds = this.hasVolume ? 0.1 : 0;
    this.hasVolume = true;
    this.faders.music.turn(musicLevel(music), seconds);
    this.faders.effects.turn(effects, seconds);
    this.faders.voices.turn(voices * 1.06, seconds);
    this.voiceLevel = voices;
    clearTimeout(this.stillness);
    if (music + effects + voices > 0) turnDown(this.context, false);
    else
      this.stillness = setTimeout(() => {
        // Or the rest of a sentence comes out whenever something is turned up again.
        for (const stop of this.speaking) stop();
        turnDown(this.context, true);
      }, STILL_AFTER * 1000);
  }
  private voiceLevel = 1;
  /** Whether somebody who speaks now can be heard: a browser keeps quiet until the page has been touched. */
  get areVoicesHeard(): boolean {
    return this.voiceLevel > 0 && this.context.state === "running";
  }
  /** For every press, or the browser stays silent. Whoever has turned everything down isn't disturbed. */
  wake(): void {
    wake(this.context);
  }
  /** Where we are, by how it echoes. */
  setRoom(id: RoomId): void {
    this.rooms.goTo(id);
    this.bed = bedOf(id);
  }
  /** Works out how these echo before anybody gets there. */
  prepareRooms(...ids: RoomId[]): void {
    void this.rooms.prepare(...ids);
  }
  /** What goes on by itself holds back on a ride on which people lost something. Voices and hands don't. */
  setQuiet(isQuiet: boolean): void {
    this.world.turn(isQuiet ? QUIETER : 1, 0.5);
    for (const { gain } of this.places.around) this.glide(gain, isQuiet ? QUIETER : 1, 0.5);
  }

  // ---- Where things are ----

  private get effects(): AudioNode {
    return this.place?.entrance ?? this.nowhere.effects;
  }
  private get around(): AudioNode {
    return this.place?.around ?? this.nowhere.around;
  }
  /** Whoever looks through this camera listens, once it is where it will be drawn from. Call it every frame. On the line, whose things are bent into the world, with the line. */
  listensFrom({ matrixWorld: { elements } }: { matrixWorld: { elements: ArrayLike<number> } }, bend: Bend | null = null): void {
    const at = (column: number): Point => ({ x: elements[column * 4]!, y: elements[column * 4 + 1]!, z: elements[column * 4 + 2]! });
    const dt = this.listener ? this.now - this.listener.since : 0;
    this.listener = { ear: { position: at(3), right: at(0) }, since: this.now, bend };
    this.places.follow((point) => this.heardFrom(point), this.now, dt);
    for (const [panner, device] of this.voices) this.glide(panner.pan, this.sideOf(device) ?? 0, TURNS_IN * 3);
  }
  private heardFrom(point: Point): Heard {
    const { ear, bend } = this.listener!;
    return heardFrom(bend ? bend.toWorld(point) : point, ear);
  }
  /** Nobody listens from anywhere where no camera says so. */
  private get knowsWhere(): boolean {
    return this.listener !== null && this.now - this.listener.since < LISTENS_FOR;
  }
  /** Whatever `play` lets sound comes from this place, and goes along with it as long as it rings: so it has to be the thing's own, and not a copy. */
  from(point: Point, play: () => void): void {
    const before = this.place;
    this.place = this.knowsWhere ? this.places.lend(point, this.heardFrom(point), this.now) : null;
    try {
      play();
    } finally {
      this.place = before;
    }
  }
  /** Where the voices come from in this place, and nowhere else. One without a seat is where whoever lets it speak says. */
  sit(seats: Seats): void {
    this.seats = seats;
  }
  /** Which side a voice is on, or null if nobody knows. Words come first: they are never far on one side, never softer and never duller. */
  private sideOf(device: Device): number | null {
    const seat = this.seats[device];
    return seat && this.knowsWhere ? clamp(this.heardFrom(seat()).pan, -MOST_ASIDE, MOST_ASIDE) : null;
  }

  /** Where sounds go in that are made elsewhere, such as the breathing in the dark. They keep to the player's volume for effects. */
  get elsewhere(): AudioNode {
    return this.out("effects", ECHO.effects * 0.8, 0.8);
  }

  // ---- The things that are always there ----

  /** How fast the cart is going, in metres a second. */
  setCart(speed: number): void {
    this.glide(this.rumble.gain.gain, clamp(speed / 9, 0, 1.4) * 1.1, 0.3);
    this.glide(this.rumble.filter.frequency, 60 + speed * 11, 0.3);
  }
  /** How fast the wheels turn. They keep to the beat of the band, and the speed only says how often one hears them. */
  setWheels(speed: number): void {
    this.wheelSpeed = speed;
    if (this.howOften.at(speed, this.now) > 0) return;
    this.setsOff = null;
    this.takeWheelsBack();
  }
  /** What the left front wheel is now. */
  wheelIs(wheel: WheelState): void {
    this.wheel = wheel;
    this.takeWheelsBack();
  }
  /** The wheels go by this from now on. */
  private keepTime(begins: number, { bpm }: Song): void {
    this.beatSeconds = 60 / bpm;
    this.quarters = new Beat(begins, this.beatSeconds);
    this.setsOff = null;
    this.takeWheelsBack();
  }
  /** Whatever hasn't been heard yet won't be, and its beats are free again. */
  private takeWheelsBack(): void {
    for (const { source, at } of this.toCome) if (at > this.now) source.stop(this.now);
    this.toCome = [];
    this.quarters.goBackTo(this.now);
  }
  /** Goes in one beat ahead: longer than nearly every pause of the page, and short enough to follow the eyes of the driver. */
  private turnWheels(): void {
    const { now, quarters, beatSeconds: seconds } = this;
    const every = this.howOften.at(this.wheelSpeed, now);
    if (every === 0) return;
    this.toCome = this.toCome.filter(({ at }) => at > now);
    const hasVoice = this.speaking.size > 0 || now - this.lastWord < REST_AFTER_WORDS;
    for (const { step, at } of quarters.due(now, now + seconds)) {
      this.setsOff ??= step;
      this.toCome.push(...this.knock(wheelsIn({ at, seconds, nth: step }, every, { wheel: this.wheel, bed: this.bed, hasVoice, first: this.setsOff }), this.nowhere.around));
    }
  }
  private knock(hits: readonly Hit[], to: AudioNode): Played[] {
    return hits.flatMap(({ sound, volume, ...how }) => this.playToy(sound, { ...how, volume: volume * WHEELS_AT, to }) ?? []);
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
    this.glide(this.humming.gain, level * 0.16, 0.25);
  }
  /** The machine's cooler: a pulse tube, two dry breaths, 84 a minute. */
  cryo(volume: number): void {
    if (volume === this.coolerLevel) return;
    this.coolerLevel = volume;
    this.glide(this.cooler.gain, volume * AS_IT_IS, 0.1);
  }

  // ---- Music ----

  play(id: SongId): void {
    if (this.songId === id) return;
    const begins = this.context.currentTime + (id === "cabin" ? 0 : BEGINS_IN);
    this.keepTime(begins, SONGS[id]);
    this.songId = id;
    this.goInto(SONGS[id]);
    this.takeSongBack();
    if (id === "cabin") {
      if (!this.theme) (this.theme = new Theme(this.context)).leadTo(this.wayForTheme);
      void this.theme.play(1.5);
      // The first screen may have begun it long ago.
      return this.keepTime(this.theme.beatsFrom!, SONGS.cabin);
    }
    this.theme?.fade(3);
    this.eighths = new Beat(begins, 30 / this.song.bpm);
    for (const part of [this.ground, this.tune]) part.keepTo(new Beat(begins, 30 / this.song.bpm));
    this.update();
  }
  stop(): void {
    this.songId = null;
    this.goInto(SONGS.cabin);
    this.keepTime(this.now, SONGS.cabin);
    this.takeSongBack();
    this.theme?.fade(1);
  }
  /** Another key, for the band and for everything that has a note. */
  private goInto(song: Song): void {
    this.song = song;
    this.tuned = inTuneWith(song);
    if (this.hums) this.glide(this.hums.playbackRate, this.tuned.rates.hum, 0.4);
  }
  private takeSongBack(): void {
    this.eighths = null;
    this.ground.takeBack(TAKEN_BACK_IN.ground);
    this.takeTuneBack();
  }
  /** On the musical box too, or what it was given already would be heard twice. */
  private takeTuneBack(): void {
    for (const part of [this.tune, this.tines]) part.takeBack(TAKEN_BACK_IN.tune);
  }
  /** Fades the music out or in and leaves everything else. For the story. */
  gateMusic(level: number, seconds: number): void {
    this.gate.turn(level, seconds);
  }
  /** Turns the music down while the settings are open, whatever the story has made of it. */
  hushMusic(level: number, seconds: number): void {
    this.hush.turn(level, seconds);
  }
  /** Plays the tune on a musical box as well, and goes on when the music is silenced. 0 to 1. */
  musicBox(level: number): void {
    // The notes that are in already are without it.
    if (this.boxLevel === 0 && level > 0) this.takeTuneBack();
    this.boxLevel = level;
    this.glide(this.box.gain, level, 0.4);
  }
  /** The next sixteen notes. */
  setHash(hash: string): void {
    const hex = hash.replace(/^0x/, "");
    this.digits = Array.from({ length: 16 }, (_, i) => parseInt(hex[(i * 3 + 7) % hex.length] ?? "0", 16));
  }

  /** Call every frame. Notes go in for longer than any pause of the page that we have measured. After one that is longer still, what was missed is left out, and the beat is where it was. */
  update(): void {
    const { currentTime, state } = this.context;
    if (state !== "running") return;
    this.rooms.update();
    const until = currentTime + (this.isBusyLoading ? AHEAD.loading : AHEAD.onTheWay);
    if (this.coolerLevel > 0) {
      for (const { at } of this.breaths.due(currentTime, until)) {
        this.noiseHit(at, 1.47, 0.18, "bandpass", 900, this.cooler, 500);
        this.noiseHit(at + 0.3, 0.88, 0.18, "bandpass", 500, this.cooler, 900);
      }
    }
    this.turnWheels();
    if (!this.eighths) return;
    for (const { step, at } of this.ground.due(currentTime, until)) this.playGround(step, at);
    for (const { step, at } of this.tune.due(currentTime, until)) this.playTune(step, at);
  }
  private degree(degree: number, octave = 0): number {
    const { scale, root } = this.song;
    const index = ((degree % scale.length) + scale.length) % scale.length;
    return root + scale[index]! + 12 * (Math.floor(degree / scale.length) + octave);
  }
  /** In hertz: a note of the key of now, and with no song that of the room. Whatever plays notes asks here for them. */
  note(degree: number, octave = 0): number {
    return frequency(this.degree(degree, octave));
  }
  private chordOf(step: number): number {
    return this.song.chords[Math.floor(step / 16) % this.song.chords.length]!;
  }
  private playGround(step: number, time: number): void {
    const beat = step % 16;
    const chord = this.chordOf(step);
    const length = 30 / this.song.bpm;
    if (beat === 0) {
      for (const note of [0, 2, 4]) this.pad(this.degree(chord + note, 0), time, length * 16, 0.068);
      this.string(this.degree(chord, -1), time, 0.2, 2.6);
    }
    if (beat === 10 && this.song.busy > 3) this.string(this.degree(chord + 4, -1), time, 0.12, 1.8);
  }
  private playTune(step: number, time: number): void {
    const beat = step % 16;
    const chord = this.chordOf(step);
    const digit = this.digits[beat]!;
    if ((digit + step * 3) % 8 >= this.song.busy) return;
    const note = [0, 2, 4, 6, 7, 9, 11, 14][digit % 8]!;
    const loud = 0.078 + (beat % 4 === 0 ? 0.039 : 0);
    this.piano(this.degree(chord + note, 1), time + digit * 0.0015, loud, this.tune.entrance, this.song.volume);
    if (this.boxLevel > 0) this.playToy("tine", { volume: loud * 3 * this.song.volume, pitch: frequency(this.degree(chord + note, 2)) / 440, at: time, to: this.tines.entrance });
  }

  /** Whatever sounds once begins here. While the browser keeps still time stands still as well, and everything would sound together once it goes on. */
  private begin(source: OscillatorNode | AudioBufferSourceNode, at: number, until?: number): void {
    if (this.context.state !== "running") return;
    if (this.place) staysFor(this.place, at);
    // Noise is never twice the same piece of it.
    if (!("loop" in source && source.loop)) source.start(at);
    else source.start(at, Math.random());
    if (until !== undefined) source.stop(until);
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
    this.begin(node, time, time + length);
    return node;
  }
  /** Felt on strings: a soft fundamental, quickly fading harmonics, and the knock of the key. */
  private piano(midi: number, time: number, volume: number, to: AudioNode, times = 1): void {
    const hertz = frequency(midi);
    for (const [ratio, share, ring] of [[1, 1, 2.4], [2.001, 0.42, 1.3], [3.004, 0.16, 0.7], [4.01, 0.07 * this.song.brightness * 2, 0.4]] as const) {
      const gain = this.envelope(time, volume * share * times, 0.006, ring);
      this.oscillator("sine", hertz * ratio, time, ring + 0.1).connect(gain).connect(to);
    }
    this.noiseHit(time, volume * 0.22 * times, 0.03, "lowpass", 500, to);
  }
  private string(midi: number, time: number, volume: number, ring: number): void {
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(500, time);
    filter.frequency.exponentialRampToValueAtTime(120, time + ring);
    const gain = this.envelope(time, volume * this.song.volume, 0.012, ring);
    this.oscillator("triangle", frequency(midi), time, ring + 0.1).connect(filter).connect(gain).connect(this.ground.entrance);
  }
  private pad(midi: number, time: number, length: number, volume: number): void {
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(220 + this.song.brightness * 500, time);
    filter.frequency.linearRampToValueAtTime(320 + this.song.brightness * 1100, time + length * 0.6);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(volume * this.song.volume, time + length * 0.35);
    gain.gain.linearRampToValueAtTime(0.0001, time + length * 1.2);
    for (const detune of [-7, 6]) this.oscillator("sawtooth", frequency(midi), time, length * 1.25, detune).connect(filter);
    filter.connect(gain).connect(this.ground.entrance);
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
    this.begin(source, time, time + length + 0.05);
  }

  // ---- Voices ----

  /** Plays `length` seconds of a recording, `lead` seconds into it, through whatever it is coming out of. `pan` is -1 left to 1 right. Returns how to stop it. */
  speak(recording: AudioBuffer, lead: number, length: number, device: Device, pan: number): () => void {
    const { context } = this;
    const source = context.createBufferSource();
    source.buffer = recording;
    const panner = context.createStereoPanner();
    panner.pan.value = this.sideOf(device) ?? clamp(pan, -0.8, 0.8);
    if (this.seats[device]) this.voices.set(panner, device);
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
          : [filter("highpass", 200), filter("lowpass", 2300), drive(context, 5)];
    const evens = context.createGain();
    evens.gain.value = SPOKEN_AT / Math.max(SPOKEN_AT / 4, loudWordsIn(recording, lead, length));
    let last: AudioNode = source.connect(evens);
    for (const node of chain) last = last.connect(node);
    const level = context.createGain();
    level.gain.value = COMES_OUT_AT[device];
    last.connect(level).connect(panner).connect(this.out("voices", device === "intercom" ? ECHO.intercom : ECHO.voices));
    if (device === "radio") last.connect(this.ear);
    source.start(context.currentTime + 0.04, lead, length + 0.12);
    // Words come first, and the song goes on under them.
    this.duck.turn(UNDER_A_VOICE.song, UNDER_A_VOICE.within);
    this.rigsDuck.turn(UNDER_A_VOICE.rigs, UNDER_A_VOICE.within);
    source.onended = () => {
      this.lastWord = context.currentTime;
      this.speaking.delete(stop);
      this.voices.delete(panner);
      if (this.speaking.size > 0) return;
      for (const duck of [this.duck, this.rigsDuck]) duck.turn(1, 1.2);
    };
    let line: AudioBufferSourceNode | null = null;
    if (device === "telephone" || device === "radio") {
      line = context.createBufferSource();
      line.buffer = this.crackle;
      const crackles = context.createGain();
      crackles.gain.value = device === "telephone" ? 0.11 : 0.05;
      line.connect(crackles).connect(level);
      line.start(context.currentTime, Math.random() * 2, length + 0.3);
    }
    const stop = () => {
      source.stop();
      line?.stop();
    };
    this.speaking.add(stop);
    // They make room from the first word on.
    this.takeWheelsBack();
    return stop;
  }

  /** How loud the robot is at this moment: 0 for not at all, 1 for his loudest. Nobody else counts, and neither does the volume. */
  voiceLoudness(): number {
    if (this.context.state !== "running") return 0;
    this.ear.getFloatTimeDomainData(this.heardByEar);
    return clamp(Math.sqrt(this.heardByEar.reduce((sum, sample) => sum + sample * sample, 0) / this.heardByEar.length) / HIS_LOUDEST, 0, 1);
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
    const chord = this.chordOf(this.eighths?.stepAt(this.now) ?? 0);
    this.piano(this.degree(chord + [0, 2, 4, 7, 9, 11, 14, 16][run % 8]!, 2), this.now, 0.068, this.effects);
    this.noiseHit(this.now, 0.08, 0.02, "highpass", 5200, this.effects);
  }
  /** A hall lamp: the relay, then the ballast. */
  clunk(volume = 1): void {
    this.noiseHit(this.now, 0.55 * volume, 0.07, "lowpass", 900, this.effects, 160);
    this.tone("sine", 128, 62, 0.16, 0.4 * volume);
    this.noiseHit(this.now + 0.012, 0.16 * volume, 0.05, "bandpass", 2300, this.effects, 1500, 6);
    this.tone("sawtooth", 100, 100, 0.9, 0.014 * volume, 0.1);
  }
  /** Flat. No note, and hardly any echo. */
  coldLamp(): void {
    this.noiseHit(this.now, 0.35 * AS_IT_IS, 0.03, "highpass", 1800, this.out("world", 0));
  }
  /** Two axles over one joint, whenever it is asked for: for a train that nobody drives. */
  railJoint(): void {
    this.knock(pairAt(this.now, this.beatSeconds, 1), this.around);
  }
  strike(): void {
    this.noiseHit(this.now, 0.245 + Math.random() * 0.14, 0.018, "bandpass", 2400 + Math.random() * 900, this.effects, undefined, 3);
  }
  ring(): void {
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 14; j++) {
        this.tone("sine", 1240, 1236, 0.09, 0.14, i * 0.62 + j * 0.032);
        this.tone("sine", 1560, 1554, 0.08, 0.1, i * 0.62 + j * 0.032 + 0.016);
      }
    }
  }
  pickUp(): void {
    this.noiseHit(this.now, 1.4, 0.04, "bandpass", 1500, this.effects, 700, 1);
    this.noiseHit(this.now + 0.09, 0.74, 0.05, "bandpass", 900, this.effects, 500, 1);
  }
  /** A teller's bell. */
  bell(volume = 1, to = this.around): void {
    const { rates: { bell: rate } } = this.tuned;
    const [strike, twelfth] = NOTES_IN.bell;
    for (const [hertz, share, ring] of [[strike, 1, 1.9], [twelfth, 0.5, 0.9], [strike * 5.4, 0.25, 0.4]] as const) {
      const gain = this.envelope(this.now, 0.057 * volume * share, 0.002, ring);
      this.oscillator("sine", hertz * rate, this.now, ring + 0.1).connect(gain);
      gain.connect(to);
    }
  }
  brake(): void {
    this.noiseHit(this.now, 0.55, 0.9, "bandpass", 2900, this.around, 1900, 14);
    this.noiseHit(this.now, 0.68, 0.5, "lowpass", 500, this.around, 90);
  }
  key(): void {
    this.noiseHit(this.now, 1.2, 0.025, "bandpass", 1900 + Math.random() * 700, this.effects, undefined, 1);
    this.noiseHit(this.now + 0.055, 0.55, 0.02, "bandpass", 1300, this.effects, undefined, 1);
  }
  denied(): void {
    for (const delay of [0, 0.17]) this.tone("square", 132, 128, 0.12, 0.18, delay);
  }
  confirm(): void {
    this.bell(1.2, this.effects);
    this.noiseHit(this.now + 0.05, 0.32, 0.12, "lowpass", 700, this.effects, 130);
  }
  plate(): void {
    const { rates: { plate: rate } } = this.tuned;
    for (const [i, hertz] of NOTES_IN.plate.entries()) this.tone("sine", hertz * rate, hertz * rate * 0.998, 1.4 - i * 0.114, 0.051, i * 0.11, this.around);
    this.noiseHit(this.now, 0.114, 0.05, "bandpass", 3400, this.around, undefined, 8);
  }
  meow(volume = 1, pitch = 1): void {
    this.tone("triangle", (620 + Math.random() * 180) * pitch, 340 * pitch, 0.24, 0.28 * volume, 0, this.around);
  }
  scrape(volume = 1): void {
    this.noiseHit(this.now, 2.95 * volume, 0.35, "bandpass", 340 + Math.random() * 160, this.effects, 240, 5);
  }
  /** A sheet of paper is folded open. */
  unfold(pitch = 1, volume = 1): void {
    this.noiseHit(this.now, 1.14 * volume, 0.11, "bandpass", 1300 * pitch, this.effects, 3400 * pitch, 1.4);
  }
  door(seconds: number): void {
    this.noiseHit(this.now, 1.4, seconds, "lowpass", 180, this.around, 90);
    this.noiseHit(this.now + 0.3, 0.17, seconds * 0.8, "bandpass", 760, this.around, 520, 18);
    this.noiseHit(this.now + seconds, 2.26, 0.5, "lowpass", 240, this.around, 60);
  }
  powerDown(): void {
    this.tone("sawtooth", 94, 22, 3.4, 0.14);
    this.noiseHit(this.now, 0.26, 3, "bandpass", 700, this.effects, 70);
  }
  horn(): void {
    for (const hertz of [116, 147, 233]) this.tone("sawtooth", hertz, hertz * 0.99, 0.9, 0.145);
  }

  // ---- Toys ----

  /** Null if it isn't made yet, or if the browser keeps still. */
  private playToy(name: ToySound, { volume = 1, pitch = 1, at = this.now, below = 0, above = 0, pan = 0, to = this.effects, seconds }: HowPlayed = {}): Played | null {
    const buffer = this.context.state === "running" ? this.soundOf(name) : null;
    if (!buffer) return null;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    let last: AudioNode = source;
    for (const [type, hertz] of [["lowpass", below], ["highpass", above]] as const) {
      if (!hertz) continue;
      const filter = this.context.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = Math.min(hertz, this.context.sampleRate / 2);
      last = last.connect(filter);
    }
    // What is somewhere is on the side where it is.
    if (pan && !this.place) {
      const panner = this.context.createStereoPanner();
      panner.pan.value = clamp(pan, -0.8, 0.8);
      last = last.connect(panner);
    }
    const level = this.context.createGain();
    level.gain.value = volume;
    last.connect(level).connect(to);
    this.begin(source, at);
    const played = { source, level: level.gain, at, volume };
    if (seconds !== undefined) endAfter(played, seconds, CUT_IN);
    return played;
  }
  /** Five friends who pop up at once are a crowd, not a bang: each one more in a moment is that much softer. */
  private inCrowd(name: ToySound): number {
    // Nothing is heard then, and time stands still.
    if (this.context.state !== "running") return 1;
    const lately = (this.crowds.get(name) ?? []).filter((at) => this.now - at < CROWDED_WITHIN);
    lately.push(this.now);
    this.crowds.set(name, lately);
    return 1 / lately.length;
  }
  /** Two wooden blocks meet. Each `step` is a note higher than the one before, of five that go with the song. */
  tock(step = 0, volume = 1): void {
    this.playToy("tock", { volume: 0.8 * volume * this.inCrowd("tock"), pitch: this.tuned.tock(Math.round(step)) });
  }
  /** That doesn't go there. */
  boing(volume = 1, pitch = 1): void {
    this.playToy("boing", { volume: 0.32 * volume, pitch: pitch * (0.94 + Math.random() * 0.12) });
  }
  /** Small things, all at once and then not. `count` marbles take `seconds` to come to rest. */
  rattle(count: number, seconds: number, madeOf: MadeOf = "glass", to = this.around): void {
    // More than this many a second are heard as one noise anyway.
    const hits = Math.min(count * 3, Math.ceil(seconds * 45), 140);
    for (let i = 0; i < hits; i++) {
      const part = Math.random() ** 1.7;
      this.playToy(madeOf, { at: this.now + part * seconds, volume: (0.1 + Math.random() * 0.1) * (1 - part * 0.75), pitch: 0.8 + Math.random() * 0.5, pan: Math.random() - 0.5, to });
    }
  }
  /** Dry wood, turning under a weight. */
  creak(seconds = 1, volume = 1): void {
    this.playToy("creak", { volume: 0.2 * volume, pitch: clamp(1 / seconds, 0.55, 1.8) * (0.94 + Math.random() * 0.12), to: this.around });
  }
  pop(pitch = 1, volume = 1): void {
    this.playToy("pop", { volume: 0.52 * volume * this.inCrowd("pop"), pitch: pitch * (0.93 + Math.random() * 0.14) });
  }
  /** One click of a handle. `part` is how far along it is, 0 to 1. */
  ratchet(part: number): void {
    this.playToy("tooth", { volume: 0.53 + part * 0.2, pitch: 0.92 + part * 0.3 });
  }
  /** The duck, or a new wheel: the lower the bigger. */
  squeak(pitch = 1, volume = 1): void {
    this.playToy("squeak", { volume: 0.165 * volume, pitch: pitch * (0.95 + Math.random() * 0.1), to: this.around });
  }
  /** A duck that sings, in hertz: `note` knows which ones go with the song. */
  quack(note: number, volume = 1): void {
    // The nearer of the two, so that neither is hurried or slowed down much.
    const [name, own] = note > Math.sqrt(DUCKS.low * DUCKS.high) ? (["highDuck", DUCKS.high] as const) : (["lowDuck", DUCKS.low] as const);
    this.playToy(name, { volume: 0.145 * volume, pitch: note / own, to: this.around });
  }
  /** The wagon's whistle. `far` is 0 for this one, and 1 for one that answers from the other end of the line. */
  toot(volume = 1, far = 0): Toot {
    const below = far ? 5000 - far * 3400 : 0;
    const { rates: { toot: pitch } } = this.tuned;
    const played = this.playToy("toot", { volume: volume * 0.22 * (1 - far * 0.8), pitch, below });
    if (far) this.playToy("toot", { volume: volume * far * 0.15, pitch, below, at: this.now + far * 0.09, to: this.echoes });
    return {
      release: () => {
        // Whoever holds on for longer hears all of it.
        if (played && this.now - played.at < PIP.under) endAfter(played, PIP.under + PIP.fades, PIP.fades);
      },
      bend: (share) => {
        if (played) this.glide(played.source.playbackRate, pitch * share, BENDS_IN);
      },
    };
  }
  /** A kettle that has been told it's a train: two short, one that is much too high, and then it loses its breath. */
  kettle(volume = 1): void {
    for (const [at, pitch] of [[0, 1.7], [0.17, 1.7], [0.36, 2.35]] as const) this.playToy("toot", { volume: volume * 0.18, pitch: tuning(NOTES_IN.toot, this.song, pitch), at: this.now + at });
    this.playToy("squeak", { volume: volume * 0.21, pitch: 1.55, at: this.now + 0.86 });
    this.playToy("squeak", { volume: volume * 0.14, pitch: 1.2, at: this.now + 1.08 });
  }
  /** Somebody very small with a very small trumpet, for something very easy. */
  fanfare(): void {
    for (const [i, at] of [0, 0.15, 0.3, 0.45, 0.78, 0.93].entries()) this.playToy("toot", { volume: 0.13, pitch: this.tuned.fanfare[i]!, at: this.now + at });
  }
  /** The wagon comes down on its axle. */
  thump(volume = 1): void {
    this.playToy("felt", { volume: 0.37 * volume, pitch: 0.62 });
    this.playToy("box", { volume: 0.28 * volume, pitch: 0.55, at: this.now + 0.006 });
    // Everything on it jumps.
    this.rattle(6, 0.35, "wood", this.effects);
  }
  /** Somebody enormous puts a foot down. */
  stomp(volume = 1, pitch = 1): void {
    this.playToy("stomp", { volume: volume * 0.29, pitch });
    this.playToy("stomp", { volume: volume * 0.13, pitch, at: this.now + 0.03, to: this.echoes });
  }
  /** A step of the giant. `near` is how loud it is, up to 1: until 0.9 it is somewhere out there and only felt, and then it is here. */
  giantStep(near: number): void {
    const isHere = near >= 0.9;
    const below = isHere ? 900 : 90 + 160 * near;
    const { foot, cups } = stepAt(near);
    this.playToy("stomp", { volume: foot, pitch: 0.45, below });
    this.playToy("stomp", { volume: foot * 0.6, pitch: 0.45, below: below * 2, at: this.now + 0.05, to: this.echoes });
    // What is so low can't be heard on a small speaker. The cups on the shelf can.
    this.playToy("box", { volume: cups, pitch: 0.5, above: 350, at: this.now + 0.03 });
    if (!isHere) return;
    // The heel, and then the rest of it, and then what was standing on the floor.
    this.playToy("stomp", { volume: foot * 0.5, pitch: 0.6, below: 500, at: this.now + 0.09 });
    for (const [at, step] of [[0.4, 1], [0.62, 0], [0.95, 2]] as const) this.playToy("tock", { volume: 0.22 * near, pitch: 0.7 + step * 0.12, at: this.now + at, pan: step * 0.4 - 0.4 });
  }
  /** It breathes in, waits, and breathes out: nine seconds, and only once in an ending. */
  giantBreath(volume = 1): void {
    this.playToy("sigh", { volume: 0.22 * volume });
    this.playToy("sigh", { volume: 0.13 * volume, at: this.now + 0.08, to: this.echoes });
  }
  /** Old wood that moves, for as long as the giant does. */
  giantCreak(seconds = 1.6, volume = 1): void {
    const pitch = clamp(1.12 / seconds, 0.35, 0.8);
    this.playToy("creak", { volume: 0.25 * volume, pitch, below: 1400 });
    this.playToy("creak", { volume: 0.15 * volume, pitch: pitch * 0.8, below: 700, at: this.now + 0.12, to: this.echoes });
  }
  /** Something round and enormous comes nearer over boards. */
  roll(volume = 1, pitch = 1): void {
    this.playToy("roll", { volume: 0.55 * volume, pitch });
  }
  tear(volume = 1, pitch = 1): void {
    this.playToy("tear", { volume: 0.46 * volume, pitch });
  }
  /** Parcel tape, off the roll and once round. */
  tape(volume = 1, pitch = 1): void {
    this.playToy("tape", { volume: 0.26 * volume, pitch });
  }
  /** Something made of this is struck: what a hand takes, or puts down. It begins `later` seconds from now, and what is higher than `below` hertz is left out. */
  hit(madeOf: MadeOf, volume = 1, pitch = 1, { later = 0, below = 0 }: { later?: number; below?: number } = {}): void {
    this.playToy(madeOf, { volume, pitch: this.pitchOf(madeOf, pitch), at: this.now + later, below });
  }
  /** Something lands: `mass` in kilograms, `speed` in metres a second, and what it lands on. Heavy is low, and hard is bright. */
  impact(mass: number, speed: number, madeOf: MadeOf = "wood", pan = 0, on: MadeOf = "wood"): void {
    const volume = clamp(speed / 6, 0, 1) ** 1.3 * clamp((mass / 0.2) ** 0.25, 0.4, 1.4);
    // A thing that has come to rest goes on touching the floor, and a heap lands as one.
    if (volume < 0.012 || this.now - (this.lastImpact.get(madeOf) ?? -1) < 0.035) return;
    this.lastImpact.set(madeOf, this.now);
    const pitch = this.pitchOf(madeOf, clamp((0.2 / mass) ** (1 / 3), 0.5, 1.9));
    const isSoft = on === "felt";
    this.playToy(madeOf, { ...(isSoft ? { volume: volume * ON_CLOTH.volume, below: ON_CLOTH.below + speed * ON_CLOTH.perSpeed } : { volume, below: 900 + speed * 2200 }), pitch, pan });
    // Cloth and paper are heard as well. Wood is in every knock already.
    if ((isSoft || on === "paper") && on !== madeOf) this.playToy(on, { volume: volume * ON_CLOTH.joins, ...(isSoft && ON_CLOTH.joined), pan });
    // On cloth it has nothing to slip on.
    if (madeOf === "rubber" && !isSoft && speed > SQUEAKS.from) this.playToy("squeak", { volume: volume * SQUEAKS.volume, pitch: SQUEAKS.pitch * pitch, pan, seconds: SQUEAKS.seconds });
  }
  /** No two hits are quite alike. A bell that is struck again gives another note of the song. */
  private pitchOf(madeOf: MadeOf, pitch: number): number {
    const about = pitch * (0.94 + Math.random() * 0.12);
    if (madeOf !== "brass") return about;
    const notes = [1, 1.13, 0.88, 1.26].map((aside) => tuning(NOTES_IN.brass, this.song, about * aside));
    return (this.lastBrass = notes.find((note) => Math.abs(note / this.lastBrass - 1) > 0.02)!);
  }
}

/** Root mean square of the words in a piece of a recording. Rests between them don't count, or whoever takes their time would be louder. */
function loudWordsIn(recording: AudioBuffer, from: number, length: number): number {
  const samples = recording.getChannelData(0).subarray(Math.round(from * recording.sampleRate), Math.round((from + length) * recording.sampleRate));
  const moment = Math.round(recording.sampleRate / 20);
  const powers: number[] = [];
  for (let start = 0; start < samples.length; start += moment) {
    const end = Math.min(start + moment, samples.length);
    let [sum, count] = [0, 0];
    // Every fourth is enough: nothing in a voice through a small speaker is that high.
    for (let i = start; i < end; i += 4, count++) sum += samples[i]! ** 2;
    powers.push(sum / count);
  }
  const least = Math.max(...powers, 0) / 30;
  const words = powers.filter((power) => power > least);
  return Math.sqrt(words.reduce((sum, power) => sum + power, 0) / Math.max(1, words.length));
}

function ceilingCurve(): Float32Array<ArrayBuffer> {
  const { from, most, hears } = CEILING;
  const half = 4096;
  return Float32Array.from({ length: half * 2 + 1 }, (_, i) => {
    const sample = (i / half - 1) * hears;
    const over = Math.abs(sample) - from;
    return over <= 0 ? sample : Math.sign(sample) * (from + (most - from) * Math.tanh(over / (most - from)));
  });
}
/** A small speaker, being asked for more than it has. */
function drive(context: BaseAudioContext, amount: number): WaveShaperNode {
  const node = context.createWaveShaper();
  const curve = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) curve[i] = Math.tanh((i / 511.5 - 1) * amount) / Math.tanh(amount);
  node.curve = curve;
  return node;
}

import { type Heard, type Point, towards } from "./from-there.ts";

/** More sounds at once than anybody can tell the places of. */
const MANY = 12;
/** Seconds after its last sound that a place is still where its thing is: longer than any sound of a thing rings. */
const RINGS_FOR = 3;
/** Seconds in which two thirds of the way to where its thing has gone are done. */
const FOLLOWS_IN = 0.05;
/** A sound in the middle of two speakers is as loud as one that goes to both. */
const IN_THE_MIDDLE = Math.SQRT2;

/** Somewhere that sounds come from. It is made once, and lent to one thing after the other. */
export class Place {
  /** For what somebody does, and for what goes on by itself, which holds back on some rides. */
  readonly entrance: GainNode;
  readonly around: GainNode;
  point: Point | null = null;
  until = -Infinity;
  private heard: Heard | null = null;
  private readonly dull: BiquadFilterNode;
  private readonly volume: GainNode;
  private readonly side: StereoPannerNode;
  private readonly echo: GainNode;

  constructor(context: AudioContext, to: { dry: AudioNode; wet: AudioNode }) {
    const gain = () => context.createGain();
    [this.entrance, this.around, this.volume, this.echo] = [gain(), gain(), gain(), gain()];
    this.dull = context.createBiquadFilter();
    this.dull.type = "lowpass";
    this.side = context.createStereoPanner();
    // What comes in on two channels has a side already, and it would be the wrong one.
    this.entrance.channelCount = 1;
    this.entrance.channelCountMode = "explicit";
    const middle = gain();
    middle.gain.value = IN_THE_MIDDLE;
    this.around.connect(this.entrance);
    this.entrance.connect(this.dull).connect(this.volume);
    this.volume.connect(this.side).connect(middle).connect(to.dry);
    this.volume.connect(this.echo).connect(to.wet);
  }
  /** `dt`: seconds since the last time, or null if it has gone somewhere else and is there at once. */
  hear(heard: Heard, now: number, dt: number | null): void {
    this.heard = this.heard && dt !== null ? towards(this.heard, heard, dt) : heard;
    const { pan, volume, below, echo } = this.heard;
    const limit = this.dull.context.sampleRate / 2;
    for (const [param, value] of [[this.side.pan, pan], [this.volume.gain, volume], [this.dull.frequency, Math.min(below, limit)], [this.echo.gain, echo]] as const) {
      param.cancelScheduledValues(now);
      if (dt === null) param.setValueAtTime(value, now);
      else param.setTargetAtTime(value, now, FOLLOWS_IN);
    }
  }
}

/** All the places there are. Whoever sounds has one of them until nothing of it is heard any more. */
export class Places {
  private readonly all: readonly Place[];
  constructor(context: AudioContext, to: { dry: AudioNode; wet: AudioNode }) {
    this.all = Array.from({ length: MANY }, () => new Place(context, to));
  }
  /** The one that a thing has, or a new one. If all of them are out it is the one that has been silent the longest. */
  lend(point: Point, heard: Heard, now: number): Place {
    const has = this.all.find((place) => place.point === point && place.until > now);
    const place = has ?? this.all.reduce((one, other) => (other.until < one.until ? other : one));
    if (!has) {
      place.point = point;
      place.hear(heard, now, null);
    }
    place.until = Math.max(place.until, now + RINGS_FOR);
    return place;
  }
  /** Each goes along with its thing. Call it every frame. */
  follow(hears: (point: Point) => Heard, now: number, dt: number): void {
    for (const place of this.all) if (place.point && place.until > now) place.hear(hears(place.point), now, dt);
  }
  /** What goes on by itself in any of them. */
  get around(): readonly GainNode[] {
    return this.all.map(({ around }) => around);
  }
}
/** Something begins in it at a time that is still to come. */
export const staysFor = (place: Place, at: number): void => void (place.until = Math.max(place.until, at + RINGS_FOR));

import { atOnce, inSlices } from "./in-slices.ts";
import { clamp } from "./math.ts";
import { clapIn, type RoomId, ROOMS } from "./room.ts";

/** Seconds in which one room becomes the next, and into how many straight pieces the bend of it is cut. */
const CHANGES_IN = { seconds: 0.6, pieces: 12 } as const;

interface Chamber {
  /** When it began to open. The first one was open from the beginning. */
  opensAt: number;
  door: GainNode;
  level: GainNode;
}

/** The echo of wherever we are. In a change nothing more goes into the old room, and what is in it rings out, so there is neither a click nor a hole. */
export class Echoes {
  /** What goes in here is heard as it sounds in the room. */
  readonly entrance: GainNode;
  private readonly to: AudioNode;
  private readonly context: BaseAudioContext;
  private readonly claps = new Map<RoomId, AudioBuffer>();
  private room: RoomId;
  private chamber: Chamber;
  private readonly leaving: { chamber: Chamber; silentAt: number }[] = [];

  constructor(context: BaseAudioContext, to: AudioNode, room: RoomId) {
    [this.context, this.to, this.room] = [context, to, room];
    this.entrance = context.createGain();
    this.chamber = this.build(room, -Infinity);
  }
  private keep(id: RoomId, ears: Float32Array<ArrayBuffer>[]): AudioBuffer {
    const { sampleRate } = this.context;
    const buffer = this.context.createBuffer(2, ears[0]!.length, sampleRate);
    for (const [ear, samples] of ears.entries()) buffer.copyToChannel(samples, ear);
    this.claps.set(id, buffer);
    return buffer;
  }
  private build(id: RoomId, opensAt: number): Chamber {
    const { context } = this;
    const [door, echo, level] = [context.createGain(), context.createConvolver(), context.createGain()];
    // It has as much strength as it should have already.
    echo.normalize = false;
    echo.buffer = this.claps.get(id) ?? this.keep(id, atOnce(clapIn(id, context.sampleRate)));
    door.gain.value = opensAt === -Infinity ? 1 : 0;
    level.gain.value = ROOMS[id].level;
    this.entrance.connect(door).connect(echo).connect(level).connect(this.to);
    return { opensAt, door, level };
  }

  /** For a room that comes up on the way, where nothing may hold up the picture. */
  async prepare(...ids: RoomId[]): Promise<void> {
    for (const id of ids) if (!this.claps.has(id)) this.keep(id, await inSlices(clapIn(id, this.context.sampleRate)));
  }
  goTo(id: RoomId): void {
    if (id === this.room) return;
    const { currentTime } = this.context;
    const { opensAt, door: { gain: shuts } } = this.chamber;
    const { seconds, pieces } = CHANGES_IN;
    // Not every browser says what a value is while it is on its way, so it is worked out.
    const wasOpen = Math.sin(clamp((currentTime - opensAt) / seconds, 0, 1) * (Math.PI / 2));
    this.leaving.push({ chamber: this.chamber, silentAt: currentTime + seconds + ROOMS[this.room].seconds });
    [this.room, this.chamber] = [id, this.build(id, currentTime)];
    const { door: { gain: opens } } = this.chamber;
    shuts.cancelScheduledValues(currentTime);
    shuts.setValueAtTime(wasOpen, currentTime);
    opens.setValueAtTime(0, currentTime);
    // Two rooms have nothing to do with each other, so they are as loud together as one of them if their squares add up to one.
    for (let i = 1; i <= pieces; i++) {
      const [angle, at] = [(i / pieces) * (Math.PI / 2), currentTime + (i / pieces) * seconds];
      shuts.linearRampToValueAtTime(i === pieces ? 0 : wasOpen * Math.cos(angle), at);
      opens.linearRampToValueAtTime(Math.sin(angle), at);
    }
  }
  /** Every frame: a room that is quiet costs nothing more. */
  update(): void {
    while (this.leaving[0] && this.leaving[0].silentAt < this.context.currentTime) {
      const { chamber: { door, level } } = this.leaving.shift()!;
      this.entrance.disconnect(door);
      level.disconnect();
    }
  }
}

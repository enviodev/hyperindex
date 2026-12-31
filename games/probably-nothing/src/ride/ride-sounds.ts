import type { GameAudio, SongId } from "../engine/audio.ts";
import { clamp } from "../engine/math.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { COLD, type Hall } from "../world/tunnel.ts";
import type { YearCounter } from "./year-counter.ts";

/** Seconds from one thing that was read to the next that still make a run of them. */
const RUN = 1.2;

/** What is heard of the ride itself: its song, the rails, the lamps, and what the lamp of the wagon finds. */
export class RideSounds {
  private readonly audio: GameAudio;
  /** Metres since the last joint between two rails. */
  private joint = 0;
  private run = 0;
  private sinceRead = 9;

  constructor(audio: GameAudio) {
    this.audio = audio;
  }
  begin(song: SongId): void {
    const { audio } = this;
    audio.play(song);
    audio.gateMusic(1, 2);
    audio.setSpace(1);
    audio.setWind(0.0625);
  }
  update(dt: number): void {
    this.sinceRead += dt;
  }
  /** Under the wheels, on and back. */
  rolls(speed: number, dt: number): void {
    const { audio } = this;
    this.joint += Math.abs(speed) * dt;
    if (this.joint > HALL_LENGTH / 2) {
      this.joint = 0;
      audio.railJoint(Math.abs(speed));
    }
    audio.setCart(Math.abs(speed));
  }
  /** A lamp has gone on in a hall, so many metres away. */
  lit({ color }: Hall, metres: number): void {
    if (color.getHex() === COLD.getHex()) return this.audio.coldLamp();
    this.audio.clunk(clamp(1.1 - metres / 60, 0.15, 1));
  }
  /** One thing after the other goes up, note by note. */
  read(): void {
    this.run = this.sinceRead < RUN ? this.run + 1 : 0;
    this.sinceRead = 0;
    this.audio.read(this.run);
  }
  year(heard: ReturnType<YearCounter["update"]>): void {
    if (heard === "tick") this.audio.tock(1, 0.25);
    if (heard === "lands") this.audio.plate();
  }
  /** Whatever goes on until somebody says otherwise. */
  end(): void {
    const { audio } = this;
    for (const set of [audio.setCart, audio.setRigs, audio.setSteam, audio.cryo, audio.hum, audio.musicBox]) set.call(audio, 0);
  }
}

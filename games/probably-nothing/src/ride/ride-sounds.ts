import type { GameAudio, SongId } from "../engine/audio.ts";
import { clamp } from "../engine/math.ts";
import { DARK_HALL_STEPS, darkHallAt, type RoomId } from "../engine/room.ts";
import type { DaylightChapter } from "../world/daylight-hours.ts";
import { COLD, type Hall } from "../world/tunnel.ts";
import { LOOKS, QUIET_RIDES } from "./looks-of-rides.ts";
import type { YearCounter } from "./year-counter.ts";

/** Seconds from one thing that was read to the next that still make a run of them. */
const RUN = 1.2;
/** Metres a second. */
const SETS_OFF_UNDER = 0.5;
/** People lost what they had, or are about to: what goes on by itself is softer. */
const SOFTER: ReadonlySet<string> = new Set([...QUIET_RIDES, "letters", "locks"]);

/** What is heard of the ride itself: its song, the rails, the lamps, and what the lamp of the wagon finds. */
export class RideSounds {
  private readonly audio: GameAudio;
  private isRolling = false;
  private run = 0;
  private sinceRead = 9;
  /** Where it echoes as on most of the way. */
  private hall: RoomId = "nursery";

  constructor(audio: GameAudio) {
    this.audio = audio;
  }
  begin(song: SongId, look: DaylightChapter): void {
    const { audio } = this;
    this.hall = LOOKS[look].style;
    audio.play(song);
    audio.gateMusic(1, 2);
    audio.setRoom(this.hall);
    audio.setQuiet(SOFTER.has(look));
    audio.setWind(0.0625);
  }
  update(dt: number): void {
    this.sinceRead += dt;
  }
  /** The big computer hangs behind the end of this line. */
  willNearDarkHall(): void {
    this.audio.prepareRooms(...DARK_HALL_STEPS);
  }
  /** So many metres before the end, on and back: the dark hall is heard before anybody sees what is in it. */
  nearDarkHall(metres: number): void {
    this.audio.setRoom(darkHallAt(metres) ?? this.hall);
  }
  /** Under the wheels, on and back. The first knock waits for the beat, so the wood of the wagon answers at once. */
  rolls(velocity: number, _dt: number): void {
    const { audio } = this;
    const speed = Math.abs(velocity);
    // Whoever comes out of the settings is as fast as before, and hasn't set off.
    if (!this.isRolling && speed > 0 && speed < SETS_OFF_UNDER) audio.creak(0.7, 0.6);
    this.isRolling = speed > 0;
    audio.setCart(speed);
    audio.setWheels(speed);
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
    for (const set of [audio.setCart, audio.setWheels, audio.setRigs, audio.setSteam, audio.cryo, audio.hum, audio.musicBox]) set.call(audio, 0);
    audio.setQuiet(false);
    audio.sit({});
  }
}

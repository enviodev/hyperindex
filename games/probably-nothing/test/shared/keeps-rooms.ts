import { GameAudio } from "../../src/engine/audio.ts";

/** The library takes a wire that is pulled out as never having been there, so here no room is ever cleared away. */
export class KeepsRooms extends GameAudio {
  constructor(context: AudioContext) {
    super(context);
    (this as unknown as { rooms: { update(): void } }).rooms.update = () => {};
  }
}

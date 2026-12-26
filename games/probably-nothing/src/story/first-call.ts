import type { Cabin } from "../cabin/cabin.ts";
import type { GameAudio } from "../engine/audio.ts";
import { FIRST_CALL, WAKE } from "./script.ts";
import type { Talk } from "./talk.ts";

const RECEIVER_UP_IN = 0.4;

interface FirstCall {
  room: Pick<Cabin, "unlocked" | "ringing" | "isAnswered" | "suggest">;
  talk: Pick<Talk, "say" | "hush">;
  audio: Pick<GameAudio, "pickUp">;
  /** Resolves once somebody has picked it up. */
  pickedUp: () => Promise<void>;
  /** They have walked on, and nobody goes on talking to an empty room. */
  hasLeft: () => boolean;
  wait: (seconds: number) => Promise<void>;
}

/** The first thing that happens in the room: where we are going, and then the telephone. None of it holds anybody: the door can be opened from the start. Resolves to whether they stayed for all of it. */
export async function firstCall({ room, talk, audio, pickedUp, hasLeft, wait }: FirstCall): Promise<boolean> {
  room.unlocked = true;
  await talk.say(WAKE);
  if (hasLeft()) return false;
  room.ringing = true;
  void talk.say(FIRST_CALL.rings);
  await pickedUp();
  room.ringing = false;
  talk.hush();
  audio.pickUp();
  room.isAnswered = true;
  await wait(RECEIVER_UP_IN);
  if (hasLeft()) return false;
  await talk.say(FIRST_CALL.hello);
  room.isAnswered = false;
  if (hasLeft()) return false;
  room.suggest("door");
  await talk.say(FIRST_CALL.way);
  return !hasLeft();
}

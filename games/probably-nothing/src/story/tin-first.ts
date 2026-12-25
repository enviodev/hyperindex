import type { Cabin } from "../cabin/cabin.ts";
import { TEMPTED } from "./collapse-lines.ts";
import type { Talk } from "./talk.ts";

/** Seconds that the telephone waits: for whoever does nothing, or stops after the first go, and for whoever has gone to something else. */
const WAITS = { still: 8, elsewhere: 2 };
const LOOKS_EVERY = 0.25;

interface TinFirst {
  room: Pick<Cabin, "unlocked" | "isTinOffered" | "isAtTin" | "tinGoes" | "touches" | "suggest">;
  talk: Pick<Talk, "say">;
  /** It has started to fall, or they have walked on. */
  hasLeft: () => boolean;
  wait: (seconds: number) => Promise<void>;
}

/** The biscuit tin, before anybody rings. It holds nobody: everything else in the room can be touched, and the tin can still be pulled while the telephone rings. */
export async function offerTin({ room, talk, hasLeft, wait }: TinFirst): Promise<void> {
  room.unlocked = true;
  room.isTinOffered = true;
  room.suggest("biscuits");
  void talk.say([TEMPTED.tin.offer]);
  let { tinGoes, touches } = room;
  for (let left = WAITS.still; left > 0; left -= LOOKS_EVERY) {
    await wait(LOOKS_EVERY);
    if (hasLeft()) return;
    if (room.isAtTin || room.tinGoes > tinGoes) left = WAITS.still;
    else if (room.touches > touches) left = Math.min(left, WAITS.elsewhere);
    ({ tinGoes, touches } = room);
  }
  room.suggest(null);
}

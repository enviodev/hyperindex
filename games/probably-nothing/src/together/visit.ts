import { RIDES, type RideId } from "./lamp-list.ts";

/** Halls before the job of a ride, for somebody who came for one ride: about a quarter of a minute, enough to learn the lamp. */
const STARTS_AT: Record<RideId, number> = { genesis: 2, dao: 4, kitties: 16, defi: 5, jpegs: 32, peg: 16, merge: 11, halt: 0, weekend: 17, letters: 5, head: 12, locks: 11, morning: 0 };
/** These would give the story away. They open once the player has been there. */
const SPOILS: readonly RideId[] = ["head", "locks", "morning"];

export interface Visit {
  ride: RideId;
  hall: number;
}
const isRide = (id: string | null): id is RideId => (RIDES as readonly string[]).includes(id ?? "");

/** `?ride=kitties` goes straight there, and `?ride=kitties&hall=0` to the start of it. Anything else is the ordinary way in. */
export function visitFrom(search: string, completed: readonly string[]): Visit | null {
  const query = new URLSearchParams(search);
  const ride = query.get("ride");
  if (!isRide(ride) || (SPOILS.includes(ride) && !completed.includes(ride === "morning" ? "locks" : ride))) return null;
  const hall = query.get("hall");
  return { ride, hall: hall !== null && /^\d{1,2}$/.test(hall) ? Math.min(Number(hall), 38) : STARTS_AT[ride] };
}

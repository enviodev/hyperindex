import { type CardId, CARDS } from "../collapse/cards.ts";
import { FORKS } from "../collapse/forks.ts";
import { RIDES, type RideId } from "./lamp-list.ts";

/** Halls before the job of a ride, for somebody who came for one ride: about a quarter of a minute, enough to learn the lamp. */
const STARTS_AT: Record<RideId, number> = { genesis: 2, dao: 4, kitties: 16, defi: 5, jpegs: 32, peg: 16, merge: 11, halt: 0, weekend: 17, letters: 5, head: 12, locks: 11, morning: 0 };
/** These would give the story away. They open once the player has been there. */
const SPOILS: readonly RideId[] = ["head", "locks", "morning"];

export interface Visit {
  ride: RideId;
  hall: number;
}
/** Halls before the wrong thing on a card, for the friend it was sent to: long enough to learn the lamp first. */
const HALLS_BEFORE_FORK = 8;

const isRide = (id: string | null): id is RideId => (RIDES as readonly string[]).includes(id ?? "");

/** Every card has a page of its own, such as `/play-blockchain/tin`, or `tin.html` on a host that keeps the ending. */
export function cardFrom(page: string): CardId | null {
  const name = page.split("/").at(-1)!.replace(/\.html$/, "");
  return CARDS.find(({ id }) => id === name)?.id ?? null;
}

/** From a link to a card to the front page, without loading anything, so that opening it again doesn't start at the same fork. */
export function leaveCardPage(): void {
  const parts = location.hash.slice(1).split("&").filter(Boolean);
  const others = parts.filter((part) => !part.startsWith("card="));
  if (!cardFrom(location.pathname) && others.length === parts.length) return;
  document.title = "Probably Nothing";
  try {
    history.replaceState(history.state, "", `${new URL(".", document.baseURI).pathname}${location.search}${others.length > 0 ? `#${others.join("&")}` : ""}`);
  } catch {
    // A page in a sandbox may not touch its address.
  }
}

/** The page of a card and `?ride=kitties` go straight there, and `?ride=kitties&hall=0` to the start of it. Anything else is the ordinary way in. */
export function visitFrom(search: string, completed: readonly string[], page = globalThis.location?.pathname ?? ""): Visit | null {
  const query = new URLSearchParams(search);
  const card = cardFrom(page);
  const fork = card && FORKS[card];
  if (fork && "ride" in fork && !SPOILS.includes(fork.ride)) return { ride: fork.ride, hall: Math.max(0, fork.hall - HALLS_BEFORE_FORK) };
  const ride = query.get("ride");
  if (!isRide(ride) || (SPOILS.includes(ride) && !completed.includes(ride === "morning" ? "locks" : ride))) return null;
  const hall = query.get("hall");
  return { ride, hall: hall !== null && /^\d{1,2}$/.test(hall) ? Math.min(Number(hall), 38) : STARTS_AT[ride] };
}

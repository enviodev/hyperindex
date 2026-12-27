import { chapterById, MORNING_HALLS } from "../../shared/chapters.ts";
import { type CardId, CARDS } from "../collapse/cards.ts";
import { FORKS, spoils } from "../collapse/forks.ts";
import type { WareId } from "../ride/street-shops.ts";
import type { PlaythingId } from "../toys/masks.ts";
import { type Lies, MASK_IDS, MASK_STOP, WARE_IDS, WHERE } from "../toys/where.ts";
import { RIDES, type RideId } from "./rides.ts";

/** Halls before the job of a ride, for somebody who came for one ride: about a quarter of a minute, enough to learn the lamp. */
const STARTS_AT: Record<RideId, number> = { genesis: 2, dao: 3, kitties: 8, defi: 4, jpegs: 18, peg: 7, merge: 7, halt: 0, weekend: 10, letters: 3, head: 10, locks: 9, morning: 0 };

export interface Visit {
  ride: RideId;
  hall: number;
}
/** A link never starts at the very end. */
const HALLS_LEFT = 5;
/** Halls before the wrong thing on a card, for the friend it was sent to: long enough to learn the lamp first. */
const HALLS_BEFORE_FORK = 4;

const isRide = (id: string | null): id is RideId => (RIDES as readonly string[]).includes(id ?? "");

/** What a page is about: a card, a toy, a mask or a shop of the street. */
export type PageOf = CardId | PlaythingId | WareId;
const PAGES: readonly PageOf[] = [...CARDS.map(({ id }) => id), ...(Object.keys(WHERE) as (keyof typeof WHERE)[]), ...MASK_IDS, ...WARE_IDS];
/** Halls before a toy or the mirror, for the same friend. */
const HALLS_BEFORE_TOY = 2;

/** Every card, toy, mask and shop has a page of its own, such as `/probably-nothing/tin`, or `tin.html` on a host that keeps the ending. A copy that was built without an address has `#card=tin` instead. */
export function cardFrom(page: string, hash = ""): PageOf | null {
  const name = page.split("/").at(-1)!.replace(/\.html$/, "");
  const inHash = new URLSearchParams(hash.replace(/^#/, "")).get("card");
  return PAGES.find((id) => id === name || id === inHash) ?? null;
}
export const isCard = (id: PageOf): id is CardId => CARDS.some((card) => card.id === id);
/** Where that is on a ride, or null if it is in the room, or in the street, which nobody can be sent to yet. */
function visitTo(id: PageOf): Visit | null {
  if (isCard(id)) {
    const fork = FORKS[id];
    return fork && "ride" in fork ? { ride: fork.ride, hall: Math.max(0, fork.hall - HALLS_BEFORE_FORK) } : null;
  }
  if ((WARE_IDS as readonly PageOf[]).includes(id)) return null;
  const at: Lies | typeof MASK_STOP = id in WHERE ? WHERE[id as keyof typeof WHERE] : MASK_STOP;
  return "ride" in at ? { ride: at.ride, hall: Math.max(0, at.hall - HALLS_BEFORE_TOY) } : null;
}

/** From a link to a card, a toy or a mask to the front page, without loading anything, so that opening it again doesn't start at the same fork. */
export function leaveCardPage(): void {
  if (!cardFrom(location.pathname, location.hash)) return;
  document.title = "Probably Nothing";
  try {
    history.replaceState(history.state, "", `${new URL(".", document.baseURI).pathname}${location.search}`);
  } catch {
    // A page in a sandbox may not touch its address.
  }
}

/** The page of a card and `?ride=kitties` go straight there, and `?ride=kitties&hall=0` to the start of it. Anything else is the ordinary way in. */
export function visitFrom(search: string, completed: readonly string[], page: PageOf | null = null): Visit | null {
  const query = new URLSearchParams(search);
  const visit = page && visitTo(page);
  if (visit && !spoils(visit.ride, [])) return visit;
  const ride = query.get("ride");
  if (!isRide(ride) || spoils(ride, completed)) return null;
  const hall = query.get("hall");
  return { ride, hall: hall !== null && /^\d{1,2}$/.test(hall) ? Math.min(Number(hall), (ride === "morning" ? MORNING_HALLS : chapterById(ride)!.boxes.length) - HALLS_LEFT) : STARTS_AT[ride] };
}

import type { CardId } from "../collapse/cards.ts";
import type { IndexerSpec } from "../../shared/types.ts";
import type { Talk } from "../story/talk.ts";
import { CRATE } from "../story/together-lines.ts";
import { linkToDay } from "./any-day.ts";
import { textWithDay } from "./any-day-lines.ts";
import { measure } from "./measure.ts";
import { showNextSteps } from "./next-step.ts";
import { PostcardShelf, type Ridden } from "./postcard-shelf.ts";
import { shareLink, type Outcome } from "./sharing.ts";
import { linkToToday } from "./todays-link.ts";
import { cardFrom, type Visit, visitFrom } from "./visit.ts";

/** Built in with `VITE_PLAY_URL`: where the game is, for the links it gives out. Without it they lead to wherever this page is. */
const env = import.meta.env as Record<string, string | undefined>;

/** What somebody can send to a friend, and where a link that they were sent leads. Everybody plays alone, and the game is whole without any of it. */
export class Together {
  private readonly address: string;
  private readonly hasCardPages: boolean;
  private hasTakenCrate = false;
  private ridden: Ridden | null;
  /** The card that this page was opened from, and until somebody has been where it leads. */
  arrivedFrom: CardId | null;

  constructor({ ridden, page = location.href, address = env["VITE_PLAY_URL"] }: { /** The last ride before the page was opened. */ ridden: Ridden | null; page?: string; address?: string }) {
    this.ridden = ridden;
    const { origin, pathname, hash } = new URL(page);
    this.hasCardPages = address !== undefined;
    this.address = address ?? `${origin}${pathname}`;
    this.arrivedFrom = cardFrom(pathname, hash);
  }

  /** Where to begin, for somebody who followed a link to one ride or card. Null is the ordinary way in. */
  firstVisit(completed: readonly string[], search = location.search): Visit | null {
    const visit = visitFrom(search, completed, this.arrivedFrom);
    if (visit) this.arrivedFrom = null;
    return visit;
  }
  /** After a ride: the postcard is of it from now on. */
  finished(ridden: Ridden): void {
    this.ridden = ridden;
    measure({ what: "finished-ride", ride: ridden.ride });
  }

  // ---- Links ----

  /** Under a page of its own, if this copy has those, so that the picture of the link is the picture of the card. */
  cardLink(card: CardId): string {
    return this.hasCardPages ? `${this.address.replace(/\/$/, "")}/${card}` : `${this.address}#card=${card}`;
  }
  /** One day of the chain, to somebody whose day it was. */
  sendDay(day: string, fact: string): Promise<Outcome> {
    return shareLink({ url: linkToDay(this.address, day), text: textWithDay(day, fact) });
  }
  /** To today's box, whichever day that is when somebody opens it. */
  get todaysLink(): string {
    return linkToToday(this.address, this.hasCardPages);
  }
  sendToday(text: string): Promise<Outcome> {
    return shareLink({ url: this.todaysLink, text });
  }
  /** As somebody would write it down: what is at the foot of a card. */
  get addressToRead(): string {
    return this.address.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  }

  // ---- In the room ----

  postcardShelf(): PostcardShelf {
    return new PostcardShelf({ ridden: this.ridden, address: this.address });
  }
  /** The player took a machine home. */
  tookCrate(spec: IndexerSpec, talk: Talk): void {
    measure({ what: "took-crate" });
    showNextSteps(spec);
    if (!this.hasTakenCrate) void talk.say(CRATE);
    this.hasTakenCrate = true;
  }
}

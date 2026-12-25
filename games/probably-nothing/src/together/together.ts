import * as THREE from "three";
import type { CardId } from "../collapse/cards.ts";
import type { Marked } from "../collapse/score.ts";
import type { IndexerSpec } from "../../shared/types.ts";
import type { Grip } from "../play/hands.ts";
import type { Line } from "../story/script.ts";
import { SLIPS, TOGETHER } from "../story/together-lines.ts";
import { HALL_LENGTH } from "../world/hall-light.ts";
import { linkToDay } from "./any-day.ts";
import { textWithDay } from "./any-day-lines.ts";
import { Companions, type Railway } from "./companions.ts";
import { encodeCard, newPartyId, readFragment, type Fragment } from "./lamp-code.ts";
import { KEEPSAKES, keepsakeFrom, type RideId, RIDES } from "./lamp-list.ts";
import { Lamps, type Parcel as Delivered } from "./lamps.ts";
import { measure } from "./measure.ts";
import { showNextSteps } from "./next-step.ts";
import { Parcel } from "./parcel.ts";
import { Party, relayAddress } from "./party.ts";
import { drawPostcard } from "./postcard.ts";
import { wordsFor } from "./postcard-words.ts";
import { sharePicture, shareLink, type Outcome } from "./sharing.ts";
import { LampShelf, readTag, type Thing } from "./shelf.ts";
import { linkToToday } from "./todays-link.ts";
import { cardFrom, type Visit, visitFrom } from "./visit.ts";

/** Built in with `VITE_PLAY_URL`: where the game is, for the links it gives out. Without it they lead to wherever this page is. */
const env = import.meta.env as Record<string, string | undefined>;
const LAMP_TEXT = "I lit you a lamp. It's a toy railway through real things people did, and it's free.";
const PARTY_TEXT = "Ride with me? No sign-in. My wagon's on the line.";
const CARD_TEXT = "From a toy railway:";

/** Everything in the room that has to do with other people. */
export interface Corner {
  shelf: LampShelf;
  /** Null when nothing came. Whoever made the room puts it where it is seen first. */
  parcel: Parcel | null;
  /** What can be pressed, for the hands of the room. `on` is its scene. */
  grips(on: THREE.Object3D): Grip[];
  /** `mayLeave`: the door would open for somebody who is awaited on the line. */
  update(dt: number, mayLeave: boolean): void;
  dispose(): void;
}

/** Everything about other people: lamps in links, postcards, and riding on the same line. The game is whole without any of it. */
export class Together {
  readonly lamps: Lamps;
  party: Party | null = null;
  private delivered: Delivered | null = null;
  private readonly relay: string | null;
  private readonly address: string;
  private readonly hasCardPages: boolean;
  private sayInRoom: ((lines: Line[]) => void) | null = null;
  private hasTakenCrate = false;
  /** How the player is doing, for the rack and for the links to their cards. */
  mine: Marked | null = null;
  /** The card that this page was opened from, and until somebody has been where it leads. */
  arrivedFrom: CardId | null;
  private block: { number: number; time: number } | undefined;

  constructor({ hasOwnServer, lamps = Lamps.open(), page = location.href, relay = env["VITE_RELAY_URL"], address = env["VITE_PLAY_URL"] }: { hasOwnServer: boolean; lamps?: Lamps; page?: string; relay?: string; address?: string }) {
    this.lamps = lamps;
    const { origin, pathname, hash } = new URL(page);
    this.hasCardPages = address !== undefined;
    this.address = address ?? `${origin}${pathname}`;
    this.relay = relayAddress({ configured: relay, hasOwnServer, page });
    const fragment = readFragment(hash);
    this.arrivedFrom = cardFrom(pathname) ?? fragment.card?.card ?? null;
    this.take(fragment);
    // Somebody already in the game pastes a link into the same tab: that loads nothing.
    addEventListener("hashchange", () => this.take(readFragment(location.hash)));
  }

  private take({ lamps, party, card }: Fragment): void {
    if (card) {
      this.lamps.receiveCard(card);
      keepInAddress(party);
      this.onDelivery?.();
    }
    if (lamps) {
      this.delivered = this.lamps.receive(lamps) ?? this.delivered;
      keepInAddress(party);
      this.onDelivery?.();
    }
    if (party && this.relay && party !== this.party?.id) this.join(party);
  }
  /** A lamp came while the game was running. The room that is open now can fetch it with `furnish`. */
  onDelivery: (() => void) | null = null;
  private join(id: string): void {
    this.party?.leave();
    this.party = new Party({ address: this.relay!, id, who: this.lamps.own });
  }

  /** Where the others are riding right now, if they are. */
  get meeting(): Visit | null {
    const meeting = this.party?.meeting;
    if (!meeting) return null;
    // A hall behind the last of them, and never into the last halls.
    return { ride: RIDES[meeting.ride]!, hall: Math.min(36, Math.max(0, Math.floor(-meeting.z / HALL_LENGTH) - 1)) };
  }
  /** Where to begin, for somebody who followed a link: at a friend's side, or on one ride. Null is the ordinary way in. */
  async firstVisit(completed: readonly string[], search = location.search): Promise<Visit | null> {
    // A friend who is riding says so within a moment. One who isn't is in their room, and so then is this player.
    for (let waited = 0; this.party && !this.party.isOver && !this.meeting && waited < 2500; waited += 100) await new Promise((done) => setTimeout(done, 100));
    if (this.meeting) return this.meeting;
    const visit = visitFrom(search, completed, `/${this.arrivedFrom ?? ""}`);
    if (visit) this.arrivedFrom = null;
    return visit;
  }

  // ---- On the line ----

  /** Put this on a ride once it is made, before its shaders are. */
  ride(ride: Railway, look: string): Companions | null {
    const rideId = RIDES.find((id) => id === look);
    if (!rideId) return null;
    const party = this.party?.isOver ? null : this.party;
    return new Companions({ ride, rideId, given: this.lamps.given, party });
  }
  /** After a ride: the player's lamp and card tell of it from now on. */
  finished({ ride, byHand, answered, block }: { ride: RideId; byHand: boolean; answered: boolean; block?: { number: number; time: number } }): void {
    this.lamps.remember({ ride, keepsake: byHand ? keepsakeFrom(ride) : "nothing", answered });
    this.block = block;
    measure({ what: "finished-ride", ride });
  }

  // ---- Cards ----

  /** Under a page of its own, if this copy has those, so that the picture of the link is the picture of the card. */
  cardLink(card: CardId): string {
    const code = encodeCard({ card, lamp: { ...this.lamps.own, hands: 1 }, score: this.mine?.score ?? 0, cards: this.mine?.cards ?? 0 });
    return this.hasCardPages ? `${this.address.replace(/\/$/, "")}/${card}#card=${code}` : `${this.address}#card=${code}`;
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

  /** The player took a machine home. */
  tookCrate(spec: IndexerSpec): void {
    measure({ what: "took-crate" });
    showNextSteps(spec);
    if (!this.hasTakenCrate) this.sayInRoom?.(TOGETHER.crate);
    this.hasTakenCrate = true;
  }

  furnish({ wood, print, say, redraw }: { wood?: THREE.Material; print(who: string, text: string): void; say(lines: Line[]): void; redraw?(): void }): Corner {
    const { lamps, delivered } = this;
    this.sayInRoom = say;
    let card: File | null = null;
    const tell = (outcome: Outcome, copied: string) => {
      const text = { shared: SLIPS.shared, copied, saved: SLIPS.cardSaved, shown: "", cancelled: SLIPS.notSent }[outcome];
      if (text) shelf.tell(text);
      if (text) print("SHELF", text);
    };
    const shelf = new LampShelf({
      ...(wood && { wood }),
      own: lamps.own,
      given: lamps.ranked(this.mine, delivered ? lamps.given.slice(delivered.lamps.length) : lamps.given),
      events: {
        light: () => {
          measure({ what: "lit-lamp" });
          void shareLink({ url: `${this.address}#lamp=${lamps.passOn()}`, text: LAMP_TEXT }).then((outcome) => tell(outcome, SLIPS.lampCopied));
        },
        canRename: () => !lamps.isPassedOn,
        rename: () => {
          lamps.rename();
          shelf.setOwn(lamps.own);
          drawCard();
        },
        card: () => {
          if (!card) return;
          measure({ what: "kept-postcard" });
          void sharePicture({ file: card, url: this.address, text: CARD_TEXT }).then((outcome) => tell(outcome, SLIPS.cardSaved));
        },
        party: this.relay && !this.party?.isOver
          ? () => {
              if (!this.party) this.join(newPartyId());
              const { id } = this.party!;
              keepInAddress(id);
              void shareLink({ url: `${this.address}#party=${id}`, text: PARTY_TEXT }).then((outcome) => tell(outcome, SLIPS.partyCopied));
            }
          : null,
      },
    });
    const drawCard = () => {
      if (!lamps.hasRidden) return;
      const ride = RIDES[lamps.own.ride]!;
      const words = { ...wordsFor(ride, { block: this.block }), keepsake: KEEPSAKES[lamps.own.keepsake]! };
      void drawPostcard({ words, lamp: lamps.own, others: lamps.given, address: this.address })
        .then((canvas) => {
          shelf.setCard(canvas);
          redraw?.();
          canvas.toBlob((blob) => blob && (card = new File([blob], `postcard-from-page-${words.block}.png`, { type: "image/png" })), "image/png");
        })
        .catch((error) => console.warn("The postcard couldn't be drawn.", error));
    };
    drawCard();

    let hasCalled = false;
    let parcel: Parcel | null = null;
    const things: Thing[] = [...shelf.things];
    if (delivered) {
      const [first] = delivered.lamps;
      parcel = new Parcel(delivered.kind === "came-home" || !first ? { ...lamps.own, hands: delivered.kind === "came-home" ? delivered.hands : 1 } : first);
      things.push(parcel.thing);
      parcel.onOpened = () => {
        this.delivered = null;
        shelf.setGiven(lamps.ranked(this.mine));
        drawCard();
        say(delivered.kind === "came-home" ? TOGETHER.cameHome : TOGETHER.opened);
        if (first) print("TAG", readTag(first));
      };
    }
    return {
      shelf, parcel,
      grips: (on) =>
        things.map(({ id, object, radius, isThere, press }) => ({
          id, verb: "press", on, object, radius, onPress: press,
          get enabled() {
            return isThere();
          },
        })),
      update: (dt, mayLeave) => {
        if (mayLeave && !hasCalled && this.meeting) {
          hasCalled = true;
          say(TOGETHER.leavingNow);
        }
        shelf.update(dt);
        parcel?.update(dt);
      },
      dispose: () => {
        shelf.dispose();
        parcel?.dispose();
      },
    };
  }

  /** What GM-9 has to say about the shelf, if anything. `heard` is asked once for each, and `remember` told. */
  roomLines({ completed, isOver, heard, remember }: { completed: readonly string[]; /** The story has been told to the end. */ isOver: boolean; heard(scene: string): boolean; remember(scene: string): void }): Line[] {
    const once = (scene: string, lines: Line[]): Line[] => {
      if (heard(scene)) return [];
      remember(scene);
      return lines;
    };
    if (this.delivered) return TOGETHER.parcel;
    if (isOver) return once("lamp-morning", TOGETHER.morning);
    if (completed.includes("locks")) return once("lamp-after-locks", TOGETHER.afterLocks);
    return this.lamps.hasRidden ? once("lamp-first", TOGETHER.firstLamp) : [];
  }
}

/** The address keeps the party, so that opening the page again comes back to it, and drops the lamp, which is on the shelf now. */
function keepInAddress(party: string | null): void {
  try {
    history.replaceState(null, "", `${location.pathname}${location.search}${party ? `#party=${party}` : ""}`);
  } catch {
    // A page in a sandbox may not touch its address.
  }
}

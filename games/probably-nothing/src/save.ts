import { type CardId, CARDS } from "./collapse/cards.ts";
import type { WayBack } from "./collapse/forks.ts";
import type { OptionId } from "./envelope/journey.ts";
import { isNoticed, type Noticed, wholeNoticed } from "./story/helpline-has-read-you.ts";
import type { Caller } from "./story/script.ts";
import { SETTING_LOOKS_RIGHT, type Settings, USUAL } from "./settings.ts";
import { forgetEverything, isRide, isRideOfStory, SAVE_KEY as KEY } from "./together/last-time.ts";
import type { RideId } from "./together/rides.ts";
import { GOES } from "./together/todays-question.ts";
import type { MaskId } from "./toys/masks.ts";
import { MASK_IDS, WHERE } from "./toys/where.ts";

/** One toot of a rhythm: seconds since its first one. */
export interface Toot {
  at: number;
  isLong: boolean;
}

/** What GM-9 does about a toy that hits him: he looks at whoever threw it, holds it out and drops it over the side, or wears it. */
export type Caught = "looks" | "drops" | "wears";

export interface SaveData extends Settings {
  /** Chapters ridden to the end, in order. */
  completed: string[];
  /** Chapters whose question has the right indexer on it. */
  answered: string[];
  /** Scenes in the cabin that have been played. */
  heard: string[];
  read: number;
  halls: number;
  indexers: number;
  eventsIndexed: number;
  finished: boolean;
  /** Metres from a socket that count as in it. */
  catchRadius: number;
  /** Jobs in which the player did something themselves. */
  byHand: string[];
  /** Chapters whose keepsake is on its shelf. */
  keepsakes: string[];
  /** What has fallen down so far, and the one time that it didn't, in the order it was found. */
  cards: CardId[];
  /** Rides on which Ines's envelope was read. */
  stamps: string[];
  /** Rides on which the thing that doesn't match the rest was found. */
  oddOnes: string[];
  /** Asked the machine something that wasn't on anybody's list. */
  hasAsked: boolean;
  /** A card that nobody has answered yet: a closed tab comes back to it, and so to the way back. */
  showing: { card: CardId; back: WayBack } | null;
  /** The ride of the story that somebody is on, and its hall. */
  onTheWay: Extract<WayBack, { to: "ride" }> | null;
  /** The days whose box was opened to the end. Only ever counted: whether they follow on each other is nobody's business. */
  boxes: string[];
  /** The last box that was started, and which of its blocks were tried. */
  box: { day: string; tries: number[] } | null;
  /** What the Helpline reads out in the dark. It is never sent anywhere, and is gone once the player has torn it up. */
  noticed: Noticed | null;
  /** What lay about and was kept, in that order. */
  toys: string[];
  /** The mask that is on, or null for whoever hasn't been at the mirror. */
  worn: MaskId | null;
  /** Seconds on the rails so far, and at which of them each line was last said. */
  played: number;
  told: Record<string, number>;
  /** The ride whose piece they put into the last empty box, or null for whoever has only ever let GM-9 do it. */
  put: Exclude<RideId, "morning"> | null;
  /** What they said when they were asked whether it was nothing, or null for whoever didn't say. */
  verdict: "nothing" | "something" | null;
  /** Whom they put through to the Helpline. Null counts as the envelope. */
  helps: Caller | null;
  /** The loose toy that they threw last, by its number, and how many times on end it was that one. */
  thrown: { toy: number; times: number } | null;
  /** What GM-9 has done about a toy that hit him, and at which second on the rails he did it last. */
  caught: Partial<Record<Caught, number>>;
  /** What they tooted most. */
  rhythm: Toot[] | null;
  /** The page of the notebook that they kept from the envelope's own story: what they chose, and the share of its way at which the yam broke. */
  envelopePage: { choices: OptionId[]; brokeAt: number } | null;
  /** The lines that the wooden machine read back to them, by their ids, or that they tore it up. */
  readBack: { lines: string[] } | "torn" | null;
  /** The row of boxes that came with a friend's link, as it was written there. */
  passedOn: string | null;
}

const EMPTY: SaveData = {
  ...USUAL,
  completed: [], answered: [], heard: [],
  read: 0, halls: 0, indexers: 0, eventsIndexed: 0,
  finished: false,
  catchRadius: 0.35, byHand: [], keepsakes: [], cards: [], stamps: [], oddOnes: [], hasAsked: false, showing: null, onTheWay: null, boxes: [], box: null, noticed: null, toys: [], worn: null, played: 0, told: {},
  put: null, verdict: null, helps: null, thrown: null, caught: {}, rhythm: null, envelopePage: null, readBack: null, passedOn: null,
};

/** Said once, however often somebody starts again. "first-card" is in older saves. */
const ONCE_EVER = ["first-card", "back-up", "on-the-string", "stayed-up", "after-envelope", "after-notebook", "after-days"];

const isCard = (value: unknown): value is CardId => CARDS.some(({ id }) => id === value);
const isWayBack = (value: unknown): value is WayBack => {
  const { to, beside, ride, hall } = (value ?? {}) as Record<string, unknown>;
  if (to === "room") return beside === null || beside === "tin" || beside === "rubber";
  return to === "wall" || (to === "ride" && isRide(ride) && Number.isInteger(hall) && (hall as number) >= 0);
};
/** Loose toys and times that there are, toots in a rhythm and seconds from its first to its last, choices in the envelope's story, and lines that the machine reads back. */
const MOST = { toys: 14, times: 4, toots: 6, seconds: 30, choices: 12, lines: 4 } as const;
const CALLERS: Record<Caller, true> = { jar: true, ticket: true, envelope: true };
const OPTIONS: Record<OptionId, true> = { fast: true, wait: true, kitten: true, yam: true, shop: true, keep: true, fetch: true, leave: true, coupons: true, helpline: true, lend: true, sorry: true, take: true, "let-him": true };
const CAUGHT: Record<Caught, true> = { looks: true, drops: true, wears: true };
const isOneOf = (known: object, value: unknown): boolean => typeof value === "string" && Object.hasOwn(known, value);
/** A version, what came before the first box, and at most 24 boxes of four letters each. */
const ROW_OF_BOXES = /^1[\w-]{3}(?:[\w-]{4}){1,24}$/;
const isIn = (value: unknown, from: number, to: number): value is number => typeof value === "number" && value >= from && value <= to;
const isWholeIn = (value: unknown, from: number, to: number): boolean => Number.isInteger(value) && isIn(value, from, to);
const isThrown = (value: unknown): boolean => {
  const { toy, times } = (value ?? {}) as Record<string, unknown>;
  return isWholeIn(toy, 0, MOST.toys - 1) && isWholeIn(times, 1, MOST.times);
};
const isRhythm = (value: unknown): boolean => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MOST.toots) return false;
  const toots = value.map((toot) => (toot ?? {}) as Partial<Toot>);
  return toots[0]!.at === 0 && toots.every(({ at, isLong }, i) => typeof isLong === "boolean" && isIn(at, 0, MOST.seconds) && (i === 0 || at > toots[i - 1]!.at!));
};
const isEnvelopePage = (value: unknown): boolean => {
  const { choices, brokeAt } = (value ?? {}) as Record<string, unknown>;
  return Array.isArray(choices) && choices.length <= MOST.choices && choices.every((choice) => isOneOf(OPTIONS, choice)) && isIn(brokeAt, 0, 1);
};
const isReadBack = (value: unknown): boolean => {
  const { lines } = (value ?? {}) as Record<string, unknown>;
  return value === "torn" || (Array.isArray(lines) && lines.length <= MOST.lines && lines.every((id) => isText(id) && id.length < 40));
};
/** What a field has to look like, where it is more than being of the same kind as in an empty save. */
const LOOKS_RIGHT: { [Field in keyof SaveData]?: (value: unknown) => boolean } = {
  ...SETTING_LOOKS_RIGHT,
  box: (value) => value === null || isBox(value),
  noticed: (value) => value === null || isNoticed(value),
  told: (value) => typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((at) => typeof at === "number"),
  worn: (value) => value === null || (MASK_IDS as readonly unknown[]).includes(value),
  onTheWay: (value) => value === null || (isWayBack(value) && value.to === "ride"),
  showing: (value) => value === null || (isCard((value as SaveData["showing"])!.card) && isWayBack((value as SaveData["showing"])!.back)),
  put: (value) => value === null || isRideOfStory(value),
  verdict: (value) => value === null || value === "nothing" || value === "something",
  helps: (value) => value === null || isOneOf(CALLERS, value),
  thrown: (value) => value === null || isThrown(value),
  caught: (value) => typeof value === "object" && value !== null && Object.entries(value).every(([one, at]) => isOneOf(CAUGHT, one) && isIn(at, 0, Number.MAX_VALUE)),
  rhythm: (value) => value === null || isRhythm(value),
  envelopePage: (value) => value === null || isEnvelopePage(value),
  readBack: (value) => value === null || isReadBack(value),
  passedOn: (value) => value === null || (isText(value) && ROW_OF_BOXES.test(value)),
};
const isBox = (value: unknown): boolean => {
  const { day, tries } = (value ?? {}) as Record<string, unknown>;
  return typeof day === "string" && Array.isArray(tries) && tries.length <= GOES && new Set(tries).size === tries.length && tries.every((index) => [0, 1, 2, 3].includes(index as number));
};
const isText = (value: unknown): value is string => typeof value === "string";
/** What may stand in a list, where not every text means something. The rest of the game looks these up without asking. */
const ENTRY_LOOKS_RIGHT: { [Field in keyof SaveData]?: (value: unknown) => boolean } = {
  completed: isRideOfStory,
  answered: isRideOfStory,
  keepsakes: isRideOfStory,
  stamps: isRideOfStory,
  oddOnes: isRide,
  byHand: (value) => isText(value) && isRide(value.split("-")[0]),
  cards: isCard,
  toys: (value) => isText(value) && Object.hasOwn(WHERE, value),
};
type Stored = Partial<Record<string, unknown>>;
/** Whatever of it this version understands. A newer one may have written it, or somebody with a text editor. */
function understood(stored: Stored): SaveData {
  const fields = (Object.keys(EMPTY) as (keyof SaveData)[]).map((field) => {
    const [empty, value] = [EMPTY[field], stored[field]];
    if (Array.isArray(empty)) return [field, Array.isArray(value) ? [...new Set(value.filter(ENTRY_LOOKS_RIGHT[field] ?? isText))] : []];
    const isRight = LOOKS_RIGHT[field] ?? ((given: unknown) => typeof given === typeof empty && (typeof given !== "number" || isIn(given, 0, Number.MAX_VALUE)));
    if (value === undefined || !isRight(value)) return [field, empty];
    return [field, field === "noticed" && isNoticed(value) ? wholeNoticed(value) : value];
  });
  return structuredClone(Object.fromEntries(fields)) as SaveData;
}

/** Kept in this browser. Self-custody. */
export class Save {
  readonly data: SaveData;
  /** What was in the drawer when this tab last looked. Another tab may have been there since. */
  private known: SaveData;
  private isForgotten = false;
  constructor() {
    this.data = understood(this.look());
    this.known = structuredClone(this.data);
  }
  private look(): Stored {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      return typeof stored === "object" && stored !== null ? (stored as Stored) : {};
    } catch {
      // Private browsing, a sandbox, or half a save. The game plays the same without it.
      return {};
    }
  }
  /** Lays what this tab has changed over what is there now, so that two tabs don't undo each other. */
  write(): void {
    if (this.isForgotten) return;
    const { data, known } = this;
    const stored = this.look();
    // From a drawer that forgets, there is nothing to lay it over.
    const isThere = Object.keys(stored).length > 0;
    const there = understood(stored);
    const next: Stored = { ...stored };
    for (const field of Object.keys(EMPTY) as (keyof SaveData)[]) {
      const [mine, before] = [data[field], known[field]];
      if (Array.isArray(EMPTY[field]) && isThere) {
        const [now, then] = [mine as string[], before as string[]];
        // Also what this version has never heard of stays.
        const kept = (Array.isArray(stored[field]) ? (stored[field] as string[]) : []).filter((entry) => now.includes(entry) || !then.includes(entry));
        next[field] = [...kept, ...now.filter((entry) => !then.includes(entry) && !kept.includes(entry))];
      } else next[field] = isThere && JSON.stringify(mine) === JSON.stringify(before) ? there[field] : mine;
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // As above, or there is no room left: what isn't in the drawer mustn't count as known, or the next time takes it away.
      return;
    }
    Object.assign(data, understood(next));
    this.known = structuredClone(data);
  }
  /** From the beginning, for somebody who has been here: their cards, their score, their shelf, the page they kept, what a friend passed on and their settings stay. */
  startAgain(): void {
    Object.assign(this.data, { completed: [], answered: [], heard: this.data.heard.filter((scene) => ONCE_EVER.includes(scene)), finished: false, showing: null, onTheWay: null, noticed: null, put: null, verdict: null, helps: null, thrown: null, caught: {}, rhythm: null, readBack: null, told: {}, played: 0 });
    this.write();
  }
  /** The browser keeps nothing of them any more. Until the page begins again the game goes on, and mustn't put it back. */
  forgetEverything(): void {
    this.isForgotten = true;
    forgetEverything();
  }
  /** They have been in the room. A card alone says only that a friend's link was opened. */
  get started(): boolean {
    return this.data.heard.some((scene) => !ONCE_EVER.includes(scene));
  }
}

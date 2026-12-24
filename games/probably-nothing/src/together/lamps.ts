import { type CardId, CARDS } from "../collapse/cards.ts";
import { decodeLamps, encodeLamps, MOST_HANDS, MOST_LAMPS, type Lamp, type ShownCard } from "./lamp-code.ts";
import { KEEPSAKES, LAMP_COLORS, LAMP_NAMES, RIDES, type Keepsake, type RideId } from "./lamp-list.ts";

const KEY = "probably-nothing-lamps-1";
type Drawer = Pick<Storage, "getItem" | "setItem">;

/** Whose lamp it is, whatever has happened to it since. */
const isSame = (a: Lamp, b: Lamp): boolean => a.color === b.color && a.name === b.name && a.serial === b.serial;
export const nameOf = (lamp: Pick<Lamp, "name">): string => LAMP_NAMES[lamp.name]!;
export const colorOf = (lamp: Pick<Lamp, "color">): string => LAMP_COLORS[lamp.color]!;

/** What somebody had when they last showed a card. */
interface Standing extends Pick<Lamp, "color" | "name" | "serial"> {
  score: number;
  cards: number;
  card: CardId;
}
export interface Ranked {
  lamp: Lamp;
  /** Null: they only ever sent a lamp. */
  standing: { score: number; cards: number } | null;
  isOwn: boolean;
}
const isStanding = (value: unknown): value is Standing => {
  const { color, name, serial, score, cards, card } = (value ?? {}) as Partial<Record<keyof Standing, unknown>>;
  return [color, name, serial, score, cards].every((number) => Number.isInteger(number) && (number as number) >= 0) && (score as number) <= 100 && CARDS.some(({ id }) => id === card);
};

export type Parcel =
  /** The first is from whoever sent the link. The rest were sent to them. */
  | { kind: "lamps"; lamps: Lamp[] }
  /** The player's own lamp is among them, after this many hands. */
  | { kind: "came-home"; lamps: Lamp[]; hands: number };

/** The most travelled ones go on for as long as there is room, and so does the one that came last. */
export function chain(own: Lamp, given: readonly Lamp[]): Lamp[] {
  const [latest, ...older] = given;
  const kept = [...(latest ? [latest] : []), ...older.toSorted((a, b) => b.hands - a.hands)].slice(0, MOST_LAMPS - 1);
  return [{ ...own, hands: 1 }, ...kept.map((lamp) => ({ ...lamp, hands: Math.min(MOST_HANDS, lamp.hands + 1) }))];
}

const pick = (below: number): number => crypto.getRandomValues(new Uint32Array(1))[0]! % below;
const newLamp = (): Lamp => ({ color: pick(LAMP_COLORS.length), name: pick(LAMP_NAMES.length), serial: pick(256), keepsake: 0, ride: 0, answered: false, hands: 1 });

/** The player's own lamp, and those they were given. Kept in this browser. */
export class Lamps {
  own: Lamp;
  /** Newest first. */
  given: Lamp[] = [];
  /** Somebody has it by now, so its name stays. */
  isPassedOn = false;
  /** Whether the lamp has been anywhere. */
  hasRidden = false;
  /** Of the friends who showed a card, newest first. */
  private standings: Standing[] = [];
  private readonly drawer: Drawer | null;

  constructor(drawer: Drawer | null) {
    this.drawer = drawer;
    this.own = newLamp();
    try {
      const { own, given, isPassedOn, hasRidden, standings } = JSON.parse(drawer?.getItem(KEY) ?? "null") ?? {};
      // The codes check themselves, so whatever else is in the drawer does no harm.
      const mine = typeof own === "string" ? decodeLamps(own)?.[0] : undefined;
      if (mine) [this.own, this.isPassedOn, this.hasRidden] = [mine, isPassedOn === true, hasRidden === true];
      if (typeof given === "string") this.given = decodeLamps(given) ?? [];
      if (Array.isArray(standings)) this.standings = standings.filter(isStanding).slice(0, MOST_LAMPS);
    } catch {
      // Private browsing, or somebody else's scribble. A new lamp, then.
    }
    this.write();
  }
  static open(): Lamps {
    try {
      return new Lamps(localStorage);
    } catch {
      return new Lamps(null);
    }
  }
  private write(): void {
    try {
      this.drawer?.setItem(KEY, JSON.stringify({ own: encodeLamps([this.own]), given: this.given.length ? encodeLamps(this.given) : null, isPassedOn: this.isPassedOn, hasRidden: this.hasRidden, standings: this.standings }));
    } catch {
      // As above.
    }
  }

  /** Takes what a link brought. Opening the same link again brings nothing new. */
  receive(lamps: readonly Lamp[]): Parcel | null {
    const mine = lamps.find((lamp) => isSame(lamp, this.own));
    const others = lamps.filter((lamp) => !isSame(lamp, this.own));
    const isNew = others.some((lamp) => !this.given.some((known) => isSame(known, lamp)));
    if (!isNew && !mine) return null;
    this.given = [...others, ...this.given.filter((known) => !others.some((lamp) => isSame(known, lamp)))].slice(0, MOST_LAMPS);
    this.write();
    // Their own link, opened by themselves, has been nowhere yet.
    if (mine && mine.hands > 1) return { kind: "came-home", lamps: others, hands: mine.hands };
    return isNew ? { kind: "lamps", lamps: others } : null;
  }
  /** A friend showed a card: their lamp goes on the rack, with how they are doing. */
  receiveCard({ card, lamp, score, cards }: ShownCard): void {
    if (isSame(lamp, this.own)) return;
    const { color, name, serial } = lamp;
    this.given = [lamp, ...this.given.filter((known) => !isSame(known, lamp))].slice(0, MOST_LAMPS);
    this.standings = [{ color, name, serial, score, cards, card }, ...this.standings.filter((known) => !(known.color === color && known.name === name && known.serial === serial))].slice(0, MOST_LAMPS);
    this.write();
  }
  /** Cards that friends have shown, and who. */
  get shown(): ReadonlyMap<CardId, string> {
    return new Map(this.standings.toReversed().map((standing) => [standing.card, nameOf(standing)]));
  }
  /** The best first, the player's own lamp among them. Whoever only sent a lamp comes after, and nobody is alone. */
  ranked(mine: Ranked["standing"], given: readonly Lamp[] = this.given): Ranked[] {
    const others = given.map((lamp): Ranked => ({ lamp, standing: this.standings.find((one) => one.color === lamp.color && one.name === lamp.name && one.serial === lamp.serial) ?? null, isOwn: false }));
    if (!others.some(({ standing }) => standing)) return others;
    return [{ lamp: this.own, standing: mine, isOwn: true }, ...others].toSorted((a, b) => (b.standing?.score ?? -1) - (a.standing?.score ?? -1));
  }
  /** Another name out of the hat, until somebody has been given this one. */
  rename(): void {
    if (this.isPassedOn) return;
    const { own } = this;
    this.own = { ...own, name: (own.name + 1 + pick(LAMP_NAMES.length - 1)) % LAMP_NAMES.length, color: (own.color + 1) % LAMP_COLORS.length };
    this.write();
  }
  /** What a lamp says about where its owner has been. */
  remember({ ride, keepsake, answered }: { ride: RideId; keepsake: Keepsake; answered: boolean }): void {
    this.hasRidden = true;
    this.own = { ...this.own, ride: RIDES.indexOf(ride), keepsake: KEEPSAKES.indexOf(keepsake), answered };
    this.write();
  }
  /** Lights one for a friend: the code of their own lamp, with the given ones travelling along. */
  passOn(): string {
    this.isPassedOn = true;
    this.write();
    return encodeLamps(chain(this.own, this.given));
  }
}

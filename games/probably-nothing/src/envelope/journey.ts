import type { Line } from "../story/script.ts";
import { SAID, SIGNS } from "./words.ts";

// What happens to the envelope from Ines to her mother: every rule of it, and nothing that is drawn.

/** Where somebody has to choose, in the order of the line. */
export type StopId = "cats" | "machines" | "shop" | "loan";
export type OptionId = "fast" | "wait" | "kitten" | "yam" | "shop" | "keep" | "fetch" | "leave" | "coupons" | "helpline" | "lend" | "sorry" | "take" | "let-him";
export interface Option {
  id: OptionId;
  /** On its booth: what it is called, and what it costs or promises. */
  name: string;
  offer: string;
  /** What the notebook answers, said and written, to whoever asks about it before they choose. */
  notebook: { said: Line; written: string };
  /** Once it has been chosen. */
  said: Line;
  /** The envelope stays there, and isn't on the wagon afterwards. */
  keepsEnvelope?: true;
}
/** One line of the notebook. */
export interface Step {
  what: string;
  change: number;
}

const FROM_INES = 100;
const COSTS = { fast: 30, wait: 1, kitten: 40, fetch: 5, coupons: 20 } as const;
const SHOP_ADDS = 10;
/** What her mother has borrowed in the meantime. */
const NEIGHBOUR = 10;
const LOAN = { most: 20, thanks: 5 };
/** Whoever has less than this is the one who is offered something. */
const TOO_LITTLE_TO_LEND = 5;
const GIFT = 5;
/** How often the yam doubles on its way, and what is left of it once it has broken. The real one went from nothing to about 160 dollars in two days, and to less than one: https://decrypt.co/38653/yampocalypse-now-how-hubris-and-speculation-smashed-the-latest-defi-token */
const YAM = { grows: 2.4, left: 0.02 };

/** What her mother can do with it. Each needs all that comes before it. */
const THINGS = [["soup", 10], ["stove", 40], ["roof", 70], ["visit", 90]] as const;
export type Thing = (typeof THINGS)[number][0];

export class Journey {
  inEnvelope = FROM_INES;
  atShop = 0;
  hasKitten = false;
  isLate = false;
  hasCoupons = false;
  readonly steps: Step[] = [{ what: SAID.steps.start, change: FROM_INES }];
  /** What is in the pot is worth this now. Null: there is nothing in it. */
  yam: { stake: number; worth: number; isBroken: boolean } | null = null;
  /** The share of the way at which it breaks. Nobody knows it. */
  private readonly yamBreaksAt: number;
  /** What somebody still owes. */
  private lent = 0;

  constructor({ yamBreaksAt = 0.55 + Math.random() * 0.45 }: { yamBreaksAt?: number } = {}) {
    this.yamBreaksAt = yamBreaksAt;
  }
  private write(what: string, change: number): void {
    this.steps.push({ what, change });
    this.inEnvelope += change;
  }
  /** Everything there is, wherever it is. */
  get worth(): number {
    return this.inEnvelope + this.atShop + (this.yam?.worth ?? 0);
  }
  choose({ id }: Option): void {
    const { steps } = SAID;
    const all = this.inEnvelope;
    if (id === "fast") this.write(steps.fast, -COSTS.fast);
    else if (id === "wait") {
      this.write(steps.wait, -COSTS.wait);
      this.isLate = true;
    } else if (id === "kitten") {
      this.write(steps.kitten, -COSTS.kitten);
      this.hasKitten = true;
    } else if (id === "yam") {
      this.write(steps.yam, -all);
      this.yam = { stake: all, worth: all, isBroken: false };
    } else if (id === "shop") {
      this.write(steps.shop, -all);
      this.atShop = all + SHOP_ADDS;
    } else if (id === "fetch") {
      this.write(steps.fetch, this.atShop - COSTS.fetch);
      this.atShop = 0;
    } else if (id === "leave") this.atShop += SHOP_ADDS;
    else if (id === "coupons") {
      this.write(steps.coupons, -COSTS.coupons);
      this.hasCoupons = true;
    } else if (id === "helpline") {
      const theirs = Math.ceil(this.worth / 2);
      if (this.atShop > 0) this.write(steps.fetch, this.atShop);
      this.atShop = 0;
      this.write(steps.helpline, -theirs);
    } else if (id === "lend") {
      this.lent = Math.min(LOAN.most, all);
      this.write(steps.lend, -this.lent);
    } else if (id === "take") this.write(steps.gift, GIFT);
  }
  /** `share` is how much of its way it has come, from the machine to where nothing can grow any more. */
  rideWithYam(share: number): void {
    const { yam, yamBreaksAt } = this;
    if (!yam || yam.isBroken) return;
    yam.isBroken = share >= yamBreaksAt;
    yam.worth = Math.max(yam.isBroken ? 0 : yam.worth, Math.round(yam.stake * (yam.isBroken ? YAM.left : YAM.grows ** share)));
  }
  /** At any time, and what is left of it once it has broken. */
  takeOutOfYam(): void {
    if (!this.yam) return;
    this.write(SAID.steps.yamOut, this.yam.worth);
    this.yam = null;
  }
  get hasLent(): boolean {
    return this.lent > 0;
  }
  payBack(): void {
    if (this.lent > 0) this.write(SAID.steps.paidBack, this.lent + LOAN.thanks);
    this.lent = 0;
  }
  /** At her mother's door. */
  arrive(): void {
    this.takeOutOfYam();
    this.payBack();
    if (this.isLate && this.inEnvelope > 0) this.write(SAID.steps.neighbour, -Math.min(NEIGHBOUR, this.inEnvelope));
  }
  get canLend(): boolean {
    return this.inEnvelope >= TOO_LITTLE_TO_LEND;
  }
}

export const mothersThings = ({ inEnvelope }: Journey): Thing[] => THINGS.filter(([, costs]) => inEnvelope >= costs).map(([thing]) => thing);

const option = (id: OptionId, more: { key?: keyof typeof SIGNS; offer?: string; keepsEnvelope?: true } = {}): Option => {
  const { name, offer, notebook, said } = SIGNS[more.key ?? (id as keyof typeof SIGNS)];
  return { id, name, offer: more.offer ?? offer, notebook, said, ...(more.keepsEnvelope && { keepsEnvelope: true }) };
};
/** What is offered there to somebody who has come this way. */
export function optionsAt(stop: StopId, journey: Journey): Option[] {
  if (stop === "cats") return [option("fast"), option("wait"), option("kitten")];
  if (stop === "machines") return [option("yam", { keepsEnvelope: true }), option("shop", { keepsEnvelope: true }), option("keep")];
  if (stop === "loan") return journey.canLend ? [option("lend", { offer: `$${Math.min(LOAN.most, journey.inEnvelope)}, till Friday` }), option("sorry")] : [option("take"), option("let-him")];
  if (journey.atShop > 0) return [option("fetch"), option("leave", { keepsEnvelope: true }), option("helpline", { key: "helplineFetches" })];
  return [...(journey.inEnvelope >= COSTS.coupons ? [option("coupons")] : []), option("keep", { key: "keepFromShop" }), option("helpline")];
}

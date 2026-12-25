import { CARDS } from "../collapse/cards.ts";
import { theyDidntAsk, WARES } from "../ride/street-shops.ts";
import { ON_A_CARD } from "../story/card-words.ts";
import { FOUND } from "../toys/masks.ts";
import type { Nod } from "../toys/plaything.ts";
import { inOneLine, isPretend, type LinkId, LINKS } from "./words.ts";

/** What stands on the back of a card. */
export interface BackWords {
  name: string;
  /** Sentence by sentence. */
  story: readonly string[];
  /** What is true. */
  really: string;
  source: { text: string; url: string } | null;
  smallPrint: string;
}
export const whoMadeIt = (nod: Nod): string => `Made by us at Envio${nod.kind === "company" ? `, not by ${nod.official.name}` : ""}. Nobody asked or paid us to.`;

/** Null for what has nothing more to tell, such as the box of the day. */
export function backOf(id: LinkId): BackWords | null {
  const source = LINKS[id].learnMore;
  const ending = CARDS.find((card) => card.id === id);
  if (ending) return { name: inOneLine(LINKS[id].picture.title), story: [inOneLine(LINKS[id].picture.rest), ...(isPretend(id) ? [ON_A_CARD.pretend] : [])], really: ending.really, source, smallPrint: ON_A_CARD.madeBy };
  const ware = WARES.find((one) => one.id === id);
  const plaything = ware ?? FOUND.find((one) => one.id === id);
  if (!plaything) return null;
  const { card, nod } = plaything;
  return { name: card.title, story: [card.story], really: card.really, source, smallPrint: ware ? theyDidntAsk(ware) : whoMadeIt(nod) };
}

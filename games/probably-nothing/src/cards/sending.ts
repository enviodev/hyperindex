import { CARDS } from "../collapse/cards.ts";
import { WARES } from "../ride/street-shops.ts";
import { POST_STAYED_UP } from "../story/collapse-lines.ts";
import { postOnX as postAbout } from "../together/sharing.ts";
import { FOUND } from "../toys/masks.ts";
import { postOnX, sentenceAbout } from "../toys/post.ts";
import { type LinkId, LINKS } from "./words.ts";

/** What stands behind the title of an ending in a chat, and nobody would say about their own. */
const A_CARD = " A card from a toy train";

/** What goes along with the link to a card, and a post on X to change, throw away or send. `turn` is any whole number from 0: another one, another sentence. */
export function wordsAlong(id: LinkId, url: string, turn: number): { text: string; post: string } {
  const plaything = [...FOUND, ...WARES].find((one) => one.id === id);
  if (plaything) return { text: sentenceAbout(plaything, turn), post: postOnX(plaything, url, turn) };
  const text = id === "stayed-up" ? POST_STAYED_UP : LINKS[id].title.replace(A_CARD, "");
  return { text, post: postAbout({ text, url }) };
}
export const isEnding = (id: LinkId): boolean => CARDS.some((card) => card.id === id);

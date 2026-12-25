import { FOUND, type PlaythingId } from "../toys/masks.ts";
import type { Nod } from "../toys/plaything.ts";
import { type CardId, CARDS } from "./cards.ts";

/** A note is about an ending, or about something that lay about. */
export type NoteId = CardId | PlaythingId;

/** Every word on a note. */
export interface Told {
  id: NoteId;
  joke: string;
  rest: string;
  really: string;
  /** For somebody who cannot see it. */
  drawing: string;
  isPretend: boolean;
  /** Who made it and who didn't. Only on one about something found, and such a note has no score and no other cards on it. */
  smallPrint?: string;
}
export const whoMadeIt = (nod: Nod): string => `Made by us at Envio${nod.kind === "company" ? `, not by ${nod.official.name}` : ""}. Nobody asked or paid us to.`;

export const isEnding = (id: NoteId): id is CardId => CARDS.some((card) => card.id === id);
export function toldOn(id: NoteId): Told {
  const ending = CARDS.find((card) => card.id === id);
  if (ending) return ending;
  const { card, nod } = FOUND.find((plaything) => plaything.id === id)!;
  return { id, joke: card.title, rest: card.story, really: card.really, drawing: card.drawing, isPretend: false, smallPrint: whoMadeIt(nod) };
}

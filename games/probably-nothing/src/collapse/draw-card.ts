import { FONTS } from "../engine/text.ts";
import { CARDS, type Card, type CardId } from "./cards.ts";

/** `wide` is what pages ask for when a link is unfurled. `tall` is for a phone that is held upright. */
export type CardShape = "wide" | "tall";
export const CARD_SIZES: Record<CardShape, { width: number; height: number }> = { wide: { width: 1200, height: 630 }, tall: { width: 800, height: 1220 } };

export const cardOf = (id: CardId): Card => CARDS.find((card) => card.id === id)!;

/** Waits for the lettering. If it can't be had, other lettering does. */
export async function cardLettering(): Promise<void> {
  await Promise.all([`400 40px ${FONTS.hand}`, `400 40px ${FONTS.typed}`, `700 40px ${FONTS.typed}`, `600 40px ${FONTS.sign}`].map((font) => document.fonts.load(font))).catch(() => {});
}

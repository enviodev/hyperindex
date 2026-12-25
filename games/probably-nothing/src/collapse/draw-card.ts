import { FONTS } from "../engine/text.ts";

/** Waits for the lettering. If it can't be had, other lettering does. */
export async function cardLettering(): Promise<void> {
  await Promise.all([`400 40px ${FONTS.hand}`, `400 40px ${FONTS.typed}`, `700 40px ${FONTS.typed}`, `600 40px ${FONTS.sign}`].map((font) => document.fonts.load(font))).catch(() => {});
}

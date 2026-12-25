import type { WareId } from "../ride/street-shops.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import type { Holding } from "../toys/before-eyes.ts";
import type { PlaythingId } from "../toys/masks.ts";
import { type CardShown, CardPage } from "./card-page.ts";

/** Whose wrapper somebody has torn off since the page was opened. Only the endings are kept for longer: they hang on the string. */
const unwrapped = new Set<PlaythingId | WareId>();

/** The card of a toy, a mask or something out of a shop, over whatever goes on behind it. Its pictures are on their way from now on, and `open` shows it. */
export function cardAbout(id: PlaythingId | WareId, { audio, linkTo }: Pick<Holding, "linkTo"> & Pick<CardShown, "audio">): CardPage {
  const comes = unwrapped.has(id) ? "known" : "new";
  const page = new CardPage({ card: id, comes, on: { way: "close", text: WAYS_BACK.closeCard }, over: "place", url: linkTo(id), audio });
  page.onShown = () => unwrapped.add(id);
  return page;
}

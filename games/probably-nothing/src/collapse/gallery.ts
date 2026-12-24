import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/barlow-condensed/600.css";
import { CARDS } from "./cards.ts";
import { cardLettering, drawCard } from "./draw-card.ts";
import { markOf } from "./score.ts";
import { drawPicture, PICTURE } from "./drawings.ts";
import { Sheet, WAX } from "./wax.ts";

await cardLettering();
const picture = (id: (typeof CARDS)[number]["id"], scale: number): HTMLCanvasElement => {
  const sheet = new Sheet({ ...PICTURE, scale, seed: id });
  drawPicture(sheet, id);
  return sheet.canvas();
};
/** `scripts/draw-cards.ts` takes the pictures for links from here, without a score. */
export const gallery = { CARDS, WAX, picture, drawCard };
Object.assign(window, { gallery });
if (!location.search.includes("quiet")) {
  for (const [i, { id }] of CARDS.entries()) document.body.append(drawCard(id, location.search.includes("tall") ? "tall" : "wide", { score: { score: i * 11, mark: markOf(i * 11), cards: i, of: CARDS.length }, address: "envio.dev/play-blockchain" }));
}
document.body.dataset["ready"] = "true";

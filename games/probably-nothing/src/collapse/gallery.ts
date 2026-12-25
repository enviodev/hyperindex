import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/barlow-condensed/600.css";
import { CARDS } from "./cards.ts";
import { cardLettering, drawCard } from "./draw-card.ts";
import { markOf } from "./score.ts";
import { drawPicture, PICTURE } from "./drawings.ts";
import { Sheet, WAX } from "./wax.ts";
import { drawTodaysBox } from "../together/todays-result.ts";

await cardLettering();
const picture = (id: (typeof CARDS)[number]["id"], scale: number): HTMLCanvasElement => {
  const sheet = new Sheet({ ...PICTURE, scale, seed: id });
  drawPicture(sheet, id);
  return sheet.canvas();
};
/** `scripts/draw-cards.ts` takes the pictures for links from here, without a score. */
export const gallery = { CARDS, WAX, picture, drawCard, drawTodaysBox };
Object.assign(window, { gallery });
const query = new URLSearchParams(location.search);
// The railway is only fetched for whoever wants to break it.
const isOnShow = (query.has("part") || query.has("smash")) && (await (await import("./smash/on-show.ts")).putOnShow(query));
if (!isOnShow && !query.has("quiet")) {
  for (const [i, { id }] of CARDS.entries()) document.body.append(drawCard(id, query.has("tall") ? "tall" : "wide", { score: { score: i * 11, mark: markOf(i * 11), cards: i, of: CARDS.length }, address: "envio.dev/play-blockchain" }));
}
document.body.dataset["ready"] = "true";

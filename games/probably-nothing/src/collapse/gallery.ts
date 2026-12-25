import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/barlow-condensed/600.css";
import { Arrival } from "../cards/arrival.ts";
import { CardPage, type CardShown } from "../cards/card-page.ts";
import { wideOf } from "../cards/front.ts";
import { isEnding } from "../cards/sending.ts";
import { altOf, LINK_IDS, type LinkId } from "../cards/words.ts";
import { setStill } from "../settings.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { cardLettering } from "./draw-card.ts";

await cardLettering();
const query = new URLSearchParams(location.search);
setStill(query.has("still"));
const silent = { scrape() {}, unfold() {}, key() {}, tear() {} };
/** As it is given to somebody, again and again. */
async function openCard(card: LinkId): Promise<never> {
  const isOurs = isEnding(card);
  const cloth = card === "stayed-up" ? ["#d8944f", "#eec184"] : ["#2b2f45", "#3a4060"];
  document.body.style.cssText = `margin: 0; height: 100vh; background: ${isOurs ? `repeating-conic-gradient(${cloth[0]} 0 25%, ${cloth[1]} 0 50%) 0 0 / 90px 90px` : "#8fc0d6"}`;
  const ways: Pick<CardShown, "on" | "also" | "over"> = isOurs
    ? { on: { way: "back", text: card === "stayed-up" ? WAYS_BACK.backToTheRoom : WAYS_BACK.back }, also: { way: "again", text: WAYS_BACK.again }, over: "cloth" }
    : { on: { way: "close", text: WAYS_BACK.closeCard }, over: "place" };
  for (;;) {
    const page = new CardPage({ card, ...ways, comes: query.has("known") ? "known" : "new", ...(isOurs && { score: Number(query.get("score") ?? 62) }), url: `https://envio.dev/probably-nothing/${card}`, audio: silent });
    document.body.dataset["ready"] = "true";
    await page.open();
  }
}

// The railway is only fetched for whoever wants to break it.
const isOnShow = (query.has("part") || query.has("smash") || query.has("giant")) && (await (await import("./smash/on-show.ts")).putOnShow(query));
const asked = LINK_IDS.find((id) => id === (query.get("card") ?? query.get("link")));
if (asked && query.has("link")) {
  const arrival: Arrival = new Arrival(asked, () => arrival.isLoading());
  arrival.show(true);
} else if (asked) await openCard(asked);
else if (!isOnShow) for (const id of LINK_IDS) document.body.append(Object.assign(new Image(), { src: wideOf(id), alt: altOf(id) }));
document.body.dataset["ready"] = "true";

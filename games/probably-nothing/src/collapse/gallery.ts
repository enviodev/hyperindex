import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/barlow-condensed/600.css";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { drawTodaysBox } from "../together/todays-result.ts";
import { type CardId, CARDS } from "./cards.ts";
import { cardLettering } from "./draw-card.ts";
import { FoldedNote, type WayOn } from "./note.ts";
import { scoreOf } from "./score.ts";
import { drawShared } from "./shared-picture.ts";
import { WAX } from "./wax.ts";

await cardLettering();
const ADDRESS = "envio.dev/play-blockchain";
const pictureOf = (id: CardId) => drawShared(id, { address: ADDRESS }) as HTMLCanvasElement;
/** `scripts/draw-cards.ts` takes the pictures for links from here. */
export const gallery = { CARDS, WAX, pictureOf, drawTodaysBox };
Object.assign(window, { gallery });

const query = new URLSearchParams(location.search);
/** One note after the other as they are given to somebody, on the cloth that has just come down. */
async function openNotes(first: CardId): Promise<never> {
  const silent = { scrape() {}, unfold() {}, key() {}, tear() {} };
  const found = Math.min(CARDS.length, Number(query.get("found") ?? 1));
  const ways: Record<"bad" | "good", WayOn[]> = {
    bad: [{ way: "back", text: WAYS_BACK.back }, { way: "show", text: WAYS_BACK.show }, { way: "again", text: WAYS_BACK.again }],
    good: [{ way: "show", text: WAYS_BACK.show }, { way: "back", text: WAYS_BACK.backToTheRoom }, { way: "again", text: WAYS_BACK.again }],
  };
  document.body.style.cssText = `margin: 0; height: 100vh; background: ${first === "stayed-up" ? "repeating-conic-gradient(#d8944f 0 25%, #eec184 0 50%) 0 0 / 90px 90px" : "repeating-conic-gradient(#251c36 0 25%, #342a42 0 50%) 0 0 / 90px 90px"}`;
  for (let i = CARDS.findIndex(({ id }) => id === first); ; i++) {
    const card = CARDS[i % CARDS.length]!.id;
    const others = CARDS.map(({ id }) => id).filter((id) => id !== card);
    const cards = [card, ...others.slice(0, found - 1)];
    const score = scoreOf({ jobs: 0, ofJobs: 12, cards, stamps: 0, ofStamps: 12, oddOnes: 0, ofOddOnes: 13, hasAsked: false });
    const note = await FoldedNote.draw({ card, score, found: cards, isOwned: query.has("owned"), ways: ways[card === "stayed-up" ? "good" : "bad"], url: `https://${ADDRESS}/${card}`, address: ADDRESS, audio: silent });
    Object.assign(window, { note });
    document.body.dataset["ready"] = "true";
    await note.open();
  }
}

// The railway is only fetched for whoever wants to break it.
const isOnShow = (query.has("part") || query.has("smash")) && (await (await import("./smash/on-show.ts")).putOnShow(query));
const asked = CARDS.find(({ id }) => id === query.get("note"));
if (asked) await openNotes(asked.id);
if (!isOnShow && !query.has("quiet")) for (const { id } of CARDS) document.body.append(pictureOf(id));
document.body.dataset["ready"] = "true";

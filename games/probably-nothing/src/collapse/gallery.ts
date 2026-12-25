import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/patrick-hand/400.css";
import "@fontsource/barlow-condensed/600.css";
import { wideOf } from "../cards/front.ts";
import { altOf, LINK_IDS } from "../cards/words.ts";
import { FOUND, type PlaythingId } from "../toys/masks.ts";
import { noteAbout } from "../toys/note-about.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import { type CardId, CARDS } from "./cards.ts";
import { cardLettering } from "./draw-card.ts";
import { FoldedNote, type WayOn } from "./note.ts";
import { scoreOf } from "./score.ts";

await cardLettering();
const ADDRESS = "envio.dev/probably-nothing";
const PLAYTHINGS = FOUND.filter(({ isOn }) => isOn).map(({ id }) => id);
const isPlaything = (id: string | null): id is PlaythingId => (PLAYTHINGS as readonly (string | null)[]).includes(id);

const query = new URLSearchParams(location.search);
const silent = { scrape() {}, unfold() {}, key() {}, tear() {} };
/** One note after the other as they are given to somebody, on the cloth that has just come down. */
async function openNotes(first: CardId): Promise<never> {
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
    const note = await FoldedNote.draw({ card, score, found: cards, isOwned: query.has("owned"), ways: ways[card === "stayed-up" ? "good" : "bad"], url: `https://${ADDRESS}/${card}`, audio: silent });
    Object.assign(window, { note });
    document.body.dataset["ready"] = "true";
    await note.open();
  }
}

// The railway is only fetched for whoever wants to break it.
const isOnShow = (query.has("part") || query.has("smash")) && (await (await import("./smash/on-show.ts")).putOnShow(query));
const asked = CARDS.find(({ id }) => id === query.get("note"));
if (asked) await openNotes(asked.id);
const plaything = query.get("note");
if (isPlaything(plaything)) {
  document.body.style.cssText = "margin: 0; height: 100vh; background: #8fc0d6";
  for (;;) {
    const note = await noteAbout(plaything, { audio: silent, linkTo: (id) => `https://${ADDRESS}/${id}` });
    document.body.dataset["ready"] = "true";
    await note.open();
  }
}
if (!isOnShow) for (const id of LINK_IDS) document.body.append(Object.assign(new Image(), { src: wideOf(id), alt: altOf(id) }));
document.body.dataset["ready"] = "true";

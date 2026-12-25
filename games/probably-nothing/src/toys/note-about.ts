import type { GameAudio } from "../engine/audio.ts";
import { FoldedNote, type WayOn } from "../collapse/note.ts";
import { WAYS_BACK } from "../story/collapse-lines.ts";
import type { Holding } from "./before-eyes.ts";
import { FOUND, type PlaythingId } from "./masks.ts";
import { postOnX, sentenceAbout } from "./post.ts";

/** The card of a toy or a mask: a note like that of an ending, over whatever goes on behind it. It is drawn here, and shown by `open`. */
export function noteAbout(id: PlaythingId, { audio, linkTo, address }: Pick<Holding, "linkTo" | "address"> & { audio: Pick<GameAudio, "scrape" | "unfold" | "key" | "tear"> }): Promise<FoldedNote> {
  const plaything = FOUND.find((one) => one.id === id)!;
  const { nod, share } = plaything;
  const url = linkTo(id);
  const turn = Math.floor(Math.random() * share.length);
  const official = nod.kind === "company" ? nod.official.website : undefined;
  const ways: WayOn[] = [
    { way: "show", text: WAYS_BACK.show },
    { way: "close", text: WAYS_BACK.closeCard },
    ...(official ? [{ way: "visit", text: new URL(official).hostname.replace(/^www\./, "") } as const] : []),
  ];
  return FoldedNote.draw({ card: id, score: null, found: [], isOwned: false, isOverRoom: true, ways, url, address, words: { text: sentenceAbout(plaything, turn), post: postOnX(plaything, url, turn) }, ...(official ? { official } : {}), audio });
}

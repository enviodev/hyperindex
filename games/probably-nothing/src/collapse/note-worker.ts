import hand from "@fontsource/patrick-hand/files/patrick-hand-latin-400-normal.woff2?url";
import stamp from "@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2?url";
import typed from "@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2?url";
import { drawForFriend, drawNote, type NoteJob, type SharedJob } from "./note-drawing.ts";

export type Asked = { turn: number } & ({ note: NoteJob } | { shared: SharedJob });
export type Answered = { turn: number } & ({ note: { page: ImageBitmap; words: ImageBitmap; ways: ImageBitmap[] } } | { shared: Blob });

// The page's own lettering isn't there for a worker. If it can't be had, other lettering does.
const lettering = Promise.all(
  ([["Patrick Hand", hand, "400"], ["Barlow Condensed", stamp, "600"], ["Courier Prime", typed, "700"]] as const).map(async ([name, address, weight]) => {
    const face = new FontFace(name, `url(${address})`, { weight });
    await face.load();
    (self as unknown as { fonts: FontFaceSet }).fonts.add(face);
  }),
).catch(() => {});

const answer = (answered: Answered, transfer: Transferable[] = []) => self.postMessage(answered, { transfer });
self.onmessage = async ({ data }: MessageEvent<Asked>) => {
  await lettering;
  const { turn } = data;
  try {
    if ("shared" in data) return answer({ turn, shared: await (drawForFriend(data.shared) as OffscreenCanvas).convertToBlob({ type: "image/png" }) });
    const { page, words, ways } = drawNote(data.note);
    const [paper, leaf, ...tickets] = [page, words, ...ways].map((canvas) => (canvas as OffscreenCanvas).transferToImageBitmap()) as [ImageBitmap, ImageBitmap, ...ImageBitmap[]];
    answer({ turn, note: { page: paper, words: leaf, ways: tickets } }, [paper, leaf, ...tickets]);
  } catch (error) {
    // Out of the promise, or whoever is waiting would never hear of it.
    setTimeout(() => {
      throw error;
    });
  }
};

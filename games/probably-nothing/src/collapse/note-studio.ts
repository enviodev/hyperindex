import { drawForFriend, drawNote, type NoteJob, type NotePictures, type SharedJob } from "./note-drawing.ts";
import type { Answered, Asked } from "./note-worker.ts";
import type { Canvas } from "./wax.ts";

type Job = { note: NoteJob } | { shared: SharedJob };
let worker: Worker | null | undefined;
let turns = 0;
const waiting = new Map<number, { done: (answered: Answered) => void; failed: (error: unknown) => void }>();

function studio(): Worker | null {
  if (worker !== undefined) return worker;
  if (typeof OffscreenCanvas === "undefined") return (worker = null);
  try {
    worker = new Worker(new URL("./note-worker.ts", import.meta.url), { type: "module" });
  } catch {
    // A page in a frame that may not have one.
    return (worker = null);
  }
  worker.onmessage = ({ data }: MessageEvent<Answered>) => {
    waiting.get(data.turn)?.done(data);
    waiting.delete(data.turn);
  };
  worker.onerror = (event) => {
    worker = null;
    for (const { failed } of waiting.values()) failed(event.message);
    waiting.clear();
  };
  return worker;
}
/** Null where it has to be done in the page. */
async function inWorker(job: Job): Promise<Answered | null> {
  const at = studio();
  if (!at) return null;
  const turn = ++turns;
  try {
    return await new Promise<Answered>((done, failed) => {
      waiting.set(turn, { done, failed });
      at.postMessage({ turn, ...job } satisfies Asked);
    });
  } catch (error) {
    console.warn("The note is drawn in the page, because the worker for it didn't work.", error);
    return null;
  }
}

/** Draws without holding up whatever moves, where the browser can. */
export async function noteDrawn(note: NoteJob): Promise<NotePictures> {
  const answered = await inWorker({ note });
  return answered && "note" in answered ? answered.note : drawNote(note);
}
export async function sharedDrawn(shared: SharedJob): Promise<Blob | null> {
  const answered = await inWorker({ shared });
  if (answered && "shared" in answered) return answered.shared;
  const canvas: Canvas = drawForFriend(shared);
  return new Promise((done) => (canvas as HTMLCanvasElement).toBlob(done, "image/png"));
}

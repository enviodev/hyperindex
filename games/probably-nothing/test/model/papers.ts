import type { Paper } from "./recording-canvas.ts";

// Apart from ./recording-canvas.ts, which reads fonts from the disk: a browser that looks through ./eye.ts has none.

/** Every canvas that remembers what is written on it. */
export const papers = new WeakMap<object, Paper>();
/** What was written on a canvas that `recordsWords` has been given. Null for any other picture. */
export const paperOf = (canvas: unknown): Paper | null => (typeof canvas === "object" && canvas !== null ? (papers.get(canvas) ?? null) : null);

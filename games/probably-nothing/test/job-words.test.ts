import { expect, test } from "vitest";
import type { ChapterId } from "../shared/chapters.ts";
import { JOB_LINES } from "../src/story/job-lines.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { PAGES } from "../src/story/pages.ts";

const words = (text: string) => text.split(/\s+/).length;

test("a job is a slip of 12 words, a note of 15 with the grown-up word on it, and a So of 16", () => {
  const checked = Object.entries(JOB_LINES).map(([id, { slip }]) => {
    const chapter = id.split("-")[0] as ChapterId;
    const { so, word, wordMeans } = PAGES[chapter]!;
    // Nothing hangs on the walls of the last morning, so there it is only in the book.
    const text = RIDE_NOTES[chapter]?.find(({ note: { title } }) => title === word.toUpperCase())?.note.text ?? (id.startsWith("morning-") ? wordMeans : "none ".repeat(16));
    return { id, slip: words(slip.what) <= 12, note: words(text) <= 15, so: so.startsWith("So ") && words(so) <= 16 };
  });
  expect(checked).toEqual(Object.keys(JOB_LINES).map((id) => ({ id, slip: true, note: true, so: true })));
});

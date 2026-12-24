import { expect, test } from "vitest";
import type { ChapterId } from "../shared/chapters.ts";
import { JOB_LINES } from "../src/story/job-lines.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { PAGES } from "../src/story/pages.ts";

const words = (text: string) => text.split(/\s+/).length;

test("a job is a slip of 8 words, a note of 15 with the grown-up word on it, and a So of 16", () => {
  const checked = Object.entries(JOB_LINES).map(([id, { slip }]) => {
    const chapter = id.split("-")[0] as ChapterId;
    const { so, word } = PAGES[chapter]!;
    const note = RIDE_NOTES[chapter].find(({ note }) => note.title === word.toUpperCase());
    return { id, slip: words(slip.what) <= 8, note: words(note?.note.text ?? "none ".repeat(16)) <= 15, so: so.startsWith("So ") && words(so) <= 16 };
  });
  expect(checked).toEqual(Object.keys(JOB_LINES).map((id) => ({ id, slip: true, note: true, so: true })));
});

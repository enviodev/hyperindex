// Whoever reads the answer on a wall has nothing left to find out.
import { expect, test } from "vitest";
import { jobsFor } from "../src/play/jobs/index.ts";
import { RIDE_NOTES } from "../src/story/notes.ts";
import { PAGES } from "../src/story/pages.ts";

test("a note that answers what a task asks hangs after the task", () => {
  const asks = (["halt", "letters"] as const).map((ride) => {
    const job = jobsFor(ride)[0]!();
    const { hall } = RIDE_NOTES[ride].find(({ note }) => note.title === PAGES[ride]!.word.toUpperCase())!;
    return { ride, isAfter: hall > job.claims[1] };
  });
  expect(asks).toEqual([{ ride: "halt", isAfter: true }, { ride: "letters", isAfter: true }]);
});

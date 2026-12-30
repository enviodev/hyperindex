import { expect, test } from "vitest";
import { RIDE_NOTES, ROOM_NOTES } from "../../src/story/notes.ts";
import { changed, enter, type Ledger, MOST_SECONDS, placesOf, readLedger } from "./ledger.ts";
import { spend } from "./spend.ts";
import { openWorld } from "./world.ts";

test("a whole evening is as long as it says in ledger.json, no longer than it may be, and nothing is told twice", async () => {
  const written = readLedger();
  const evening = await spend(await openWorld(), "plain");
  const { ended, errors, twice, seconds } = evening;
  // Whoever has changed a length on purpose writes it down: node scripts/show-seconds.ts --because "why".
  expect({ ended, errors, twice, changed: changed(written.places.plain, placesOf(evening)), isShortEnough: seconds <= MOST_SECONDS || seconds })
    .toEqual({ ended: "good", errors: [], twice: [], changed: [], isShortEnough: true });
});

test("no two notes say the same", () => {
  const texts = [...Object.values(RIDE_NOTES).flat().map(({ note }) => note), ...Object.values(ROOM_NOTES)].map(({ text }) => text);
  expect(texts.filter((text, i) => texts.indexOf(text) !== i)).toEqual([]);
});

test("the ledger takes no more seconds than there are, and near the end only for those that somebody has saved", () => {
  const evening = (seconds: number): Ledger["places"] => ({ plain: { "ride dao": seconds }, curious: {} });
  const refusal = (write: () => unknown): string | null => {
    try {
      return write(), null;
    } catch (error) {
      return (error as Error).message.split(". ")[0]!;
    }
  };
  const today = enter({ places: { plain: {}, curious: {} }, changes: [] }, evening(1220), "today");
  const shorter = enter(today, evening(1210), "a joke is told once");
  expect({
    tooLong: refusal(() => enter(shorter, evening(1231), "a longer joke")),
    unpaid: refusal(() => enter(shorter, evening(1225), "a longer joke")),
    unknownSaver: refusal(() => enter(shorter, evening(1225), "a longer joke", "nobody")),
    paid: enter(shorter, evening(1225), "a longer joke", "a joke is told once").changes.at(-1),
    cheap: enter(shorter, evening(1215), "a short joke").changes.at(-1),
  }).toEqual({
    tooLong: "The evening would take 1231 s, and 1230 are the most",
    unpaid: "This adds 15 s, and the evening is over 1224 s",
    unknownSaver: 'Nobody has saved anything because "nobody"',
    paid: { because: "a longer joke", adds: 15, seconds: 1225, savedBy: "a joke is told once" },
    cheap: { because: "a short joke", adds: 5, seconds: 1215 },
  });
});

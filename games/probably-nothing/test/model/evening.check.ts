import { expect, test } from "vitest";
import { RIDE_NOTES, ROOM_NOTES } from "../../src/story/notes.ts";
import { changed, enter, type Ledger, MOST_SECONDS, placesOf, readLedger } from "./ledger.ts";
import { screenOf, spend } from "./spend.ts";
import { openWorld } from "./world.ts";

test.each(["plain", "plainOnPhone"] as const)("a whole evening (%s) is as long as it says in ledger.json, no longer than it may be, and nothing is told twice", async (who) => {
  const evening = await spend(await openWorld({ size: screenOf(who) }), who);
  const { ended, errors, twice, seconds } = evening;
  // Whoever has changed a length on purpose writes it down: node scripts/show-seconds.ts --because "why".
  expect({ ended, errors, twice, changed: changed(readLedger().places[who], placesOf(evening)), isShortEnough: seconds <= MOST_SECONDS || seconds })
    .toEqual({ ended: "good", errors: [], twice: [], changed: [], isShortEnough: true });
});

test("no two notes say the same", () => {
  const texts = [...Object.values(RIDE_NOTES).flat().map(({ note }) => note), ...Object.values(ROOM_NOTES)].map(({ text }) => text);
  expect(texts.filter((text, i) => texts.indexOf(text) !== i)).toEqual([]);
});

test("the ledger takes no more seconds than there are, and near the end only for those that somebody has saved", () => {
  const evening = (seconds: number, curious = 1800, onPhone = seconds): Pick<Ledger, "places" | "spoken"> => ({ places: { plain: { "ride dao": seconds }, plainOnPhone: { "ride dao": onPhone }, curious: { "ride dao": curious } }, spoken: 560 });
  const refusal = (write: () => unknown): string | null => {
    try {
      return write(), null;
    } catch (error) {
      return (error as Error).message.split(". ")[0]!;
    }
  };
  const today = enter({ places: { plain: {}, plainOnPhone: {}, curious: {} }, spoken: 0, curiousAtFirst: 1800, changes: [] }, evening(1220), "today");
  const shorter = enter(today, evening(1217), "a joke is told once");
  const paid = enter(shorter, evening(1226), "a longer joke", "a joke is told once");
  expect({
    tooLong: refusal(() => enter(shorter, evening(1231), "a longer joke")),
    tooLongOnPhone: refusal(() => enter(shorter, evening(1217, 1800, 1231), "a slower wagon")),
    unpaid: refusal(() => enter(shorter, evening(1225), "a longer joke")),
    unknownSaver: refusal(() => enter(shorter, evening(1225), "a longer joke", "nobody")),
    paid: paid.changes.at(-1),
    paidTwice: refusal(() => enter(paid, evening(1228), "another joke", "a joke is told once")),
    cheap: enter(shorter, evening(1218), "a short joke").changes.at(-1),
    // A little more each time is refused once it has come to 90 s.
    tooMuchToTouch: refusal(() => enter(enter(today, evening(1220, 1889), "a toy"), evening(1220, 1891), "another toy")),
  }).toEqual({
    tooLong: "The evening would take 1231 s, and 1230 are the most",
    tooLongOnPhone: "On a phone the evening would take 1231 s, and 1230 are the most",
    unpaid: "This adds 8 s, and the evening is over 1224 s",
    unknownSaver: 'Nobody has saved anything because "nobody"',
    paid: { because: "a longer joke", adds: 9, seconds: 1226, savedBy: "a joke is told once" },
    paidTwice: 'This needs 2 s, and of those saved because "a joke is told once" 1 are left',
    cheap: { because: "a short joke", adds: 1, seconds: 1218 },
    tooMuchToTouch: "Whoever is curious would take 1891 s, and 1890 are the most",
  });
});

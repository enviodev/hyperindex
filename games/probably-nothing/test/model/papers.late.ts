// Every word that is written in a whole evening: in the room, on all rides and at their ends, whether anybody sees it or not.
import { expect, test } from "vitest";
import { type Lettering, readers } from "./recording-canvas.ts";
import { spend } from "./spend.ts";
import { SPARE } from "./texts.ts";
import { openWorld } from "./world.ts";

/** Off their paper already, and who can mend it. */
const OFF_THE_PAPER: readonly { says: RegExp; file: string; because: string }[] = [
  { says: /^A MILLION (YAMS|AND \d+)$/, file: "src/play/machines/yam-button.ts", because: "It ends 1.9% of its width before the edge." },
  { says: /^YOURS$/, file: "src/play/machines/helpful-robot.ts", because: "It ends 1% of its width before the edge." },
  { says: /^HELPLINE$/, file: "src/world/cue-card.ts", because: "It is as wide as the plate." },
  { says: /^\d+\. YOU\. \d+\. YOU\.$/, file: "src/cabin/dark-list.ts", because: "A list on paper that has been crumpled to a ball: it goes round, and nobody has to read it." },
  { says: /^\d{1,3}(,\d{3})+$/, file: "src/together/postcard.ts", because: "A postmark goes over the edge of its stamp, as they do." },
  { says: /^[369]$/, file: "src/cabin/furniture.ts", because: "The numbers of the clock are on plates as high as they are, in the colour of its face." },
  { says: /^\$$/, file: "src/ride/sights/halt-shop.ts", because: "A sign on a tiny bill, higher than the bill. Nobody has to read it." },
];
test("in a whole evening no word leaves its paper", async () => {
  const over = new Set<string>();
  const reader = ({ text, room }: Lettering) => void (room < SPARE && !OFF_THE_PAPER.some(({ says }) => says.test(text)) && over.add(`${text}: ${room.toFixed(3)}`));
  readers.add(reader);
  try {
    await spend(await openWorld(), "plain");
  } finally {
    readers.delete(reader);
  }
  expect([...over]).toEqual([]);
});

import type { Line } from "./script.ts";

// Apart from the rest of the story, because the machine on a page by itself says them too: src/machine/machine-page.ts.

export const KITTIES_WRONG: Record<string, Line> = {
  "0.0": ["gm9", "{answer}. That's them being put up for sale. But where were they all coming from?"],
  "0.1": ["gm9", "{answer}. That's sales. One or two went for the price of a house. But who's making them?"],
  "1.0": ["gm9", "{answer}. That's them changing homes. Go back to the very beginning of a cat."],
  "1.2": ["gm9", "{answer}. That's pregnancies. Close. Disturbingly close. Wait a bit."],
  measure: ["gm9", "{answer} different owners. We don't judge. But the door wants the cats. Just count."],
};

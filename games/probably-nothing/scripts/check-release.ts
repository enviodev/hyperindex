/** Before the game goes public: what to look at once by hand. */
import { inOneLine, LINKS } from "../src/cards/words.ts";
import { type WareId, WARES } from "../src/ride/street-shops.ts";
import { BEFORE_RELEASE, BEFORE_RELEASE_FOR_WARES } from "../src/toys/before-release.ts";
import { MASKS, type PlaythingId } from "../src/toys/masks.ts";
import type { Plaything } from "../src/toys/plaything.ts";
import { TOYS } from "../src/toys/toys.ts";

// Some masks lie about as toys, too.
const toysAndMasks = new Map<string, Plaything>([...TOYS, ...MASKS].map((plaything) => [plaything.id, plaything]));
const shown = [...toysAndMasks.values(), ...WARES].filter(({ isOn }) => isOn);

console.log("Press each of these once. A website can be sold and an account can be taken over:\n");
const visited = new Set(shown.flatMap(({ nod }) => (nod.kind === "company" ? [nod.official] : [])));
for (const { name, website, account } of visited) console.log(`  ${name.padEnd(24)} ${website.padEnd(34)} ${account ? `https://x.com/${account.slice(1)}` : "(names no account)"}`);

console.log("\nThe cards also lead to these. Each should still say what its card says:\n");
for (const { learnMore, picture } of Object.values(LINKS)) if (learnMore) console.log(`  ${inOneLine(picture.title).padEnd(34)} ${learnMore.url}`);

console.log("\nEverything is our own drawing. If somebody changed one, look at it again:\n");
for (const plaything of shown) {
  const { id, name } = plaything;
  const { keepClearOf, caution } = (toysAndMasks.get(id) === plaything ? BEFORE_RELEASE[id as PlaythingId] : BEFORE_RELEASE_FOR_WARES[id as WareId]) ?? {};
  if (keepClearOf || caution) console.log(`  ${id.padEnd(10)} ${name}`);
  if (keepClearOf) console.log(`  ${"".padEnd(10)} Keep clear of: ${keepClearOf}`);
  if (caution) console.log(`  ${"".padEnd(10)} ${caution}`);
}

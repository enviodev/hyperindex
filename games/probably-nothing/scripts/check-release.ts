/** Before the game goes public: lists every toy, mask and load of the other train that is shown and still waits for a yes, and exits with 1 if there is one. */
import { type LoadId, LOADS } from "../src/ride/other-train-loads.ts";
import { BEFORE_ASKING, BEFORE_ASKING_FOR_LOADS } from "../src/toys/before-asking.ts";
import { MASKS, type PlaythingId } from "../src/toys/masks.ts";
import { type Plaything, waitsForYes } from "../src/toys/plaything.ts";
import { TOYS } from "../src/toys/toys.ts";

// Some masks lie about as toys, too.
const toysAndMasks = new Map<string, Plaything>([...TOYS, ...MASKS].map((plaything) => [plaything.id, plaything]));
const shown = [...toysAndMasks.values(), ...LOADS].filter(({ isOn }) => isOn);
const waiting = shown.filter(waitsForYes);

console.log("Press each of these once. A website can be sold and an account can be taken over:\n");
const visited = new Set(shown.flatMap(({ nod }) => (nod.kind === "company" ? [nod.official] : [])));
for (const { name, website, account } of visited) console.log(`  ${name.padEnd(24)} ${website.padEnd(34)} ${account ? `https://x.com/${account.slice(1)}` : "(names no account)"}`);

if (waiting.length === 0) console.log("\nEvery toy, mask and load that is shown may be shown.");
else {
  console.error(`\n${waiting.length} of ${shown.length} toys, masks and loads still wait for a yes. Don't publish the game with them:\n`);
  for (const plaything of waiting) {
    const { id, name, nod } = plaything;
    console.error(`  ${id.padEnd(10)} ${name}: ask ${nod.kind === "company" ? nod.official.name : nod.to}`);
    const { keepClearOf, caution = nod.caution } = (toysAndMasks.get(id) === plaything ? BEFORE_ASKING[id as PlaythingId] : BEFORE_ASKING_FOR_LOADS[id as LoadId]) ?? {};
    if (keepClearOf) console.error(`  ${"".padEnd(10)} Must not look like: ${keepClearOf}`);
    if (caution) console.error(`  ${"".padEnd(10)} ${caution}`);
  }
  console.error("\nIn src/toys/toys.ts, src/toys/masks.ts or src/ride/other-train-loads.ts, write who said yes and when into nod.yes, or set isOn to false. The sock's other story names nobody: SOCK_STANDS_IN.");
  process.exitCode = 1;
}

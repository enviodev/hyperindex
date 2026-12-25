/** Before the game goes public: what to look at once by hand. Exits with 1 while a living person is named who hasn't said yes. */
import { type LoadId, LOADS } from "../src/ride/other-train-loads.ts";
import { BEFORE_RELEASE, BEFORE_RELEASE_FOR_LOADS } from "../src/toys/before-release.ts";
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

console.log("\nEverything is our own drawing. If somebody changed one, look at it again:\n");
for (const plaything of shown) {
  const { id, name } = plaything;
  const { keepClearOf, caution } = (toysAndMasks.get(id) === plaything ? BEFORE_RELEASE[id as PlaythingId] : BEFORE_RELEASE_FOR_LOADS[id as LoadId]) ?? {};
  if (keepClearOf || caution) console.log(`  ${id.padEnd(10)} ${name}`);
  if (keepClearOf) console.log(`  ${"".padEnd(10)} Keep clear of: ${keepClearOf}`);
  if (caution) console.log(`  ${"".padEnd(10)} ${caution}`);
}

console.log("\nThe cards of these say that they use Envio. Ask each whether that is still so:\n");
for (const { name } of LOADS.filter(({ isOn, usesEnvio }) => isOn && usesEnvio)) console.log(`  ${name}`);

if (waiting.length > 0) {
  console.error("\nThese name a living person who hasn't said yes:\n");
  for (const { id, name, nod } of waiting) if (nod.kind !== "company") console.error(`  ${id.padEnd(10)} ${name}: ask ${nod.to}`);
  console.error("\nIn src/toys/toys.ts, write who said yes and when into nod.yes, or show the sock's other story, which names nobody: SOCK_STANDS_IN.");
  process.exitCode = 1;
}

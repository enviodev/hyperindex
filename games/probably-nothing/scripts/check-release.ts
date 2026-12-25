/** Before the game goes public: lists every toy that is shown and still waits for a yes, and exits with 1 if there is one. */
import { TOYS, waitsForYes } from "../src/toys/toys.ts";

const waiting = TOYS.filter(waitsForYes);
if (waiting.length === 0) console.log("Every toy that is shown may be shown.");
else {
  console.error(`${waiting.length} of ${TOYS.length} toys still wait for a yes. Don't publish the game with them:\n`);
  for (const { id, name, nod } of waiting) console.error(`  ${id.padEnd(8)} ${name}: ask ${nod.to}`);
  console.error("\nIn src/toys/toys.ts, write who said yes and when into nod.yes, or set isOn to false. The sock's other story names no person: SOCK_STANDS_IN.");
  process.exitCode = 1;
}

// Records what HyperSync answers to the small machines, into tapes/, so that a copy of the game with
// Postgres and no token runs them for real. Needs a token and Postgres. Names of runs record only those.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chapterById, specFor } from "../shared/chapters.ts";
import { Forge } from "../server/forge.ts";
import { TAPE_LABEL, tapeFolder } from "../server/tapes.ts";
import { recordRun } from "./recorder.ts";

/** Big machines split their questions differently each time, and then ask for what isn't on the tape. */
const SMALL = ["weekend", "locks", "dao", "jpegs"] as const;
const REPLAYS = 6;
const MOST_ROUNDS = 5;

const only = new Set(process.argv.slice(2));
const forge = new Forge();
if (!(await forge.connect())) throw new Error("Postgres isn't reachable. Set ENVIO_PG_HOST and ENVIO_PG_PORT.");
for (const id of SMALL) {
  const chapter = chapterById(id)!;
  for (const withPiece of [false, true]) {
    const spec = specFor(chapter, chapter.question!.answer, undefined, withPiece);
    if (only.size > 0 && !only.has(spec.id)) continue;
    const folder = tapeFolder(spec.id);
    rmSync(folder, { recursive: true, force: true });
    let isComplete = false;
    // A machine doesn't always split its questions the same way, so its tape may need the answers of a few runs.
    for (let round = 1; round <= MOST_ROUNDS && !isComplete; round++) {
      const answer = (await recordRun(forge, spec, 0, { recordTo: folder })).frames.at(-1)![3];
      writeFileSync(join(folder, TAPE_LABEL), JSON.stringify({ recordedAt: new Date().toISOString() }));
      isComplete = true;
      for (let replay = 1; replay <= REPLAYS && isComplete; replay++) {
        const again = await recordRun(forge, spec, 0, { feed: "tape" }).catch(() => null);
        isComplete = again?.frames.at(-1)![3] === answer;
      }
    }
    if (isComplete) continue;
    rmSync(folder, { recursive: true });
    console.warn(`${spec.id} never plays back the same, so it has no tape.`);
  }
}
forge.stopAll();
process.exit(0);

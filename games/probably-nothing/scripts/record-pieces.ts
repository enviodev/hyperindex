// Records every machine with its piece clicked in, and the toy chain changing its mind, into
// public/data. Needs ENVIO_API_TOKEN and Postgres. Names of pieces, or `reorg`, record only those,
// and `new-choirs` the look-ups that have none yet.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CHAPTERS, specFor } from "../shared/chapters.ts";
import { PIECES } from "../shared/pieces.ts";
import { researchSpec } from "../shared/presets.ts";
import type { RecordedReorg, RecordedRun } from "../shared/recording.ts";
import { Forge } from "../server/forge.ts";
import { chainHeight } from "../server/hypersync.ts";
import { recordRun } from "./recorder.ts";

const FILE = "public/data/pieces.json";
const FOLLOW_HEAD_MILLISECONDS = 90_000;
const only = new Set(process.argv.slice(2));
const wants = (name: string) => only.size === 0 || only.has(name);
const forge = new Forge();
if (!(await forge.connect())) throw new Error("Postgres isn't reachable. Set ENVIO_PG_HOST and ENVIO_PG_PORT.");

const runs: Record<string, RecordedRun> = only.size > 0 && existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const save = () => writeFileSync(FILE, JSON.stringify(runs));

for (const chapter of CHAPTERS) {
  if (!chapter.question || !wants(PIECES[chapter.id]!.id)) continue;
  const spec = specFor(chapter, chapter.question.answer, await chainHeight(chapter.question.chainId), true);
  runs[spec.id] = await recordRun(forge, spec, FOLLOW_HEAD_MILLISECONDS);
  save();
}
if (wants("choir") || only.has("new-choirs")) {
  for (const found of JSON.parse(readFileSync("public/data/research.json", "utf8"))) {
    for (const event of found.events.keys()) {
      const spec = researchSpec(found, event, true);
      if (!wants("choir") && runs[spec.id]) continue;
      runs[spec.id] = await recordRun(forge, spec, FOLLOW_HEAD_MILLISECONDS);
      save();
    }
  }
}
if (wants("reorg")) {
  const started = Date.now();
  const recording: RecordedReorg = { recordedAt: new Date().toISOString(), events: [] };
  const { finished } = await forge.reorg((event) => recording.events.push([Date.now() - started, event]));
  await finished;
  writeFileSync("public/data/reorg.json", JSON.stringify(recording));
  console.log("reorg", recording.events.map(([, event]) => (event.kind === "brick" ? event.n : `topple to ${event.to}`)).join(" "));
}
forge.stopAll();
process.exit(0);

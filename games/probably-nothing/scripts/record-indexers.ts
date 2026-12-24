// Runs every indexer a player could build in the Forge and records how each run went, so the game
// can replay real runs where it has no server. Needs ENVIO_API_TOKEN and Postgres.
// Names of runs, such as `blobs-020`, record only those again, and `dyor` looks up and records the
// presets that have no recording yet.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CHAPTERS, specFor } from "../shared/chapters.ts";
import type { RecordedRun } from "../shared/recording.ts";
import type { IndexerSpec } from "../shared/types.ts";
import { Forge } from "../server/forge.ts";
import { research, type Research } from "../server/dyor.ts";
import { chainHeight } from "../server/hypersync.ts";
import { MORE_PRESETS, PRESETS, researchSpec } from "../shared/presets.ts";
import { recordRun } from "./recorder.ts";

const FOLLOW_HEAD_MILLISECONDS = 150_000;
const forge = new Forge();
if (!(await forge.connect())) throw new Error("Postgres isn't reachable. Set ENVIO_PG_HOST and ENVIO_PG_PORT.");

const FILE = "public/data/indexers.json";
const only = new Set(process.argv.slice(2));
const runs: Record<string, RecordedRun> = only.size > 0 && existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};

async function record(spec: IndexerSpec): Promise<void> {
  runs[spec.id] = await recordRun(forge, spec, FOLLOW_HEAD_MILLISECONDS);
  writeFileSync(FILE, JSON.stringify(runs));
}

for (const chapter of CHAPTERS) {
  const { question } = chapter;
  if (!question) continue;
  const isWanted = (id: string) => only.size === 0 || only.has(id);
  for (const [contract, option] of question.contracts.entries()) {
    for (const event of option.events.keys()) {
      for (const measure of question.measures.keys()) {
        const spec = specFor(chapter, { contract, event, measure }, await chainHeight(question.chainId));
        if (isWanted(spec.id)) await record(spec);
      }
    }
  }
}

const RESEARCH_FILE = "public/data/research.json";
const known: Research[] = existsSync(RESEARCH_FILE) ? JSON.parse(readFileSync(RESEARCH_FILE, "utf8")) : [];
const found: Research[] = [];
for (const preset of [...PRESETS, ...MORE_PRESETS]) {
  const before = known.find(({ chainId, address }) => chainId === preset.chainId && address === preset.address);
  const looksAgain = only.size === 0 || (only.has("dyor") && !before);
  if (before || looksAgain) found.push(looksAgain ? await research(preset.chainId, preset.address) : before!);
}
writeFileSync(RESEARCH_FILE, JSON.stringify(found));
for (const one of found) {
  for (const event of one.events.keys()) {
    const spec = researchSpec(one, event);
    if (only.size === 0 || only.has(spec.id) || (only.has("dyor") && !runs[spec.id])) await record(spec);
  }
}
forge.stopAll();
process.exit(0);

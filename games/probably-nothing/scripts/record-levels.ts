// Records every chapter's blocks into public/data, for playing without a token.
// Names of chapters record only those.
import { mkdirSync, writeFileSync } from "node:fs";
import { CHAPTERS, rangeOf } from "../shared/chapters.ts";
import { chainHeight, readBlocks } from "../server/hypersync.ts";
import { buildLevel } from "../server/level.ts";

mkdirSync("public/data", { recursive: true });
const only = new Set(process.argv.slice(2));
for (const chapter of CHAPTERS) {
  if (only.size > 0 && !only.has(chapter.id)) continue;
  const from = chapter.id === "head" ? (await chainHeight(chapter.chainId)) - rangeOf(chapter) - 8 : chapter.fromBlock;
  const range = await readBlocks(chapter.chainId, from, from + rangeOf(chapter));
  const level = buildLevel(range, { chapter: chapter.id, chainId: chapter.chainId, chainName: chapter.chainId === 1 ? "Ethereum" : "Base", source: "recorded", boxes: chapter.boxes });
  const json = JSON.stringify(level);
  writeFileSync(`public/data/level-${chapter.id}.json`, json);
  const fees = level.blocks.map((block) => block.baseFee);
  console.log(
    chapter.id.padEnd(8), `${level.blocks.length} blocks`, `${level.transactions} txs`, `${level.logs} logs`,
    `${level.milliseconds}ms`, `${Math.round(json.length / 1024)}KB`, `fee ${Math.min(...fees)}–${Math.max(...fees)}`, "whale", level.whale?.ether ?? "none",
  );
}

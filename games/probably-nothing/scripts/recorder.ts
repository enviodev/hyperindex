// Runs an indexer and writes down how it went.
import type { Forge } from "../server/forge.ts";
import { gate } from "../server/gate.ts";
import type { RecordedRun } from "../shared/recording.ts";
import type { IndexerSpec } from "../shared/types.ts";

const SAMPLE_MILLISECONDS = 200;
const GIVE_UP_MILLISECONDS = 600_000;
const MOST_ROW_SETS = 10;

/** The first, the last, and some between. */
function thinned<T>(all: T[], most: number): T[] {
  if (all.length <= most) return all;
  return Array.from({ length: most }, (_, i) => all[Math.round((i * (all.length - 1)) / (most - 1))]!);
}

/** A run that has to wait for its marbles would look slower than it is. */
async function waitForMarbles(): Promise<void> {
  while (gate.access.marbles.left < gate.access.marbles.of * 0.8) await new Promise((done) => setTimeout(done, 1000));
}

export async function recordRun(forge: Forge, spec: IndexerSpec, followHeadMilliseconds: number, options: Parameters<Forge["deploy"]>[1] = {}): Promise<RecordedRun> {
  if (options.feed !== "tape") await waitForMarbles();
  await forge.deploy(spec, options);
  const frames: RecordedRun["frames"] = [];
  const chains: NonNullable<RecordedRun["chains"]> = [];
  const rows: NonNullable<RecordedRun["rows"]> = [];
  const deliveries: NonNullable<RecordedRun["deliveries"]> = [];
  forge.onDelivery(spec.id, (delivery) => deliveries.push(delivery));
  let progress = forge.progress(spec.id)!;
  const giveUpAt = Date.now() + (spec.endBlock === undefined ? followHeadMilliseconds : GIVE_UP_MILLISECONDS);
  while (Date.now() < giveUpAt) {
    await new Promise((done) => setTimeout(done, SAMPLE_MILLISECONDS));
    progress = forge.progress(spec.id)!;
    const last = frames.at(-1);
    if (!last || last[1] !== progress.events || last[4] !== progress.status || last[2] !== progress.block) {
      frames.push([progress.elapsed, progress.events, progress.block, progress.answer, progress.status]);
      chains.push(progress.chains);
    }
    if (progress.rows?.length && progress.rows !== rows.at(-1)?.[1]) rows.push([progress.elapsed, progress.rows, progress.fact ?? null]);
    if (progress.status === "done" || progress.status === "failed") break;
  }
  if (progress.status === "failed") throw new Error(`${spec.id} failed: ${progress.log.join("\n")}`);
  if (spec.endBlock !== undefined && progress.status !== "done") throw new Error(`${spec.id} didn't finish.`);
  forge.stop(spec.id);
  console.log(spec.id, spec.event.split("(")[0], spec.measure.kind, `${progress.elapsed}ms`, `${progress.events} events`, "=", progress.answer);
  return {
    recordedAt: new Date().toISOString(),
    startBlock: progress.startBlock,
    endBlock: progress.endBlock,
    log: progress.log,
    ...(progress.stoppedEarly ? { stoppedEarly: true as const } : {}),
    frames,
    ...(chains.some((each) => each.length > 1) ? { chains } : {}),
    ...(rows.length > 0 ? { rows: thinned(rows, MOST_ROW_SETS) } : {}),
    ...(deliveries.length > 0 ? { deliveries } : {}),
  };
}

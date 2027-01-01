import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** A directory in which each file writes down what it has used. */
    usedIn: string;
  }
}
/** Whoever waits for longer than so many seconds stops running them. That is on a machine with four cores and nothing else to do: three workers, which wait for the last of them for a tenth of it. */
const WAITS_FOR = 420, WORKERS = 3, AT_WORK = 0.9;
/** Seconds of a processor that all checks may use together. Seconds on the clock would say how busy the machine is with somebody else's work. */
export const MOST = Math.round(WAITS_FOR * WORKERS * AT_WORK);
/** The dearest files, for whoever has to cut. */
const NAMED = 8;

export const secondsUsed = ({ user, system } = process.cpuUsage()): number => (user + system) / 1e6;
const sumOf = (files: Readonly<Record<string, number>>): number => Math.round(Object.values(files).reduce((sum, used) => sum + used, 0));
const dearest = (files: Readonly<Record<string, number>>): string => Object.entries(files).sort(([, one], [, other]) => other - one).slice(0, NAMED).map(([file, used]) => `${file} ${Math.round(used)} s`).join(", ");
/** What is wrong with what each file has used, or null. */
export const tooSlow = (files: Readonly<Record<string, number>>): string | null =>
  sumOf(files) <= MOST ? null : `The checks used ${sumOf(files)} s of a processor, and ${MOST} are the most. Give the dearest of them a name that ends in .late.ts, or let two share what they play. The dearest are ${dearest(files)}.`;

/** Fails the run as a whole: no single check notices that there are too many of them. */
export default function begin({ provide }: TestProject): () => void {
  const directory = mkdtempSync(join(tmpdir(), "checks-used-"));
  provide("usedIn", directory);
  return () => {
    const files = { ...Object.fromEntries(readdirSync(directory).map((file) => [file, Number(readFileSync(join(directory, file), "utf8"))])), "vitest itself": secondsUsed() };
    rmSync(directory, { recursive: true });
    const wrong = tooSlow(files);
    if (wrong) throw new Error(wrong);
    console.log(`The checks used ${sumOf(files)} s of a processor, of ${MOST}. The dearest are ${dearest(files)}.`);
  };
}

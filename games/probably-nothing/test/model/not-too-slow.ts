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
/**
 * Seconds of a processor that all checks may use together: seven minutes of two workers. Whoever waits for longer stops running them. Seconds on the
 * clock would say how busy the machine is with somebody else's work.
 */
export const MOST = 2 * 420;
/** The dearest files, for whoever has to cut. */
const NAMED = 5;

export const secondsUsed = ({ user, system } = process.cpuUsage()): number => (user + system) / 1e6;
/** What is wrong with what each file has used, or null. */
export function tooSlow(files: Readonly<Record<string, number>>): string | null {
  const seconds = Math.round(Object.values(files).reduce((sum, used) => sum + used, 0));
  if (seconds <= MOST) return null;
  const dearest = Object.entries(files).sort(([, one], [, other]) => other - one).slice(0, NAMED).map(([file, used]) => `${file} ${Math.round(used)} s`);
  return `The checks used ${seconds} s of a processor, and ${MOST} are the most. Give the dearest of them a name that ends in .late.ts, or let two share what they play. The dearest are ${dearest.join(", ")}.`;
}

/** Fails the run as a whole: no single check notices that there are too many of them. */
export default function begin({ provide }: TestProject): () => void {
  const directory = mkdtempSync(join(tmpdir(), "checks-used-"));
  provide("usedIn", directory);
  return () => {
    const files = Object.fromEntries(readdirSync(directory).map((file) => [file, Number(readFileSync(join(directory, file), "utf8"))]));
    rmSync(directory, { recursive: true });
    const wrong = tooSlow({ ...files, "vitest itself": secondsUsed() });
    if (wrong) throw new Error(wrong);
    console.log(`The checks used ${Math.round(Object.values(files).reduce((sum, used) => sum + used, secondsUsed()))} s of a processor, of ${MOST}.`);
  };
}

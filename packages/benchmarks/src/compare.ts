// Compares two builds of the envio package on every case. See README.md.

import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { cases } from "./cases.ts";
import { judge } from "./gate.ts";
import { CaseRunner, type EnvioPackage } from "./indexerRun.ts";
import { hasRecordedLogs, isRecorded } from "./recordedLogs.ts";
import { reportOf, type CaseResult } from "./report.ts";

const { values: options } = parseArgs({
  options: {
    baseline: { type: "string" },
    candidate: { type: "string" },
    /// Names, with commas between them. All without it.
    cases: { type: "string" },
    rounds: { type: "string", default: "3" },
    /// Doing more work doesn't fail the comparison. Storing other rows does.
    "accept-more-work": { type: "boolean", default: false },
    /// A file to append the report to.
    "report-to": { type: "string" },
  },
});

const usage = "Usage: pnpm compare --baseline DIRECTORY --candidate DIRECTORY [--cases NAME,NAME] [--rounds 3] [--accept-more-work] [--report-to FILE]";
const stopWith = (message: string): never => {
  console.error(message);
  process.exit(2);
};
if (options.baseline === undefined || options.candidate === undefined) stopWith(usage);
const names = options.cases?.split(",") ?? cases.map(({ name }) => name);
const unknown = names.filter((name) => !cases.some((it) => it.name === name));
if (unknown.length > 0) stopWith(`There is no case ${unknown.join(", ")}. The cases are ${cases.map(({ name }) => name).join(", ")}.`);

const packages: EnvioPackage[] = [
  { name: "baseline", directory: resolve(options.baseline!) },
  { name: "candidate", directory: resolve(options.candidate!) },
];

let runner: CaseRunner | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    runner?.stop();
    process.exit(130);
  });
}

const results: CaseResult[] = [];
for (const benchmark of cases.filter(({ name }) => names.includes(name))) {
  const { name, chain } = benchmark;
  if (isRecorded(chain) && !hasRecordedLogs(chain)) {
    results.push({ name, outcome: "leftOut" });
    continue;
  }
  const startedAt = performance.now();
  const rounds = { baseline: [], candidate: [] } as Extract<CaseResult, { outcome: "compared" }>["rounds"];
  try {
    runner = await CaseRunner.start(benchmark);
    for (let round = 0; round < Number(options.rounds); round++) {
      // Each goes first in turn, so neither always runs on what the other left.
      for (const envio of round % 2 === 0 ? packages : packages.toReversed()) {
        rounds[envio.name].push(await runner.measure(envio));
      }
    }
    results.push({ name, outcome: "compared", rounds, verdict: judge(rounds) });
  } catch (error) {
    results.push({ name, outcome: "failed", message: (error as Error).message });
  } finally {
    runner?.stop();
    runner = undefined;
  }
  console.log(`${name} took ${((performance.now() - startedAt) / 1000).toFixed(0)} s`);
}

const { text, isPassed } = reportOf(results, { acceptsMoreWork: options["accept-more-work"] });
console.log(`\n${text}`);
if (options["report-to"] !== undefined) appendFileSync(options["report-to"], `${text}\n`);
process.exit(isPassed ? 0 : 1);

// What a comparison found, as Markdown.

import { cases } from "./cases.ts";
import { growth, median, percent, type Rounds, type Verdict } from "./gate.ts";

export type CaseResult = { name: string } & (
  | { outcome: "compared"; rounds: Rounds; verdict: Verdict }
  | { outcome: "failed"; message: string }
  /// Its recorded logs weren't fetched.
  | { outcome: "leftOut" }
);

const list = (title: string, entries: string[]) => (entries.length === 0 ? [] : ["", title, "", ...entries.map((entry) => `- ${entry}`)]);

export const reportOf = (results: CaseResult[], { acceptsMoreWork }: { acceptsMoreWork: boolean }) => {
  const compared = results.filter((result) => result.outcome === "compared");
  const failed = results.filter((result) => result.outcome === "failed");
  const leftOut = results.filter((result) => result.outcome === "leftOut");
  const differing = compared.flatMap(({ name, verdict }) => verdict.differingTables.map((table) => `**${name}** ${table}`));
  const grown = compared.flatMap(({ name, verdict }) => verdict.grownCounts.map((count) => `**${name}** ${count}`));

  const rowOf = ({ name, rounds }: (typeof compared)[number]) => {
    const { baseline, candidate } = rounds;
    const count = (metric: "handlerRuns" | "lookupsInStorage" | "rowsFromStorage") =>
      `${median(baseline, metric).toFixed(2)} → ${median(candidate, metric).toFixed(2)}`;
    const cells = [
      name,
      count("handlerRuns"),
      count("lookupsInStorage"),
      count("rowsFromStorage"),
      `${median(candidate, "microseconds").toFixed(1)} µs (${percent(growth(rounds, "microseconds"))})`,
      `${median(candidate, "cpuMicroseconds").toFixed(1)} µs (${percent(growth(rounds, "cpuMicroseconds"))})`,
      `${median(candidate, "peakMegabytes").toFixed(0)} MB (${percent(growth(rounds, "peakMegabytes"))})`,
    ];
    return `| ${cells.join(" | ")} |`;
  };

  const isPassed = differing.length === 0 && failed.length === 0 && (grown.length === 0 || acceptsMoreWork);
  const text = [
    `### Benchmarks ${isPassed ? "passed" : "failed"}`,
    ...list("Stores other rows than the baseline:", differing),
    ...list("Did not finish:", failed.map(({ name, message }) => `**${name}** ${message.replaceAll("\n", "\n  ")}`)),
    ...list(
      acceptsMoreWork
        ? "Does more work than the baseline, which was accepted:"
        : "Does more work than the baseline. If that is the price of something better, add the label `benchmark-change-accepted` to the pull request and run this job again:",
      grown,
    ),
    ...list("Left out, because their logs need `ENVIO_API_TOKEN` to be fetched:", leftOut.map(({ name }) => name)),
    "",
    "Per event, baseline → candidate. The first three columns can fail the comparison. Time, CPU and memory are the candidate's, and differ by 10% and more between runs of the same code.",
    "",
    "| Case | Handler runs | Lookups in storage | Rows from storage | Time | CPU | Peak memory |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...compared.map(rowOf),
    ...list("What each case guards:", cases.filter(({ name }) => compared.some((it) => it.name === name)).map(({ name, guards }) => `**${name}**: ${guards}`)),
  ].join("\n");
  return { text, isPassed };
};

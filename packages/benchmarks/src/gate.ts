// Whether a candidate does more work than the baseline, or stores other rows.

import type { Measurement } from "./indexerRun.ts";

type Metric = Exclude<keyof Measurement, "checksumOfTables">;

/// Counts hardly differ between two runs of the same code, unlike time, CPU and memory. So only
/// they are held against a candidate.
export const countedMetrics: Partial<Record<Metric, string>> = {
  handlerRuns: "handler runs",
  lookupsInStorage: "lookups in storage",
  rowsFromStorage: "rows from storage",
};

const allowedGrowth = 0.1;
/// Per event. Otherwise a single row would be too much where the baseline reads none.
const alwaysAllowed = 0.01;

export type Rounds = { baseline: Measurement[]; candidate: Measurement[] };

export type Verdict = {
  /// Never acceptable.
  differingTables: string[];
  /// May be the price of something else.
  grownCounts: string[];
};

export const median = (rounds: Measurement[], metric: Metric): number => {
  const sorted = rounds.map((round) => round[metric]).sort((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return (sorted[Math.floor(middle)]! + sorted[Math.ceil(middle)]!) / 2;
};

export const growth = ({ baseline, candidate }: Rounds, metric: Metric): number =>
  median(candidate, metric) / median(baseline, metric) - 1;

export const percent = (share: number) => {
  const rounded = Math.round(share * 100);
  return `${rounded < 0 ? "−" : "+"}${Math.abs(rounded)}%`;
};

export const judge = (rounds: Rounds): Verdict => {
  const { baseline, candidate } = rounds;
  const all = [...baseline, ...candidate];
  const tables = Object.keys(all[0]!.checksumOfTables);
  const differs = (table: string) => new Set(all.map(({ checksumOfTables }) => checksumOfTables[table])).size > 1;
  const describe = (table: string) => {
    const of = (runs: Measurement[]) => [...new Set(runs.map(({ checksumOfTables }) => checksumOfTables[table]))].join(" or ");
    return `${table}: ${of(baseline)} on the baseline, ${of(candidate)} on the candidate`;
  };
  return {
    differingTables: tables.filter(differs).map(describe),
    grownCounts: (Object.entries(countedMetrics) as [Metric, string][]).flatMap(([metric, name]) => {
      const [before, after] = [median(baseline, metric), median(candidate, metric)];
      return after > before * (1 + allowedGrowth) + alwaysAllowed
        ? [`${name} per event: ${before.toFixed(2)} on the baseline, ${after.toFixed(2)} on the candidate`]
        : [];
    }),
  };
};

import { deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { judge } from "../src/gate.ts";
import type { Measurement } from "../src/indexerRun.ts";
import { reportOf, type CaseResult } from "../src/report.ts";

const round = (other: Partial<Measurement> = {}): Measurement => ({
  handlerRuns: 2,
  lookupsInStorage: 1,
  rowsFromStorage: 0,
  microseconds: 10,
  cpuMicroseconds: 20,
  peakMegabytes: 400,
  checksumOfTables: { Account: "1 rows, 5" },
  ...other,
});
const judged = (...candidate: Partial<Measurement>[]) =>
  judge({ baseline: [round(), round(), round()], candidate: candidate.map(round) });

test("a candidate is held to the rows it stores and the median of what it counts", () => {
  deepEqual(
    {
      sameWork: judged({}, {}, {}),
      withinAllowance: judged({ handlerRuns: 2.2, rowsFromStorage: 0.01 }),
      oneOddRound: judged({}, { handlerRuns: 9 }, {}),
      moreRuns: judged({ handlerRuns: 2.5 }, { handlerRuns: 2.4 }, {}),
      rowsWhereNoneWereRead: judged({ rowsFromStorage: 0.02 }),
      lessWork: judged({ handlerRuns: 1, lookupsInStorage: 0 }),
      slower: judged({ microseconds: 100, cpuMicroseconds: 200, peakMegabytes: 4_000 }),
      otherRowsOnce: judged({}, { checksumOfTables: { Account: "1 rows, 6" } }, {}),
    },
    {
      sameWork: { differingTables: [], grownCounts: [] },
      withinAllowance: { differingTables: [], grownCounts: [] },
      oneOddRound: { differingTables: [], grownCounts: [] },
      moreRuns: { differingTables: [], grownCounts: ["handler runs per event: 2.00 on the baseline, 2.40 on the candidate"] },
      rowsWhereNoneWereRead: {
        differingTables: [],
        grownCounts: ["rows from storage per event: 0.00 on the baseline, 0.02 on the candidate"],
      },
      lessWork: { differingTables: [], grownCounts: [] },
      slower: { differingTables: [], grownCounts: [] },
      otherRowsOnce: {
        differingTables: ["Account: 1 rows, 5 on the baseline, 1 rows, 5 or 1 rows, 6 on the candidate"],
        grownCounts: [],
      },
    },
  );
});

test("more work can be accepted, other rows and runs that don't finish can't", () => {
  const compared = (candidate: Partial<Measurement>): CaseResult => {
    const rounds = { baseline: [round()], candidate: [round(candidate)] };
    return { name: "factory", outcome: "compared", rounds, verdict: judge(rounds) };
  };
  const isPassed = (result: CaseResult) =>
    [false, true].map((acceptsMoreWork) => reportOf([result], { acceptsMoreWork }).isPassed);
  deepEqual(
    {
      sameWork: isPassed(compared({})),
      moreWork: isPassed(compared({ handlerRuns: 3 })),
      otherRows: isPassed(compared({ checksumOfTables: { Account: "1 rows, 6" } })),
      failed: isPassed({ name: "factory", outcome: "failed", message: "It ended." }),
      leftOut: isPassed({ name: "erc20", outcome: "leftOut" }),
    },
    { sameWork: [true, true], moreWork: [false, true], otherRows: [false, false], failed: [false, false], leftOut: [true, true] },
  );
});

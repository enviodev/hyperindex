// Each rule lives in `rules/`, takes the repo's files and returns what breaks
// it; `lint.test.ts` holds a bad and a good input for every one. A rule's
// reason is its `fix` message, which is all a reader of a failed run sees.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findMissingDocPaths } from "./rules/docReferences.ts";
import { findEmDashes } from "./rules/emDashes.ts";
import { findEnvironmentReads } from "./rules/environmentReads.ts";
import { findFakedTimers } from "./rules/fakeTimers.ts";
import { findUnnamedHeightWaits } from "./rules/heightCalls.ts";
import { findListedPathsThatMoved } from "./rules/listedPaths.ts";
import { findUnannotatedMagic } from "./rules/magicAnnotation.ts";
import { findGuessedWaits } from "./rules/mockSteps.ts";
import { findPerformanceReads } from "./rules/performanceReads.ts";
import { findProcessEndListeners } from "./rules/processEnd.ts";
import { findRawFieldPaths } from "./rules/rawFieldPath.ts";
import { findUnsetDurations } from "./rules/reportedDurations.ts";
import type { file, violation } from "./rules/shared.ts";
import { findRealClockInSources } from "./rules/sourceClock.ts";
import { findLoggingInTests } from "./rules/testLogging.ts";
import { findTestingExportsInRuntime } from "./rules/testingExports.ts";
import { findHandWrittenPolls, findRealTimeOnVirtualTime } from "./rules/virtualTime.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

// Untracked files count: a test written a minute ago is linted before it is
// ever staged. Ignored ones (build output, `node_modules`) don't. A path in
// the middle of a merge is listed once per side, hence the set.
const paths = new Set(
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).split("\0"),
);
const files: file[] = [...paths]
  .filter((path) => path !== "" && existsSync(join(repoRoot, path)))
  .map((path) => {
    let text: string | undefined;
    return {
      path,
      get text() {
        text ??= readFileSync(join(repoRoot, path), "utf8");
        return text;
      },
    };
  });

const groups: { heading: string; rules: ((files: file[]) => violation[])[] }[] = [
  {
    heading: "These tests guess at how long the indexer takes to ask the source:",
    rules: [findGuessedWaits, findRealTimeOnVirtualTime, findHandWrittenPolls, findUnnamedHeightWaits, findFakedTimers, findUnsetDurations],
  },
  {
    heading: "The runtime reads time the tests can't control:",
    rules: [findRealClockInSources, findPerformanceReads],
  },
  {
    heading: "This ReScript compiles, and the repo still refuses it:",
    rules: [
      findUnannotatedMagic,
      findRawFieldPaths,
      findLoggingInTests,
      findEnvironmentReads,
      findProcessEndListeners,
      findTestingExportsInRuntime,
    ],
  },
  {
    heading: "These name a path that isn't in the repo:",
    rules: [findMissingDocPaths, findListedPathsThatMoved],
  },
  {
    heading: "These lines hold an em dash:",
    rules: [findEmDashes],
  },
];

// GitHub splits an annotation's properties on `,` and `:` and reads `%` as an
// escape, so a title such as `Utils.delay(a, b) on virtual time` would end at
// its comma.
const escapeAnnotationProperty = (value: string) =>
  value.replace(/%/g, "%25").replace(/:/g, "%3A").replace(/,/g, "%2C");

const report = (list: violation[], heading: string) => {
  // An annotation puts the rule on the line that broke it, in the PR diff. The log
  // alone is prose under a step named for the tests, which a reader reaches only
  // after scrolling past the service-container dumps that follow a failed job.
  if (process.env.GITHUB_ACTIONS) {
    for (const { file, line, title, fix } of list) {
      console.log(`::error file=${file},line=${line},title=${escapeAnnotationProperty(title)}::${fix}`);
    }
  }
  console.error(
    [heading, "", ...list.map(({ file, line, title, fix }) => `${file}:${line}: ${title}. ${fix}`)].join(
      "\n",
    ),
  );
};

let failed = false;
for (const { heading, rules } of groups) {
  const violations = rules.flatMap((rule) => rule(files));
  if (violations.length > 0) {
    if (failed) console.error("");
    report(violations, heading);
    failed = true;
  }
}

// Not `process.exit`: it drops the report still queued for a piped stderr.
if (failed) {
  process.exitCode = 1;
}

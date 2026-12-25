// Detects when a viem release changes the source of a function envio/viem
// overrides, so the override can be reviewed before viem is bumped.
//
//   node scripts/drift.ts               compare the pinned viem with npm's latest
//     exit 0: the pinned version is the latest
//     exit 1: the latest changes the source of an overridden function (report printed)
//     exit 2: the latest is newer, and no overridden function's source changed: safe to bump
//   node scripts/drift.ts --main        compare the pinned viem with viem's main branch, unreleased:
//     the changes the next release will likely bring to overridden functions
//     exit 0: none; exit 1: some (report printed)
//   node scripts/drift.ts --check-lock  verify viem-sources.lock.json against the pinned version
//     exit 0: matches; exit 1: stale
//   node scripts/drift.ts --update-lock rewrite viem-sources.lock.json for the pinned version
//
// Any other failure (network, git) exits 3.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  definingFiles,
  latestVersion,
  localImportClosure,
  overriddenNames,
  packageDir,
  pinnedVersion,
  readJson,
  viemSource,
} from "../upstream/viemSource.ts";

const lockPath = join(packageDir, "viem-sources.lock.json");
const diffLinesPerFile = 80;

type Sources = {
  version: string;
  root: string;
  /** Each overridden function's defining file, relative to `root`. */
  definitions: Record<string, string>;
  /** Each overridden function's defining file and its local imports. */
  dependencies: Record<string, string[]>;
};

/**
 * viem sources an override ports beyond its own function's imports, relative
 * to viem's root: format.js builds what OP Stack's, Celo's and ZKsync's
 * formatters build, and readContract relies on Celo's and ZKsync's request
 * formatters adding nothing to a plain call.
 */
const alsoPorted: Record<string, string[]> = {
  createPublicClient: ["src/op-stack/formatters.ts", "src/celo/formatters.ts", "src/zksync/formatters.ts"],
};

const sourcesOf = (version: string, names: string[]): Sources => {
  const root = viemSource(version);
  const files = definingFiles(root, names);
  const definitions: Record<string, string> = {};
  const dependencies: Record<string, string[]> = {};
  for (const name of names) {
    const file = files.get(name);
    if (file === undefined) continue;
    definitions[name] = relative(root, file);
    dependencies[name] = localImportClosure(root, [file, ...(alsoPorted[name] ?? []).map((path) => join(root, path))]);
  }
  return { version, root, definitions, dependencies };
};

const allFiles = (sources: Sources) => [...new Set(Object.values(sources.dependencies).flat())].sort();

const sha256Of = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

type Lock = { viem: string; functions: Record<string, string>; files: Record<string, string> };

const lockOf = (sources: Sources): Lock => ({
  viem: sources.version,
  functions: sources.definitions,
  files: Object.fromEntries(allFiles(sources).map((file) => [file, sha256Of(join(sources.root, file))])),
});

/** One line per difference between two records, `label` naming what they map. */
const recordDiff = (label: string, locked: Record<string, string>, current: Record<string, string>) => {
  const lines: string[] = [];
  for (const key of new Set([...Object.keys(locked), ...Object.keys(current)])) {
    if (!(key in current)) lines.push(`  ${label} ${key}: in the lock, no longer needed`);
    else if (!(key in locked)) lines.push(`  ${label} ${key}: missing from the lock`);
    else if (locked[key] !== current[key]) lines.push(`  ${label} ${key}: ${locked[key]} in the lock, ${current[key]} now`);
  }
  return lines;
};

const checkLock = (names: string[]): number => {
  const current = lockOf(sourcesOf(pinnedVersion(), names));
  const unmapped = names.filter((name) => !(name in current.functions));
  if (!existsSync(lockPath)) {
    console.error(`${relative(packageDir, lockPath)} is missing.`);
    return 1;
  }
  const locked: Lock = readJson(lockPath);
  const differences = [
    ...(locked.viem === current.viem ? [] : [`  viem: ${locked.viem} in the lock, ${current.viem} pinned`]),
    ...unmapped.map((name) => `  function ${name}: no definition found in viem's src/index.ts exports`),
    ...recordDiff("function", locked.functions, current.functions),
    ...recordDiff("file", locked.files, current.files),
  ];
  if (differences.length === 0) {
    console.log(`viem-sources.lock.json matches viem@${current.viem} for ${names.length} overridden functions.`);
    return 0;
  }
  console.error(`viem-sources.lock.json does not match viem@${current.viem} and the functions envio/viem overrides:`);
  console.error(differences.join("\n"));
  console.error(
    "\nReview each changed viem source against its override in packages/envio/viem (run `node scripts/drift.ts` and `pnpm upstream`), " +
      "then run `node scripts/drift.ts --update-lock` in packages/viem and commit the lock.",
  );
  return 1;
};

const updateLock = (names: string[]): number => {
  const sources = sourcesOf(pinnedVersion(), names);
  const unmapped = names.filter((name) => !(name in sources.definitions));
  if (unmapped.length > 0) {
    console.error(`No definition in viem's src/index.ts exports for: ${unmapped.join(", ")}`);
    return 1;
  }
  writeFileSync(lockPath, `${JSON.stringify(lockOf(sources), null, 2)}\n`);
  console.log(`Wrote ${relative(packageDir, lockPath)} for viem@${sources.version}.`);
  return 0;
};

/** `git diff` of two files of the clone cache, which name them `viem-<version>/<path>`. */
const unifiedDiff = (from: string, to: string): string => {
  const cache = dirname(from.slice(0, from.indexOf("/src/")));
  try {
    execFileSync("git", ["diff", "--no-index", "--no-color", relative(cache, from), relative(cache, to)], {
      cwd: cache,
      encoding: "utf8",
    });
    return "";
  } catch (error) {
    // `git diff --no-index` exits 1 when the files differ.
    const { status, stdout } = error as { status: number; stdout: string };
    if (status === 1) return stdout;
    throw error;
  }
};

const truncate = (text: string, maxLines: number) => {
  const lines = text.trimEnd().split("\n");
  return lines.length <= maxLines
    ? lines.join("\n")
    : [...lines.slice(0, maxLines), `... ${lines.length - maxLines} more lines`].join("\n");
};

const compareWithLatest = (names: string[], target: "latest" | "main"): number => {
  const pinned = pinnedVersion();
  const latest = target === "main" ? "main" : latestVersion();
  if (latest === pinned) {
    console.log(`viem@${pinned} is the latest release.`);
    return 0;
  }
  const before = sourcesOf(pinned, names);
  const after = sourcesOf(latest, names);

  const changedFiles = new Map<string, string>();
  for (const file of new Set([...allFiles(before), ...allFiles(after)])) {
    const from = join(before.root, file);
    const to = join(after.root, file);
    if (!existsSync(from) || !existsSync(to)) {
      changedFiles.set(file, existsSync(from) ? "deleted" : "added");
    } else {
      const diff = unifiedDiff(from, to);
      if (diff !== "") changedFiles.set(file, diff);
    }
  }

  const affected = names.flatMap((name) => {
    if (before.definitions[name] !== after.definitions[name]) {
      return [`${name}: defined in ${before.definitions[name]} in ${pinned}, ${after.definitions[name] ?? "not exported"} in ${latest}`];
    }
    const changed = [...new Set([...(before.dependencies[name] ?? []), ...(after.dependencies[name] ?? [])])]
      .filter((file) => changedFiles.has(file));
    return changed.length > 0 ? [`${name}: ${changed.join(", ")}`] : [];
  });

  if (affected.length === 0 && target === "main") {
    console.log(`viem's main branch changes no source behind the ${names.length} overridden functions (pinned: ${pinned}).`);
    return 0;
  }
  if (affected.length === 0) {
    console.log(
      `viem@${latest} is out (pinned: ${pinned}). No source behind the ${names.length} overridden functions changed: ` +
        "bump viem in packages/viem and packages/envio, then run `node scripts/drift.ts --update-lock`.",
    );
    return 2;
  }
  console.log(
    target === "main"
      ? `viem's main branch, unreleased, changes the source of overridden functions (pinned: ${pinned}):\n`
      : `viem@${latest} is out (pinned: ${pinned}) and changes the source of overridden functions:\n`,
  );
  console.log(affected.map((line) => `  ${line}`).join("\n"));
  for (const [file, diff] of changedFiles) {
    console.log(`\n--- ${file}`);
    console.log(diff === "added" || diff === "deleted" ? `  ${diff} in ${latest}` : truncate(diff, diffLinesPerFile));
  }
  console.log(
    target === "main"
      ? "\nOnce a release brings them, `node scripts/drift.ts` reports them again: port each then. envio/viem matches the latest release, not main."
      : "\nPort each change to its override in packages/envio/viem and packages/viem/src, bump viem, " +
          "run `pnpm upstream`, then `node scripts/drift.ts --update-lock`.",
  );
  return 1;
};

try {
  const names = await overriddenNames();
  const mode = process.argv[2];
  if (mode === "--check-lock") process.exit(checkLock(names));
  if (mode === "--update-lock") process.exit(updateLock(names));
  if (mode === "--main") process.exit(compareWithLatest(names, "main"));
  if (mode !== undefined) throw new Error(`Unknown argument ${mode}: expected --main, --check-lock, --update-lock or none.`);
  process.exit(compareWithLatest(names, "latest"));
} catch (error) {
  console.error(error);
  process.exit(3);
}

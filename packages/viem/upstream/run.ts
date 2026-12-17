// Runs viem's own unit tests for every function envio/viem overrides against
// envio/viem, plus the black-box tests in `blackbox/`. Exits non-zero on any
// failure.
//
//   node upstream/run.ts

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { TestModule } from "vitest/node";
import { startVitest } from "vitest/node";
import { vendorViem } from "../../build-envio/src/vendor-viem.ts";
import { actions } from "./actions.ts";
import { redirectToEnvioViem } from "./redirect.ts";
import { skips } from "./skips.ts";
import {
  definingFiles,
  definitionOf,
  entries,
  entryOf,
  importSpecifiers,
  overriddenNames,
  packageDir,
  pinnedVersion,
  readJson,
  resolveRelative,
  vendoredViemPath,
  viemContracts,
  viemSource,
} from "./viemSource.ts";

await vendorViem();

const upstreamDir = join(packageDir, "upstream");
const version = pinnedVersion();
const sourceRoot = viemSource(version);
const overridden = await overriddenNames();
const definitions = definingFiles(sourceRoot, overridden);

const unmapped = overridden.filter((id) => !definitions.has(id));
if (unmapped.length > 0) {
  console.error(`No definition in viem@${version}'s source index exports for: ${unmapped.join(", ")}`);
  process.exit(1);
}
const redirected = overridden.map((id) => {
  const { entry, name } = entryOf(id);
  const definition = definitionOf(join(sourceRoot, entry.sourceIndex), name)!;
  return { envio: entry.envio, name, file: definition.file, local: definition.local };
});

// viem's tests that reach these modules talk to anvil forks of live chains,
// which viem's globalSetup starts.
const nodeHelpers = ["test/src/anvil.ts", "test/src/bundler.ts"].map((file) => join(sourceRoot, file));
// With ENVIO_VIEM_ANVIL=1, the tests that need an anvil node run too, under
// viem's own global setup, which starts its anvil forks (anvil on PATH, the
// version viem's CI pins; the mainnet fork from VITE_ANVIL_FORK_URL, viem's
// default archive node otherwise), and so do the tests of the actions
// envio/viem's client replaces, each through an envio/viem client
// (actions.ts). Those that import viem's compiled test contracts run where
// forge, which comes with anvil, builds them.
const withAnvil = process.env.ENVIO_VIEM_ANVIL === "1";
const contractsDir = join(sourceRoot, "contracts");
const contractsBuilt = withAnvil && viemContracts(sourceRoot);

/**
 * What a test file reaches through its imports of viem's test helpers: the
 * anvil helpers, and the compiled contracts' modules it imports.
 */
const reachedOf = (testFile: string): { nodeHelper?: string; contracts?: string } => {
  const out: { nodeHelper?: string; contracts?: string } = {};
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (nodeHelpers.includes(file)) out.nodeHelper ??= file;
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of importSpecifiers(readFileSync(file, "utf8"))) {
      const target = specifier.startsWith("~test/")
        ? resolveRelative(join(sourceRoot, "test", "src", "_"), `./${specifier.slice("~test/".length)}`)
        : resolveRelative(file, specifier);
      if (specifier.startsWith(".") && join(dirname(file), specifier).startsWith(contractsDir)) out.contracts ??= join(dirname(file), specifier);
      // viem's source never imports its test helpers, so only test/ is walked.
      if (target?.startsWith(join(sourceRoot, "test"))) visit(target);
    }
  };
  visit(testFile);
  return out;
};

const selected: string[] = [];
const needsNode: { file: string; helper: string }[] = [];
const needsContracts: { file: string; module: string }[] = [];
const withoutTests: string[] = [];
for (const sourceFile of new Set(definitions.values())) {
  const testFile = sourceFile.replace(/\.ts$/, ".test.ts");
  if (!existsSync(testFile)) {
    withoutTests.push(relative(sourceRoot, sourceFile));
    continue;
  }
  const { nodeHelper, contracts } = reachedOf(testFile);
  if (contracts && !contractsBuilt) needsContracts.push({ file: relative(sourceRoot, testFile), module: relative(sourceRoot, contracts) });
  else if (nodeHelper) needsNode.push({ file: relative(sourceRoot, testFile), helper: relative(sourceRoot, nodeHelper) });
  else selected.push(relative(sourceRoot, testFile));
}

// The npm viem of the pinned version, whose dependencies (ox, @noble/*,
// abitype, ...) the checkout imports: this package's own, as envio installs
// none.
const npmViemEntry = (() => {
  const manifestPath = createRequire(join(packageDir, "package.json")).resolve("viem/package.json");
  return join(dirname(manifestPath), readJson(manifestPath).exports["."].import);
})();

// The bundle's chunks export what its entry points share, viem's error
// classes included, whether or not a public entry point exports them.
const vendoredErrorClasses = new Map<string, { file: string; exportName: string }>();
const chunksDir = join(dirname(vendoredViemPath), "chunks");
for (const file of [vendoredViemPath, ...readdirSync(chunksDir).map((chunk) => join(chunksDir, chunk))]) {
  for (const [exportName, value] of Object.entries(await import(pathToFileURL(file).href))) {
    if (typeof value === "function" && value.prototype instanceof Error && !vendoredErrorClasses.has(value.name)) {
      vendoredErrorClasses.set(value.name, { file, exportName });
    }
  }
}


// The tests of the actions envio/viem's client replaces (actions.ts), run
// with anvil: all of them fork mainnet.
const actionTests: string[] = [];
for (const file of Object.keys(actions)) {
  const testFile = join(sourceRoot, file.replace(/\.ts$/, ".test.ts"));
  const { contracts } = reachedOf(testFile);
  if (contracts && !contractsBuilt) needsContracts.push({ file: relative(sourceRoot, testFile), module: relative(sourceRoot, contracts) });
  else actionTests.push(relative(sourceRoot, testFile));
}

// Kept by the reporter below: the modules of the finished run.
let testModules: ReadonlyArray<TestModule> = [];

process.env.ENVIO_VIEM_UPSTREAM_SOURCE = sourceRoot;
const vitest = await startVitest(
  "test",
  [],
  {
    config: false,
    root: packageDir,
    run: true,
    watch: false,
    // A missing or mismatched snapshot fails instead of being written.
    update: "none",
    reporters: ["default", { onTestRunEnd: (modules) => void (testModules = modules) }],
    projects: [
      {
        plugins: [redirectToEnvioViem({ sourceRoot, overridden: redirected, npmViemEntry, vendoredErrorClasses, skips, redirectActions: withAnvil })],
        test: {
          name: `viem@${version}`,
          root: sourceRoot,
          include: withAnvil ? [...selected, ...needsNode.map(({ file }) => file), ...actionTests] : selected,
          setupFiles: [join(upstreamDir, "setup.ts"), ...(withAnvil ? [join(sourceRoot, "test", "setup.ts")] : [])],
          globalSetup: withAnvil ? [join(sourceRoot, "test", "setup.global.ts")] : [],
          // viem's own (test/vitest.config.ts).
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // Loaded by Node as published, not transformed by vite.
          server: { deps: { external: entries.map((entry) => entry.envio) } },
        },
      },
      {
        test: {
          name: "blackbox",
          root: join(upstreamDir, "blackbox"),
          include: ["*.test.ts"],
        },
      },
    ],
  },
);
await vitest?.close();

const counts = { passed: 0, failed: 0, skipped: 0 };
for (const module of testModules) {
  for (const test of module.children.allTests()) {
    const state = test.result().state;
    if (state === "passed") counts.passed++;
    else if (state === "failed") counts.failed++;
    else counts.skipped++;
  }
}
const moduleFailed = testModules.some((module) => module.state() === "failed");

console.log(`\nviem@${version} upstream tests against envio/viem`);
console.log(`Overridden: ${overridden.join(", ")}`);
console.log(`Files run (${testModules.length}):`);
for (const module of testModules) console.log(`  ${relative(packageDir, module.moduleId).replace(/^upstream\/\.cache\/[^/]+\//, "")}`);
if (needsNode.length > 0 && !withAnvil) {
  console.log("Not run, need an anvil node (ENVIO_VIEM_ANVIL=1):");
  for (const { file, helper } of needsNode) console.log(`  ${file} (imports ${helper})`);
}
if (needsContracts.length > 0) {
  console.log("Not run, need viem's compiled test contracts (ENVIO_VIEM_ANVIL=1, forge on PATH):");
  for (const { file, module } of needsContracts) console.log(`  ${file} (imports ${module})`);
}
if (withoutTests.length > 0) console.log(`Sources without a test file: ${withoutTests.join(", ")}`);
const ranFiles = new Set(testModules.map((module) => relative(sourceRoot, module.moduleId)));
const skipped = skips.filter((skip) => ranFiles.has(skip.file));
if (skipped.length > 0) {
  console.log("Skipped, or run without an assertion (upstream/skips.ts):");
  for (const skip of skipped) {
    const test = [skip.file, skip.describe, skip.test].filter((part) => part !== undefined).join(" > ");
    console.log(`  ${test}${skip.drops === undefined ? "" : ` without ${skip.drops}`}: ${skip.reason}`);
  }
}
console.log(`Tests: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);

process.exit(counts.failed > 0 || moduleFailed || process.exitCode ? 1 : 0);

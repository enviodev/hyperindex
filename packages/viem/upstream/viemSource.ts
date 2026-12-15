// What `upstream/run.ts` and `scripts/drift.ts` share: viem's source at a
// release tag, the functions `envio/viem` overrides, and the source files
// those functions are defined in.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const packageDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = join(packageDir, "upstream", ".cache");

export const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** The viem version `envio/viem` is built against, from this package's devDependency. */
export const pinnedVersion = (): string =>
  readJson(join(packageDir, "node_modules", "viem", "package.json")).version;

/** The version the registry's `latest` dist-tag points at. */
export const latestVersion = (): string =>
  JSON.parse(execFileSync("pnpm", ["view", "viem", "dist-tags.latest", "--json"], { encoding: "utf8" }));

/**
 * viem's `src/` and `test/` at the `viem@<version>` tag, cloned once into
 * `upstream/.cache/viem-<version>`. Returns the checkout's root.
 */
export const viemSource = (version: string): string => {
  const dir = join(cacheDir, `viem-${version}`);
  const completeMarker = join(dir, ".envio-complete");
  if (existsSync(completeMarker)) return dir;
  rmSync(dir, { recursive: true, force: true });
  const git = (...args: string[]) => execFileSync("git", args, { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`Fetching viem@${version} source into ${relative(packageDir, dir)}`);
  git(
    "clone", "--quiet", "--depth", "1", "--branch", `viem@${version}`,
    "--filter=blob:none", "--no-checkout", "https://github.com/wevm/viem.git", dir,
  );
  git("-C", dir, "sparse-checkout", "set", "--no-cone", "/src/", "/test/", "/tsconfig.base.json");
  git("-C", dir, "-c", "advice.detachedHead=false", "checkout", "--quiet");
  writeFileSync(completeMarker, "");
  return dir;
};

/** The `viem` module `envio/viem` itself imports (a separate instance from this package's `viem`). */
export const envioViemPath = fileURLToPath(import.meta.resolve("envio/viem"));

const importViemOf = async (path: string) => {
  const require = createRequire(path);
  const manifestPath = require.resolve("viem/package.json");
  const entry = readJson(manifestPath).exports["."].import;
  return import(pathToFileURL(join(dirname(manifestPath), entry)).href);
};

/** Every export of `envio/viem` that is not viem's own: the functions it overrides. */
export const overriddenNames = async (): Promise<string[]> => {
  const envioViem = await import(pathToFileURL(envioViemPath).href);
  const viem = await importViemOf(envioViemPath);
  return Object.keys(envioViem).filter((name) => envioViem[name] !== viem[name]).sort();
};

// --- static reading of viem's TypeScript source ----------------------------

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Specifier of each `import`/`export ... from` in `code`, type-only statements excluded. */
export const importSpecifiers = (code: string): string[] => {
  const specifiers: string[] = [];
  const statement = /(?:^|;|\n)\s*(import|export)(\s+type\b)?[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of stripComments(code).matchAll(statement)) {
    if (match[2]) continue;
    specifiers.push(match[3] ?? match[4] ?? match[5]);
  }
  return specifiers;
};

export type ExportSource = { name: string; local: string; from: string | undefined };

/**
 * The value exports a module declares, each with the specifier it re-exports
 * from (`undefined` when defined in the module itself).
 */
export const valueExports = (code: string): ExportSource[] => {
  const exports: ExportSource[] = [];
  const source = stripComments(code);
  for (const match of source.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    exports.push({ name: match[1], local: match[1], from: undefined });
  }
  for (const match of source.matchAll(/^export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?/gm)) {
    for (const item of match[1].split(",")) {
      const parts = item.trim().split(/\s+/);
      if (parts[0] === "" || parts[0] === "type") continue;
      exports.push({ name: parts[parts.length - 1], local: parts[0], from: match[2] });
    }
  }
  return exports;
};

/** The `.ts` file a relative import in viem's source names, or undefined when it isn't one. */
export const resolveRelative = (importer: string, specifier: string): string | undefined => {
  if (!specifier.startsWith(".")) return undefined;
  const base = join(dirname(importer), specifier);
  for (const candidate of [base.replace(/\.js$/, ".ts"), base, `${base}.ts`, join(base, "index.ts")]) {
    if (candidate.endsWith(".ts") && existsSync(candidate)) return candidate;
  }
  return undefined;
};

/**
 * The file that defines each name, found by following viem's public
 * `src/index.ts` re-exports to the module with the definition.
 */
export const definingFiles = (sourceRoot: string, names: string[]): Map<string, string> => {
  const files = new Map<string, string>();
  const find = (name: string, file: string, depth: number): string | undefined => {
    if (depth > 10) return undefined;
    const exported = valueExports(readFileSync(file, "utf8")).find((entry) => entry.name === name);
    if (!exported) return undefined;
    if (exported.from === undefined) return file;
    const target = resolveRelative(file, exported.from);
    return target && find(exported.local, target, depth + 1);
  };
  const index = join(sourceRoot, "src", "index.ts");
  for (const name of names) {
    const file = find(name, index, 0);
    if (file) files.set(name, file);
  }
  return files;
};

// Every release rewrites the version string that errors print; envio/viem's
// errors come from the same viem release, so it is no behaviour change.
const versionFile = "src/errors/version.ts";

/** `files` plus every module they reach through relative imports, as paths relative to `sourceRoot`. */
export const localImportClosure = (sourceRoot: string, files: string[]): string[] => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of importSpecifiers(readFileSync(file, "utf8"))) {
      const target = resolveRelative(file, specifier);
      if (target) visit(target);
    }
  };
  files.forEach(visit);
  return [...seen]
    .map((file) => relative(sourceRoot, file))
    .filter((file) => file !== versionFile)
    .sort();
};

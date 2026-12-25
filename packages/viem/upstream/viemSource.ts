// What `upstream/run.ts` and `scripts/drift.ts` share: viem's source at a
// release tag, the functions `envio/viem` overrides, and the source files
// those functions are defined in.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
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
 * `upstream/.cache/viem-<version>`, or, for `main`, at the head of viem's
 * main branch, cloned again each time. Returns the checkout's root.
 */
export const viemSource = (version: string): string => {
  const dir = join(cacheDir, `viem-${version}`);
  const completeMarker = join(dir, ".envio-complete");
  if (version !== "main" && existsSync(completeMarker)) return dir;
  rmSync(dir, { recursive: true, force: true });
  const git = (...args: string[]) => execFileSync("git", args, { stdio: ["ignore", "ignore", "inherit"] });
  console.log(`Fetching viem@${version} source into ${relative(packageDir, dir)}`);
  git(
    "clone", "--quiet", "--depth", "1", "--branch", version === "main" ? "main" : `viem@${version}`,
    "--filter=blob:none", "--no-checkout", "https://github.com/wevm/viem.git", dir,
  );
  git("-C", dir, "sparse-checkout", "set", "--no-cone", "/src/", "/test/", "/tsconfig.base.json");
  git("-C", dir, "-c", "advice.detachedHead=false", "checkout", "--quiet");
  writeFileSync(completeMarker, "");
  return dir;
};

/**
 * viem's compiled test contracts, as its `contracts:build` script makes
 * them: `contracts/` and its submodules checked out into `sourceRoot`, built
 * with forge (foundry's, as anvil is), and their ABIs and bytecode written
 * to `contracts/generated.ts`, which viem's tests import. Done once per
 * checkout; false where forge isn't on PATH.
 */
export const viemContracts = (sourceRoot: string): boolean => {
  const generated = join(sourceRoot, "contracts", "generated.ts");
  if (existsSync(generated)) return true;
  try {
    execFileSync("forge", ["--version"], { stdio: "ignore" });
  } catch {
    return false;
  }
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd: sourceRoot, stdio: ["ignore", "ignore", "inherit"] });
  console.log(`Building viem's test contracts in ${relative(packageDir, sourceRoot)}`);
  run("git", "sparse-checkout", "add", "/contracts/");
  // The submodules' URLs are SSH ones, which need a GitHub key.
  run("git", "-c", "url.https://github.com/.insteadOf=git@github.com:", "submodule", "update", "--init", "--depth", "1", "--recursive", "--quiet");
  run("forge", "build", "--quiet", "--config-path", "./contracts/foundry.toml");
  // As viem's scripts/generateTypedArtifacts.ts: one export per contract
  // name, the first found.
  const outDir = join(sourceRoot, "contracts", "out");
  const artifacts = (readdirSync(outDir, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".json") && !file.startsWith("build-info"))
    .sort();
  const names = new Set<string>();
  let module = "";
  for (const file of artifacts) {
    const name = basename(file, ".json");
    if (names.has(name)) continue;
    names.add(name);
    const { abi, bytecode } = readJson(join(outDir, file));
    module += `export const ${name} = ${JSON.stringify({ abi, bytecode }, null, 2)} as const;\n\n`;
  }
  writeFileSync(generated, module);
  return true;
};

/** envio/viem's entry. */
export const envioViemPath = fileURLToPath(import.meta.resolve("envio/viem"));

/** The viem bundle vendored into envio/viem, whose exports envio/viem re-exports. */
export const vendoredViemPath = join(dirname(envioViemPath), "vendor", "js", "index.js");

/**
 * An envio/viem entry that overrides viem functions: its module, the
 * vendored module it re-exports, and the index of viem's source for the same
 * subpath.
 */
export type Entry = { subpath: string; envio: string; vendored: string; sourceIndex: string };

export const entries: Entry[] = [
  { subpath: "", envio: envioViemPath, vendored: vendoredViemPath, sourceIndex: "src/index.ts" },
  {
    subpath: "accounts",
    envio: fileURLToPath(import.meta.resolve("envio/viem/accounts")),
    vendored: join(dirname(envioViemPath), "vendor", "js", "accounts.js"),
    sourceIndex: "src/accounts/index.ts",
  },
];

/** The entry and the name a function's id stands for: `name`, or `<subpath>/<name>` outside the main entry. */
export const entryOf = (id: string): { entry: Entry; name: string } => {
  const slash = id.lastIndexOf("/");
  const subpath = slash < 0 ? "" : id.slice(0, slash);
  const entry = entries.find((e) => e.subpath === subpath);
  if (entry === undefined) throw new Error(`No envio/viem entry for ${id}`);
  return { entry, name: id.slice(slash + 1) };
};

/**
 * The ids of the functions envio/viem overrides: each export of an entry
 * that is not the vendored viem's own.
 */
export const overriddenNames = async (): Promise<string[]> => {
  const ids: string[] = [];
  for (const entry of entries) {
    const envioViem = await import(pathToFileURL(entry.envio).href);
    const viem = await import(pathToFileURL(entry.vendored).href);
    for (const name of Object.keys(envioViem)) {
      if (envioViem[name] !== viem[name]) ids.push(entry.subpath === "" ? name : `${entry.subpath}/${name}`);
    }
  }
  return ids.sort();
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
 * Where `name`, exported by `file`, is defined: the module and its local
 * name there, found by following re-exports.
 */
export const definitionOf = (file: string, name: string, depth = 0): { file: string; local: string } | undefined => {
  if (depth > 10) return undefined;
  const exported = valueExports(readFileSync(file, "utf8")).find((entry) => entry.name === name);
  if (!exported) return undefined;
  if (exported.from === undefined) return { file, local: exported.local };
  const target = resolveRelative(file, exported.from);
  return target && definitionOf(target, exported.local, depth + 1);
};

/**
 * The file that defines each function, by id (see `entryOf`), found by
 * following the re-exports of viem's source index for its entry.
 */
export const definingFiles = (sourceRoot: string, ids: string[]): Map<string, string> => {
  const files = new Map<string, string>();
  for (const id of ids) {
    const { entry, name } = entryOf(id);
    const definition = definitionOf(join(sourceRoot, entry.sourceIndex), name);
    if (definition) files.set(id, definition.file);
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

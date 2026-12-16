/**
 * Vendors the viem that `envio` pins (its devDependency) into
 * `packages/envio/viem/vendor`, so `envio/viem` needs no viem install:
 *
 * - `js/`: every Node subpath of viem bundled with its dependencies (ox,
 *   abitype, @noble, @scure, isows, ws), one ES module per subpath sharing
 *   chunks, so `envio/viem` and `envio/viem/chains` see the same objects.
 * - `types/`: the declarations of viem and of the dependencies they import,
 *   with every import of those packages rewritten to a relative path, and
 *   `types/entries/<subpath>.d.ts` for each subpath.
 * - `licenses/`: the license of each vendored package.
 *
 * Usage:
 *   node src/vendor-viem.ts [--envio-dir <dir>]
 *
 * Skips the work when `vendor/stamp.json` already records the pinned viem
 * and this script's own source.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import * as esbuild from "esbuild";
import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../");
export const ENVIO_DIR = path.join(REPO_ROOT, "packages/envio");

/** viem's subpaths that only make sense in a browser. */
const BROWSER_ONLY_SUBPATHS = new Set(["./window"]);

type PackageJson = {
  name: string;
  version: string;
  exports?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  types?: string;
};

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));

/**
 * The directory of `name` as Node's lookup from `fromDir` finds it. Walked by
 * hand: a package whose exports map leaves out `./package.json` (@noble/curves)
 * cannot be found through `require.resolve`.
 */
const packageDirOf = (name: string, fromDir: string): string => {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) throw new Error(`${name} is not installed where ${fromDir} can find it`);
  }
};

/** viem and the dependencies it installs, transitively: what the bundle inlines. */
const vendoredPackages = (viemDir: string): Map<string, string> => {
  const found = new Map<string, string>();
  const visit = (name: string, dir: string) => {
    if (found.has(name)) return;
    found.set(name, dir);
    const manifest = readJson<PackageJson>(path.join(dir, "package.json"));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      visit(dependency, packageDirOf(dependency, dir));
    }
  };
  visit("viem", viemDir);
  return found;
};

/**
 * The declaration file an exports-map entry points at, relative to `dir`: its
 * `types` condition, or else the `.d.ts` beside the module it names
 * (@noble/curves and @scure/* map `import` to `./esm/x.js`, typed by
 * `./esm/x.d.ts`).
 */
const typesOf = (entry: unknown, dir: string): string | undefined => {
  if (typeof entry === "string") {
    const declaration = entry.endsWith(".d.ts") ? entry : entry.replace(/\.m?js$/, ".d.ts");
    return fs.existsSync(path.join(dir, declaration)) ? declaration : undefined;
  }
  if (entry === null || typeof entry !== "object") return undefined;
  const conditions = entry as Record<string, unknown>;
  if (typeof conditions.types === "string") return conditions.types;
  for (const key of ["import", "node", "default", "require"]) {
    const found = typesOf(conditions[key], dir);
    if (found) return found;
  }
  return undefined;
};

/** An exports-map pattern entry with its `*` replaced by `value`. */
const substitute = (entry: unknown, value: string): unknown => {
  if (typeof entry === "string") return entry.replace("*", value);
  if (entry === null || typeof entry !== "object") return entry;
  return Object.fromEntries(Object.entries(entry).map(([key, nested]) => [key, substitute(nested, value)]));
};

/** The declaration file a bare `specifier` of a vendored package resolves to. */
const declarationOf = (specifier: string, packages: Map<string, string>): string | undefined => {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packages.get(name);
  if (dir === undefined) return undefined;
  const manifest = readJson<PackageJson>(path.join(dir, "package.json"));
  const subpath = "." + specifier.slice(name.length);
  const exports = manifest.exports;
  if (exports === undefined) return subpath === "." && manifest.types ? path.join(dir, manifest.types) : undefined;
  const direct = typesOf(exports[subpath], dir);
  if (direct) return path.join(dir, direct);
  for (const [pattern, entry] of Object.entries(exports)) {
    const star = pattern.indexOf("*");
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const target = typesOf(substitute(entry, subpath.slice(prefix.length, subpath.length - suffix.length)), dir);
    if (target) return path.join(dir, target);
  }
  return undefined;
};

const declarationFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".d.ts") && !file.split(path.sep).includes("node_modules"))
    .map((file) => path.join(dir, file));

/** Where a vendored package's file lands under `types/`. */
const vendoredPath = (file: string, packages: Map<string, string>, typesDir: string): string => {
  for (const [name, dir] of packages) {
    if (file.startsWith(dir + path.sep)) return path.join(typesDir, name, path.relative(dir, file));
  }
  throw new Error(`${file} is in no vendored package`);
};

/**
 * Copies the declarations of every vendored package into `typesDir`, with
 * each import of a vendored package rewritten to the relative path of its
 * declaration. Imports in comments (viem's JSDoc examples) stay as written.
 */
const vendorTypes = (packages: Map<string, string>, typesDir: string): void => {
  for (const [, dir] of packages) {
    for (const file of declarationFiles(dir)) {
      const target = vendoredPath(file, packages, typesDir);
      const code = fs.readFileSync(file, "utf8");
      const { importedFiles } = ts.preProcessFile(code, true, true);
      let rewritten = "";
      let copiedUpTo = 0;
      for (const imported of importedFiles) {
        if (imported.fileName.startsWith(".")) continue;
        const declaration = declarationOf(imported.fileName, packages);
        if (declaration === undefined) continue;
        const start = code.indexOf(imported.fileName, imported.pos);
        let relative = path
          .relative(path.dirname(target), vendoredPath(declaration, packages, typesDir))
          .replace(/\.d\.ts$/, ".js")
          .split(path.sep)
          .join("/");
        if (!relative.startsWith(".")) relative = `./${relative}`;
        rewritten += code.slice(copiedUpTo, start) + relative;
        copiedUpTo = start + imported.fileName.length;
      }
      rewritten += code.slice(copiedUpTo);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, rewritten);
    }
  }
};

/** viem's Node subpaths: `.` → `index`, `./chains/utils` → `chains/utils`. */
export const viemSubpaths = (viemDir: string): string[] =>
  Object.keys(readJson<PackageJson>(path.join(viemDir, "package.json")).exports ?? {})
    .filter((subpath) => subpath !== "./package.json" && !BROWSER_ONLY_SUBPATHS.has(subpath));

export const subpathFile = (subpath: string): string => (subpath === "." ? "index" : subpath.slice(2));

const vendorJs = async (viemDir: string, subpaths: string[], jsDir: string): Promise<void> => {
  const result = await esbuild.build({
    absWorkingDir: viemDir,
    entryPoints: subpaths.map((subpath) => ({
      in: subpath === "." ? "viem" : `viem/${subpath.slice(2)}`,
      out: subpathFile(subpath),
    })),
    nodePaths: [path.dirname(viemDir)],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outdir: jsDir,
    chunkNames: "chunks/[name]-[hash]",
    // Whitespace and syntax only: identifiers keep their names, so stack
    // traces read as viem's.
    minifyWhitespace: true,
    minifySyntax: true,
    // Bundling renames a class whose name another module also declares (ox
    // and viem both have `BaseError`); its `.name`, and so
    // `error.constructor.name`, must stay viem's.
    keepNames: true,
    legalComments: "none",
    // ws loads its optional native speedups in a try/catch.
    external: ["bufferutil", "utf-8-validate"],
    // ws is CommonJS and calls `require` for Node built-ins, which an ES
    // module does not have.
    banner: {
      js: 'import { createRequire as __envioViemCreateRequire } from "node:module";\nconst require = __envioViemCreateRequire(import.meta.url);',
    },
    logLevel: "warning",
  });
  if (result.errors.length > 0) throw new Error("esbuild failed to bundle viem");
};

/**
 * One declaration per subpath at `types/entries/<subpath>.d.ts`, so the
 * `./viem/*` pattern of envio's exports map finds each subpath's types, as
 * viem's own exports map does.
 */
const vendorTypeEntries = (viemDir: string, subpaths: string[], typesDir: string): void => {
  const { exports } = readJson<PackageJson>(path.join(viemDir, "package.json"));
  for (const subpath of subpaths) {
    const declaration = typesOf(exports?.[subpath], viemDir);
    if (declaration === undefined) throw new Error(`viem's ${subpath} declares no types`);
    const entry = path.join(typesDir, "entries", `${subpathFile(subpath)}.d.ts`);
    const target = path
      .relative(path.dirname(entry), path.join(typesDir, "viem", declaration))
      .replace(/\.d\.ts$/, ".js")
      .split(path.sep)
      .join("/");
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, `export * from "${target.startsWith(".") ? target : `./${target}`}";\n`);
  }
};

const vendorLicenses = (packages: Map<string, string>, licensesDir: string): void => {
  fs.mkdirSync(licensesDir, { recursive: true });
  for (const [name, dir] of packages) {
    const license = fs.readdirSync(dir).find((file) => /^licen[cs]e/i.test(file));
    if (license === undefined) throw new Error(`${name} ships no license file to vendor`);
    const { version } = readJson<PackageJson>(path.join(dir, "package.json"));
    fs.copyFileSync(path.join(dir, license), path.join(licensesDir, `${name.replace("/", "__")}@${version}.txt`));
  }
};

/**
 * envio's exports map names each viem subpath as `./viem/<subpath>`: a
 * pattern would also catch envio/viem's own files. Throws when the map and
 * the pinned viem's subpaths differ.
 */
export const checkSubpathExports = (envioDir: string, subpaths: string[]): void => {
  const { exports } = readJson<PackageJson>(path.join(envioDir, "package.json"));
  const expected = subpaths
    .filter((subpath) => subpath !== ".")
    .map((subpath) => {
      const file = subpathFile(subpath);
      return [`./viem/${file}`, { types: `./viem/vendor/types/entries/${file}.d.ts`, default: `./viem/vendor/js/${file}.js` }];
    });
  const actual = Object.entries(exports ?? {}).filter(([key]) => key.startsWith("./viem/"));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `packages/envio/package.json "exports" must list viem's subpaths, in viem's order, right after "./viem":\n` +
        JSON.stringify(Object.fromEntries(expected), null, 2),
    );
  }
};

/** Vendors the pinned viem into `<envioDir>/viem/vendor`; returns that directory. */
export async function vendorViem(envioDir: string = ENVIO_DIR): Promise<string> {
  const viemDir = packageDirOf("viem", envioDir);
  const { version } = readJson<PackageJson>(path.join(viemDir, "package.json"));
  const vendorDir = path.join(envioDir, "viem", "vendor");
  checkSubpathExports(envioDir, viemSubpaths(viemDir));
  const stampPath = path.join(vendorDir, "stamp.json");
  const stamp = {
    viem: version,
    script: createHash("sha256").update(fs.readFileSync(import.meta.filename)).digest("hex"),
  };
  if (fs.existsSync(stampPath) && JSON.stringify(readJson(stampPath)) === JSON.stringify(stamp)) {
    return vendorDir;
  }

  console.log(`Vendoring viem@${version} into ${path.relative(REPO_ROOT, vendorDir)}`);
  fs.rmSync(vendorDir, { recursive: true, force: true });
  const packages = vendoredPackages(viemDir);
  const subpaths = viemSubpaths(viemDir);
  await vendorJs(viemDir, subpaths, path.join(vendorDir, "js"));
  vendorTypes(packages, path.join(vendorDir, "types"));
  vendorTypeEntries(viemDir, subpaths, path.join(vendorDir, "types"));
  vendorLicenses(packages, path.join(vendorDir, "licenses"));
  fs.writeFileSync(stampPath, JSON.stringify(stamp));
  return vendorDir;
}

if (process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((arg) => arg !== "--"),
    options: { "envio-dir": { type: "string" } },
    strict: true,
  });
  await vendorViem(values["envio-dir"] ? path.resolve(values["envio-dir"]) : ENVIO_DIR);
}

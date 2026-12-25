/**
 * Vendors the viem that `envio` pins (its devDependency) into
 * `packages/envio/viem/vendor`, so `envio/viem` needs no viem install:
 *
 * - `js/`: every Node subpath of viem bundled with its dependencies (ox,
 *   abitype, @noble, @scure, isows, ws), one ES module per subpath sharing
 *   chunks, so `envio/viem` and `envio/viem/chains` see the same objects,
 *   beside a package.json that saves Node walking up to envio's.
 * - `types/`: the declarations of viem and of the dependencies they import,
 *   with every import of those packages rewritten to a relative path, and
 *   `types/entries/<subpath>.d.ts` for each subpath; only those a type
 *   check of the entries loads.
 * - `licenses/`: the license of each vendored package.
 *
 * Usage:
 *   node src/vendor-viem.ts [--envio-dir <dir>]
 *
 * Skips the work when `vendor/stamp.json` already records the pinned viem
 * and this script's own source.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import {
  bundle,
  filesUnder,
  packageClosure,
  pruneUnreachedDeclarations,
  readJson,
  relativeSpecifier,
  typesOf,
  vendorLicenses,
  vendorTypes,
  type PackageJson,
} from "./vendoring.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../");
export const ENVIO_DIR = path.join(REPO_ROOT, "packages/envio");

/** viem's subpaths that only make sense in a browser. */
const BROWSER_ONLY_SUBPATHS = new Set(["./window"]);

/** viem's Node subpaths: `.` → `index`, `./chains/utils` → `chains/utils`. */
export const viemSubpaths = (viemDir: string): string[] =>
  Object.keys(readJson<PackageJson>(path.join(viemDir, "package.json")).exports ?? {})
    .filter((subpath) => subpath !== "./package.json" && !BROWSER_ONLY_SUBPATHS.has(subpath));

export const subpathFile = (subpath: string): string => (subpath === "." ? "index" : subpath.slice(2));

/**
 * viem's chain formatters that envio/viem recognizes by identity (the same
 * functions the chains share): it builds what OP Stack's build natively, and
 * Celo's and ZKsync's request formatters add nothing to a plain call. Not a
 * subpath of viem, so the entry imports their files.
 */
const CHAIN_FORMATTERS = { opStack: "op-stack", celo: "celo", zksync: "zksync" };

const vendorJs = async (viemDir: string, subpaths: string[], jsDir: string): Promise<void> => {
  const entryDir = fs.mkdtempSync(path.join(os.tmpdir(), "envio-viem-entry-"));
  const chainFormatters = path.join(entryDir, "chain-formatters.js");
  fs.writeFileSync(
    chainFormatters,
    Object.entries(CHAIN_FORMATTERS)
      .map(([name, dir]) => `export { formatters as ${name} } from ${JSON.stringify(path.join(viemDir, "_esm", dir, "formatters.js"))};\n`)
      .join(""),
  );
  // What viem's http transport is built of that viem does not export, for
  // envio/viem's port of it: the same modules, so request ids continue
  // viem's own sequence.
  const transportParts = path.join(entryDir, "transport.js");
  fs.writeFileSync(
    transportParts,
    [
      ["createBatchScheduler", "utils/promise/createBatchScheduler.js"],
      ["idCache", "utils/rpc/id.js"],
      ["uid", "utils/uid.js"],
    ]
      .map(([name, file]) => `export { ${name} } from ${JSON.stringify(path.join(viemDir, "_esm", file))};\n`)
      .join(""),
  );
  try {
    await bundle({
      fromDir: viemDir,
      entryPoints: [
        ...subpaths.map((subpath) => ({
          in: subpath === "." ? "viem" : `viem/${subpath.slice(2)}`,
          out: subpathFile(subpath),
        })),
        { in: chainFormatters, out: "internal/chain-formatters" },
        { in: transportParts, out: "internal/transport" },
        // abitype's formatAbiItem, which viem's signature hashes format an
        // ABI item with (viem's own formatAbiItem throws where it doesn't).
        { in: "abitype", out: "internal/abitype" },
        // The curve and seed function viem's accounts sign and derive with,
        // for envio/viem/accounts' ports of them.
        { in: "@noble/curves/secp256k1", out: "internal/secp256k1" },
        { in: "@scure/bip39", out: "internal/bip39" },
      ],
      outdir: jsDir,
      // ws loads its optional native speedups in a try/catch.
      external: ["bufferutil", "utf-8-validate"],
    });
  } finally {
    fs.rmSync(entryDir, { recursive: true, force: true });
  }
  // Node looks up the package scope of every module it loads, directory by
  // directory up to the nearest package.json. One here ends that walk for the
  // hundred or so chunks: `import("envio/viem")` takes about 10 ms less.
  fs.writeFileSync(path.join(jsDir, "package.json"), '{ "type": "module" }\n');
};

/**
 * One declaration per subpath at `types/entries/<subpath>.d.ts`, which the
 * `./viem/<subpath>` entries of envio's exports map point at, as
 * viem's own exports map does.
 */
const vendorTypeEntries = (viemDir: string, subpaths: string[], typesDir: string): void => {
  const { exports } = readJson<PackageJson>(path.join(viemDir, "package.json"));
  for (const subpath of subpaths) {
    const declaration = typesOf(exports?.[subpath], viemDir);
    if (declaration === undefined) throw new Error(`viem's ${subpath} declares no types`);
    const entry = path.join(typesDir, "entries", `${subpathFile(subpath)}.d.ts`);
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, `export * from "${relativeSpecifier(entry, path.join(typesDir, "viem", declaration))}";\n`);
  }
};

/** The viem subpaths envio/viem implements itself, over the vendored one. */
const ownSubpaths: Record<string, string> = { "./accounts": "./viem/accounts.js" };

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
      return [
        `./viem/${file}`,
        { types: `./viem/vendor/types/entries/${file}.d.ts`, default: ownSubpaths[subpath] ?? `./viem/vendor/js/${file}.js` },
      ];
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
  const packages = packageClosure(["viem"], envioDir);
  const viemDir = packages.get("viem")!;
  const { version } = readJson<PackageJson>(path.join(viemDir, "package.json"));
  const vendorDir = path.join(envioDir, "viem", "vendor");
  checkSubpathExports(envioDir, viemSubpaths(viemDir));
  const stampPath = path.join(vendorDir, "stamp.json");
  const stamp = {
    viem: version,
    script: createHash("sha256")
      .update(fs.readFileSync(import.meta.filename))
      .update(fs.readFileSync(path.join(import.meta.dirname, "vendoring.ts")))
      .digest("hex"),
  };
  if (fs.existsSync(stampPath) && JSON.stringify(readJson(stampPath)) === JSON.stringify(stamp)) {
    return vendorDir;
  }

  console.log(`Vendoring viem@${version} into ${path.relative(REPO_ROOT, vendorDir)}`);
  fs.rmSync(vendorDir, { recursive: true, force: true });
  const subpaths = viemSubpaths(viemDir);
  await vendorJs(viemDir, subpaths, path.join(vendorDir, "js"));
  vendorTypes(packages, path.join(vendorDir, "types"));
  vendorTypeEntries(viemDir, subpaths, path.join(vendorDir, "types"));
  // envio's own viem/index.d.ts reaches viem only through these entries.
  pruneUnreachedDeclarations(
    path.join(vendorDir, "types"),
    filesUnder(path.join(vendorDir, "types", "entries"), (name) => name.endsWith(".d.ts")),
  );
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

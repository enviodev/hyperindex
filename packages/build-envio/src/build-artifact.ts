/**
 * Builds the envio npm artifact ready for publishing.
 *
 * Steps:
 * 1. Compiles ReScript sources (in-source, inside packages/envio)
 * 2. Vendors the pinned viem into packages/envio/viem/vendor (vendor-viem.ts)
 * 3. Copies publish-worthy files into a dist directory
 * 4. Bundles envio's JavaScript and its npm dependencies there (bundle-envio.ts),
 *    with their declarations and licenses (vendor-dependencies.ts)
 * 3. Writes a publish-ready package.json into dist
 *
 * Usage:
 *   node src/build-artifact.ts --version <version> [--platform-pkg-version <version>] [--out <dir>]
 *
 * The source envio package is never mutated; output goes to --out (default: packages/envio/dist).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { parseArgs } from "node:util";
import { bundleEnvio } from "./bundle-envio.ts";
import { vendorDependencies } from "./vendor-dependencies.ts";
import { vendorViem } from "./vendor-viem.ts";

// ── Types ────────────────────────────────────────────────────────────

export type BuildOptions = {
  version: string;
  /** Version for platform-specific optional deps. Defaults to `version`. */
  platformPkgVersion?: string;
  /** Absolute path to the envio package. Defaults to packages/envio. */
  envioDir?: string;
  /** Absolute path to the output dist directory. Defaults to <envioDir>/dist. */
  outDir?: string;
  /** Absolute path to the README to copy. Defaults to packages/cli/README.md. */
  readmePath?: string;
  /** Absolute path to the licenses directory to copy. Defaults to licenses/. */
  licensesDir?: string;
  /** Skip ReScript compilation (useful for tests). */
  skipRescript?: boolean;
  /** Skip vendoring viem: `envioDir/viem/vendor` is used as it is (useful for tests). */
  skipVendorViem?: boolean;
};

// ── Helpers ──────────────────────────────────────────────────────────

const REPO_ROOT = path.resolve(
  import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname),
  "../../../",
);

export const ENVIO_DIR = path.join(REPO_ROOT, "packages/envio");

const README_PATH = path.join(REPO_ROOT, "packages/cli/README.md");

const LICENSES_DIR = path.join(REPO_ROOT, "licenses");

// ── Core logic ──────────────────────────────────────────────────────

/**
 * Builds the publish-ready package.json from the dev package.json.
 * Returns the new package.json contents as an object.
 */
export function buildPackageJson(
  devPkg: Record<string, unknown>,
  version: string,
  platformPkgVersion: string,
): Record<string, unknown> {
  const pkg: Record<string, unknown> = { ...devPkg };

  // Set version, remove dev-only fields
  pkg.version = version;
  delete pkg.private;
  delete pkg.scripts;
  delete pkg.devDependencies;
  // Bundled into the artifact by vendor-dependencies.ts.
  delete pkg.dependencies;

  pkg.bin = "./bin.mjs";

  // Add optional platform-specific dependencies. npm, bun and pnpm 10.29.1+
  // use the `libc` field in each platform package's package.json to skip the
  // wrong flavor on Linux (glibc vs musl). The registry's install metadata
  // leaves `libc` out, so yarn 1 and older pnpm install both binaries
  // (~40 MB each), and load the right one.
  pkg.optionalDependencies = {
    "envio-linux-x64": platformPkgVersion,
    "envio-linux-x64-musl": platformPkgVersion,
    "envio-linux-arm64": platformPkgVersion,
    "envio-darwin-x64": platformPkgVersion,
    "envio-darwin-arm64": platformPkgVersion,
  };

  return pkg;
}

/**
 * Compiles ReScript sources in the envio directory.
 */
export function compileRescript(envioDir: string): void {
  console.log("Compiling ReScript...");
  // Use the rescript binary directly to avoid pnpm workspace detection issues.
  // With pnpm's default isolated layout, the bin is in envio's own node_modules.
  execSync("./node_modules/.bin/rescript", {
    cwd: envioDir,
    stdio: "inherit",
  });
  console.log("ReScript compilation complete.");
}

/**
 * Copies the README into the target directory.
 */
export function copyReadme(readmePath: string, destDir: string): void {
  const dest = path.join(destDir, "README.md");
  fs.copyFileSync(readmePath, dest);
  console.log(`Copied README to ${dest}`);
}

/**
 * Copies the licenses directory into the target so every license file (software
 * EULA, SaaS EULA, CLA, overview) ships together and the "SEE LICENSE IN
 * licenses/README.md" field resolves for consumers.
 */
export function copyLicenses(licensesDir: string, destDir: string): void {
  const dest = path.join(destDir, "licenses");
  copyRecursive(licensesDir, dest);
  console.log(`Copied licenses to ${dest}`);
}

/**
 * Copies a file or directory recursively from src to dest.
 */
// ReScript sources: the runtime loads only their compiled `.res.mjs`.
export const isRescriptSource = (file: string): boolean =>
  /\.resi?$/.test(file);

function copyRecursive(src: string, dest: string): void {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (!isRescriptSource(entry)) {
        copyRecursive(path.join(src, entry), path.join(dest, entry));
      }
    }
  } else {
    fs.copyFileSync(src, dest);
  }
}

/**
 * The entries of a package.json `files` list: what npm publishes, and so the
 * only list of what the artifact ships.
 */
export function readPublishFiles(envioDir: string): string[] {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(envioDir, "package.json"), "utf-8"),
  );
  return pkg.files;
}

/**
 * Copies the package.json `files` entries from envioDir into outDir.
 */
export function copyPublishFiles(envioDir: string, outDir: string): void {
  // A rebuild into the same directory must not keep files a later build
  // stopped shipping.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const file of readPublishFiles(envioDir)) {
    // The licenses live at the repo root, and `copyLicenses` brings them.
    if (file === "licenses") continue;
    const src = path.join(envioDir, file);
    const dest = path.join(outDir, file);
    if (!fs.existsSync(src)) {
      throw new Error(`Required publish file not found: ${src}`);
    }
    copyRecursive(src, dest);
  }
}

/**
 * Runs the full build: compile ReScript, copy files to dist, write package.json, copy README and licenses.
 */
export async function build(opts: BuildOptions): Promise<void> {
  const envioDir = opts.envioDir ?? ENVIO_DIR;
  const outDir = opts.outDir ?? path.join(envioDir, "dist");
  const readmePath = opts.readmePath ?? README_PATH;
  const licensesDir = opts.licensesDir ?? LICENSES_DIR;
  const platformPkgVersion = opts.platformPkgVersion ?? opts.version;

  // 1. Compile ReScript (in-source, before copying)
  if (!opts.skipRescript) {
    compileRescript(envioDir);
  }

  if (!opts.skipVendorViem) {
    await vendorViem(envioDir);
  }

  // 2. Copy publish files to dist
  copyPublishFiles(envioDir, outDir);
  console.log(`Copied publish files to ${outDir}`);

  await bundleEnvio(outDir, envioDir);
  const vendored = vendorDependencies(outDir, envioDir);
  console.log(
    `Bundled envio's modules and ${vendored.join(", ")} into ${path.join(outDir, "src")}`,
  );

  // 3. Write publish-ready package.json into dist
  const devPkg = JSON.parse(
    fs.readFileSync(path.join(envioDir, "package.json"), "utf-8"),
  );
  const publishPkg = buildPackageJson(devPkg, opts.version, platformPkgVersion);
  fs.writeFileSync(
    path.join(outDir, "package.json"),
    JSON.stringify(publishPkg, null, 2) + "\n",
  );
  console.log(`Wrote publish package.json (version=${opts.version})`);

  // 5. Copy README
  copyReadme(readmePath, outDir);

  // 6. Copy licenses
  copyLicenses(licensesDir, outDir);

  console.log("Build complete.");
}

// ── CLI entry point ──────────────────────────────────────────────────

async function main(): Promise<void> {
  // Strip the leading "--" that pnpm inserts when forwarding args via `pnpm build -- --version …`
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const { values } = parseArgs({
    args,
    options: {
      version: { type: "string" },
      "platform-pkg-version": { type: "string" },
      out: { type: "string" },
      "skip-rescript": { type: "boolean", default: false },
    },
    strict: true,
  });

  if (!values.version) {
    console.error("Usage: build-artifact --version <version>");
    process.exit(1);
  }

  await build({
    version: values.version,
    platformPkgVersion: values["platform-pkg-version"],
    outDir: values.out ? path.resolve(values.out) : undefined,
    skipRescript: values["skip-rescript"],
  });
}

// Only run CLI when executed directly (not imported)
if (
  process.argv[1] &&
  (process.argv[1].endsWith("build-artifact.ts") ||
    process.argv[1].endsWith("build-artifact.js"))
) {
  await main();
}

// Loads the addon behind `envio/viem`: `viem.node` from the installed
// `envio-<os>-<arch>` package, else the file `ENVIO_VIEM_ADDON` names (a
// bundle's way to it, or a prebuilt one in a checkout), else in a checkout
// of the envio repository, a release build of `packages/viem`.

import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

const isGlibc = () => Boolean(process.report?.getReport().header.glibcVersionRuntime);

/**
 * The platform packages that may hold the host's binary, in the order to try
 * them: the same as envio's own `Core.addonCandidates`. yarn 1 and pnpm before
 * 10.29.1 install both linux-x64 packages, so the host's libc comes first.
 */
export const addonCandidates = (platform, arch, glibc) => {
  switch (`${platform}-${arch}`) {
    case "linux-x64":
      return glibc ? ["envio-linux-x64", "envio-linux-x64-musl"] : ["envio-linux-x64-musl", "envio-linux-x64"];
    case "linux-arm64":
      return ["envio-linux-arm64"];
    case "darwin-x64":
      return ["envio-darwin-x64"];
    case "darwin-arm64":
      return ["envio-darwin-arm64"];
    default:
      return [];
  }
};

const hostCandidates = () => addonCandidates(process.platform, process.arch, process.platform === "linux" && isGlibc());

const loadInstalled = () => {
  for (const pkg of hostCandidates()) {
    try {
      return require(`${pkg}/viem.node`);
    } catch (error) {
      // Only a missing package moves on to the next candidate: a corrupt or
      // mismatched binary is a real failure.
      if (error?.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  return undefined;
};

const loadFromCheckout = () => {
  const prebuilt = process.env.ENVIO_VIEM_ADDON;
  if (prebuilt && existsSync(prebuilt)) return require(prebuilt);
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  if (!existsSync(join(repoRoot, "packages", "viem", "Cargo.toml"))) return undefined;
  execSync("cargo build --release --lib -p envio-viem", { cwd: repoRoot, stdio: "inherit" });
  const libName =
    process.platform === "darwin" ? "libenvio_viem.dylib" : "libenvio_viem.so";
  const built = join(repoRoot, "target", "release", libName);
  const nodePath = join(repoRoot, "target", "release", "envio_viem.node");
  if (!existsSync(nodePath) || statSync(nodePath).mtimeMs < statSync(built).mtimeMs) {
    copyFileSync(built, nodePath);
  }
  // Workers and child processes inherit this and skip the cargo build.
  process.env.ENVIO_VIEM_ADDON = nodePath;
  return require(nodePath);
};

const load = () => {
  const addon = loadInstalled() ?? loadFromCheckout();
  if (addon) return addon;
  const [pkg] = hostCandidates();
  if (pkg === undefined)
    throw new Error(`envio/viem has no native binary for ${process.platform}-${process.arch}: it runs on Linux and macOS, on x64 and arm64.`);
  // Not installed, or bundled: a bundler copies the JS, not the package.
  throw new Error(
    `envio/viem can't find its native binary, which the ${pkg} package holds. ` +
      `Install dependencies without --omit=optional so that it is installed. ` +
      `In a bundle, keep "envio" external (esbuild: --external:envio), or set ENVIO_VIEM_ADDON to the path of ${pkg}/viem.node.`,
  );
};

export const native = load();

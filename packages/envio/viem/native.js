// Loads the addon behind `envio/viem`: `viem.node` from the installed
// `envio-<os>-<arch>` package, or in a checkout of the envio repository, a
// release build of `packages/viem` (`ENVIO_VIEM_ADDON` names a prebuilt one).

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

const loadInstalled = () => {
  const glibc = process.platform === "linux" && isGlibc();
  for (const pkg of addonCandidates(process.platform, process.arch, glibc)) {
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
  throw new Error(
    `envio/viem has no native binary for ${process.platform}-${process.arch}. ` +
      `Import from "viem" instead, or reinstall dependencies without --omit=optional so the envio-${process.platform}-${process.arch} package is installed.`,
  );
};

export const native = load();

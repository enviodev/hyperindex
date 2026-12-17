// envio/viem is viem: the same export names, and each function it replaces
// keeps viem's name and arity.
import * as viem from "viem";
import * as envio from "envio/viem";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { expect, test } from "vitest";
import { overridden } from "./differential.ts";

const require = createRequire(import.meta.url);

test("exports the same names as viem", () => {
  expect(Object.keys(envio).sort()).toEqual(Object.keys(viem).sort());
});

test("each replaced function keeps viem's name and arity", () => {
  const shape = (m: any) => overridden().map((k) => ({ k, type: typeof m[k], name: m[k]?.name, length: m[k]?.length }));
  expect(shape(envio)).toEqual(shape(viem));
});

test("vendors the viem version this package tests against", () => {
  const vendored = JSON.parse(readFileSync(require.resolve("envio/viem/vendor/stamp.json"), "utf8")).viem;
  expect(vendored).toBe(require("viem/package.json").version);
});

test("each viem subpath but viem/window is envio/viem/<subpath>, with the same export names", async () => {
  const subpaths = Object.keys(require("viem/package.json").exports).filter(
    (subpath) => subpath.startsWith("./") && subpath !== "./package.json" && subpath !== "./window",
  );
  const names = async (specifier: string) => Object.keys(await import(specifier)).sort();
  const exportsOf = async (prefix: string) =>
    Object.fromEntries(await Promise.all(subpaths.map(async (subpath) => [subpath, await names(`${prefix}/${subpath.slice(2)}`)])));
  expect(await exportsOf("envio/viem")).toEqual(await exportsOf("viem"));
});

test("loads its addon from the platform packages envio loads its own from, in the same order", async () => {
  const { addonCandidates } = await import("envio/viem/native.js");
  const Core = await import("envio/src/Core.res.mjs");
  const hosts = [
    ["linux", "x64", true],
    ["linux", "x64", false],
    ["linux", "arm64", true],
    ["darwin", "x64", false],
    ["darwin", "arm64", false],
    ["win32", "x64", false],
  ] as const;
  expect(hosts.map(([platform, arch, glibc]) => addonCandidates(platform, arch, glibc))).toEqual(
    hosts.map(([platform, arch, glibc]) => Core.addonCandidates(platform, arch, glibc)),
  );
});

test("bundled without its platform package, it names the ways to its binary, and reads with ENVIO_VIEM_ADDON", async () => {
  const { addonCandidates } = await import("envio/viem/native.js");
  const glibc = Boolean((process.report?.getReport() as any).header.glibcVersionRuntime);
  const [pkg] = addonCandidates(process.platform, process.arch, process.platform === "linux" && glibc);
  // The binary this run loaded: a checkout's build, or the installed
  // package's, which resolves from envio's own place, as native.js does.
  const addon = process.env.ENVIO_VIEM_ADDON ?? createRequire(require.resolve("envio/viem/native.js")).resolve(`${pkg}/viem.node`);
  const dir = mkdtempSync(join(tmpdir(), "envio-viem-bundle-"));
  try {
    const app = join(dir, "app.mjs");
    await esbuild.build({
      stdin: { contents: `import { keccak256 } from "envio/viem"; console.log(keccak256("0x01"));`, resolveDir: dirname(fileURLToPath(import.meta.url)) },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: app,
      logLevel: "silent",
    });
    const run = (env: Record<string, string>) => {
      const { ENVIO_VIEM_ADDON, ...inherited } = process.env;
      const { stdout, stderr } = spawnSync(process.execPath, [app], { cwd: dir, env: { ...inherited, ...env }, encoding: "utf8" });
      return stdout.trim() || /^Error: (.*)$/m.exec(stderr)?.[1];
    };
    expect({ without: run({}), with: run({ ENVIO_VIEM_ADDON: addon }) }).toEqual({
      without:
        `envio/viem can't find its native binary, which the ${pkg} package holds. Install dependencies without --omit=optional so that it is installed. ` +
        `In a bundle, keep "envio" external (esbuild: --external:envio), or set ENVIO_VIEM_ADDON to the path of ${pkg}/viem.node.`,
      with: viem.keccak256("0x01"),
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

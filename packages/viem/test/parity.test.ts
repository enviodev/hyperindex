// envio/viem is viem: the same export names, and each function it replaces
// keeps viem's name and arity.
import * as viem from "viem";
import * as envio from "envio/viem";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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

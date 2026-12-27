import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, inject, test } from "vitest";
import { isInShare } from "./check.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const inFile = join(ROOT, ".env");
const KEY = process.env["ENVIO_API_TOKEN"] ?? (existsSync(inFile) ? /^ENVIO_API_TOKEN=(\S+)/m.exec(readFileSync(inFile, "utf8"))?.[1] : undefined);
/** What must not be in there, by why. Never the thing itself, or a failure would print it. */
const MUST_NOT = {
  "the way in for tests": (text: string) => /wholeProbe|wholeClock|wholeLooks|wholeLettering|autopilot/.test(text),
  "somebody's key for the live chain": (text: string) => (KEY ? text.includes(KEY) : false),
};

test.runIf(isInShare())("what is published has no way in for tests, and no key", () => {
  const folder = join(inject("folder"), "published");
  execFileSync(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--outDir", folder, "--emptyOutDir", "--logLevel", "warn"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
  const files = globSync("**/*.{js,html,css,json}", { cwd: folder });
  const found = files.flatMap((file) => {
    const text = readFileSync(join(folder, file), "utf8");
    return Object.entries(MUST_NOT).flatMap(([what, isIn]) => (isIn(text) ? [`${what} is in ${file}`] : []));
  });
  expect({ hasScripts: files.some((file) => file.endsWith(".js")), found }).toEqual({ hasScripts: true, found: [] });
});

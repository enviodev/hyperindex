// What the build brings along for whoever hosts it, and what the instructions tell them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { POLICY } from "../server/policy.ts";
import { licences } from "../src/together/licences.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

test("everything of somebody else's in the build has its notice there", () => {
  let text = "";
  const { generateBundle } = licences() as unknown as { generateBundle(this: unknown): void };
  generateBundle.call({ emitFile: ({ source }: { source: string }) => (text = source) });
  const { dependencies } = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
  // These two run on the player's computer and aren't in the build.
  const inBuild = Object.keys(dependencies).filter((name) => !["envio", "postgres"].includes(name));
  const missing = [...inBuild, "meshoptimizer"].filter((name) => !text.includes(readFileSync(join(ROOT, "node_modules", name, name === "meshoptimizer" ? "LICENSE.md" : "LICENSE"), "utf8").trim()));
  expect(missing).toEqual([]);
});

test("the instructions give hosts the policy that the game is played with here", () => {
  expect(read("docs/HOSTING.md")).toContain(`\n${POLICY}\n`);
});

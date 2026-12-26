// What the build brings along for whoever hosts it, and what the instructions tell them.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { POLICY } from "../server/policy.ts";
import { licences } from "../src/together/licences.ts";
import { voicesProblem } from "../src/together/recorded-voices.ts";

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

test("a build without its voices stops, and says what is missing", () => {
  const folder = mkdtempSync(join(tmpdir(), "voices-"));
  const none = voicesProblem(folder);
  writeFileSync(join(folder, "voices.json"), JSON.stringify({ cabin: {}, dao: {} }));
  writeFileSync(join(folder, "dao.mp3"), "");
  const one = voicesProblem(folder);
  writeFileSync(join(folder, "cabin.mp3"), "");
  const all = voicesProblem(folder);
  rmSync(folder, { recursive: true });
  const mend = "Get public/audio from the repository, or run pnpm record:voices, and build again.";
  expect({ none, one, all }).toEqual({ none: `The voices are missing: there is no public/audio/voices.json. ${mend}`, one: `Some voices are missing: public/audio/cabin.mp3. ${mend}`, all: null });
});

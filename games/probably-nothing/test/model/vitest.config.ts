import { defineConfig } from "vitest/config";

/** Whole places, worked out without a browser: `pnpm test:model`. Each file has a page of its own. `MODEL` runs one of the others here: the scripts ask for `*.show.ts`, which only tell something, and `late` is what takes too long for every change. */
const files = { check: "**/*.check.ts", late: "**/*.late.ts", show: "**/*.show.ts" };
const { MODEL = "check" } = process.env;
if (!(MODEL in files)) throw new Error(`MODEL=${MODEL} means nothing here. It is one of: ${Object.keys(files).join(", ")}.`);

export default defineConfig({
  test: { root: new URL("../..", import.meta.url).pathname, include: [`test/model/${files[MODEL as keyof typeof files]}`], testTimeout: MODEL === "check" ? 300_000 : 1_200_000, hookTimeout: 60_000, ...(MODEL === "check" && { globalSetup: ["test/model/not-too-slow.ts"], setupFiles: ["test/model/says-what-it-used.ts"] }) },
});

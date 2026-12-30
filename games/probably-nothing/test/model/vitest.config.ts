import { defineConfig } from "vitest/config";

/** Whole places, worked out without a browser: `pnpm test:model`. Each file has a page of its own. */
export default defineConfig({
  test: { root: new URL("../..", import.meta.url).pathname, include: ["test/model/**/*.check.ts"], testTimeout: 120_000, hookTimeout: 60_000 },
});

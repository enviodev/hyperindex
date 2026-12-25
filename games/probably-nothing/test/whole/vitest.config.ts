import { join } from "node:path";
import { defineConfig } from "vitest/config";

const MINUTES = 60_000;

/** `pnpm test:whole [part of a file's name]`. `pnpm test` leaves these out, because they take minutes and a browser. */
export default defineConfig({
  root: join(import.meta.dirname, "../.."),
  test: {
    include: ["test/whole/**/*.check.ts"],
    globalSetup: "test/whole/build-and-serve.ts",
    reporters: ["default", "./test/whole/report.ts"],
    // One page at a time: each needs a gigabyte.
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 30 * MINUTES,
    hookTimeout: 5 * MINUTES,
  },
});

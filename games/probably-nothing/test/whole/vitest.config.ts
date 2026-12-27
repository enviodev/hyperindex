import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const MINUTES = 60_000;
/** Every file is played in so many shares, side by side here and each on a machine of its own in .github/workflows/play-all.yml. An odd number, for every other check is by touch, which is quicker. */
const SHARES = 7;
/** A page keeps a core busy, and what draws it a part of another one. It needs a gigabyte, and the browser and its checks one more. */
const PAGES = Math.max(1, Math.min(Math.floor(availableParallelism() * 0.75), Math.floor(totalmem() / 2 ** 31)));

/** `pnpm test:whole [part of a file's name]`. `pnpm test` leaves these out, because they take minutes and a browser. */
export default defineConfig({
  root: join(import.meta.dirname, "../.."),
  test: {
    globalSetup: "test/whole/build-and-serve.ts",
    reporters: ["default", "./test/whole/report.ts"],
    maxWorkers: PAGES,
    projects: Array.from({ length: SHARES }, (_, nth) => ({
      test: {
        name: `share-${nth + 1}`,
        include: ["test/whole/**/*.check.ts"],
        provide: { share: { nth, of: SHARES } },
        testTimeout: 30 * MINUTES,
        hookTimeout: 5 * MINUTES,
      },
    })),
  },
});

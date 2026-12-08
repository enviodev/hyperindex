import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Every case runs envio, and a project case also runs tsc and vitest.
    testTimeout: 60_000,
    // Each case runs in processes and directories of its own.
    sequence: { concurrent: true },
    globalSetup: ["src/globalSetup.ts"],
    env: {
      // The addon globalSetup built, so each envio run here skips the cargo
      // build a checkout's envio otherwise starts with. An installed envio
      // loads its own platform package and ignores it.
      ENVIO_DEV_ADDON: path.join(repoRoot, "target", "debug", "envio.node"),
    },
  },
});

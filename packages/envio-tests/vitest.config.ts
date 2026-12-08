import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// CI names the prebuilt addon; locally globalSetup builds this one.
const devAddon =
  process.env.ENVIO_DEV_ADDON ?? path.join(repoRoot, "target", "debug", "envio.node");

export default defineConfig({
  test: {
    include: ["test/**/*_test.res.mjs", "test/**/*.test.ts"],
    exclude: ["test/helpers/**"],
    // Files run in parallel: every scenario indexer gets a Postgres schema of
    // its own (see IndexerRunner.run). Tests within a file stay sequential —
    // the handler registration a scenario activates is process-global.
    sequence: {
      concurrent: false,
    },
    pool: "forks",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ["test/helpers/globalSetup.ts", "test/helpers/GlobalSetup.res.mjs"],
    env: {
      ENVIO_DEV_ADDON: devAddon,
      // No Hasura runs beside the tests, and a run with Hasura on refuses to
      // start without one. The Hasura test turns it on against its own mock.
      ENVIO_HASURA: "false",
    },
    passWithNoTests: true,
    server: {
      deps: {
        // Externalize non-test files so they load via native Node.js ESM,
        // preventing dual module cache between vite and native import()
        external: [/^(?!.*\.test\.)(?!.*_test\.)(?!.*\/test\/).*$/i],
      },
    },
  },
});

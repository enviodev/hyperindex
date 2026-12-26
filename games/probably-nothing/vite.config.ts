import { join } from "node:path";
import { defineConfig } from "vitest/config";
import { licences } from "./src/together/licences.ts";
import { pageHead } from "./src/together/page-head.ts";
import { recordedVoices } from "./src/together/recorded-voices.ts";

export default defineConfig({
  // Relative, so the build also works when it is hosted under a path.
  base: "./",
  plugins: [recordedVoices(), pageHead(), licences()],
  // Set by scripts that photograph the game while its source is being edited.
  server: { hmr: !process.env["NO_RELOAD"] },
  // The long ones are over in two seconds on a quiet machine. Those that run tests are small, and never quiet.
  test: { testTimeout: 30_000 },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1500,
    // The game, and the wooden machine by itself for a frame in somebody else's page.
    rolldownOptions: { input: ["index.html", "machine.html"].map((page) => join(import.meta.dirname, page)) },
  },
});

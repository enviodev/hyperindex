import { defineConfig } from "vite";

export default defineConfig({
  // Relative, so the build also works when it is hosted under a path.
  base: "./",
  // Set by scripts that photograph the game while its source is being edited.
  server: { hmr: !process.env["NO_RELOAD"] },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});

import { defineConfig } from "vitest/config";

/** ./model-moments.ts needs the page that vitest makes for it. */
export default defineConfig({ test: { root: new URL("../..", import.meta.url).pathname, include: ["test/whole/model-moments.ts"], testTimeout: 600_000, hookTimeout: 60_000 } });

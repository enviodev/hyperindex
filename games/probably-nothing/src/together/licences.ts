import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** Everything of somebody else's that is in the build, and the file with their notice. Most of them ask for it in every copy. */
const NOTICES = {
  "three.js": "three/LICENSE",
  "cannon-es": "cannon-es/LICENSE",
  Rapier: "@dimforge/rapier3d-simd/LICENSE",
  meshoptimizer: "meshoptimizer/LICENSE.md",
  "Patrick Hand": "@fontsource/patrick-hand/LICENSE",
  "Barlow Condensed": "@fontsource/barlow-condensed/LICENSE",
  "Courier Prime": "@fontsource/courier-prime/LICENSE",
  "IBM Plex Mono": "@fontsource/ibm-plex-mono/LICENSE",
};

/** Puts `licenses.txt` beside the pages. */
export function licences(): Plugin {
  return {
    name: "licences",
    apply: "build",
    generateBundle() {
      const source = Object.entries(NOTICES).map(([name, file]) => `${name}\n\n${readFileSync(join(import.meta.dirname, "../../node_modules", file), "utf8").trim()}\n`).join(`\n${"-".repeat(72)}\n\n`);
      this.emitFile({ type: "asset", fileName: "licenses.txt", source });
    },
  };
}

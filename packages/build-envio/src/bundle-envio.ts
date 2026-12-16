/**
 * Bundles envio's own JavaScript in a built artifact: the ReScript output
 * under src/ (about 150 modules) and the npm packages it imports become
 * `src/index.mjs` (what `import "envio"` loads), `src/Bin.res.mjs` (what
 * `bin.mjs` starts) and the chunks they share, so a process loads a handful
 * of files instead of every module. `import("envio")` takes about 28 ms
 * instead of 65.
 *
 * Every output sits directly in src/, where the modules it replaces were
 * written to run from: Core finds the package two directories up from its own
 * file and reads `../package.json`, and TsModuleHooks resolves
 * `./bigdecimal/BigDecimal.js` from its own URL. BigDecimal.js stays its own
 * file, imported by path, because those hooks hand that same file to a
 * project's `bignumber.js` imports: one class for both.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { bundle, filesUnder } from "./vendoring.ts";

/** What src/ keeps beside the bundle: files imported by path, and declarations. */
const KEPT_IN_SRC = new Set([
  // bin.mjs checks the Node version with it before anything else loads.
  "NodeVersion.mjs",
  path.join("bigdecimal", "BigDecimal.js"),
]);

/**
 * Replaces the artifact's src/ modules and index.js with the bundle built
 * from `envioDir`, whose src/ holds the compiled ReScript.
 */
export async function bundleEnvio(
  artifactDir: string,
  envioDir: string,
): Promise<void> {
  const srcDir = path.join(artifactDir, "src");
  for (const file of filesUnder(
    srcDir,
    (name) => !KEPT_IN_SRC.has(name) && !name.endsWith(".d.ts"),
  )) {
    if (fs.statSync(file).isFile()) fs.rmSync(file);
  }

  await bundle({
    fromDir: envioDir,
    entryPoints: [
      { in: "./index.js", out: "index" },
      { in: "./src/Bin.res.mjs", out: "Bin.res" },
    ],
    outdir: srcDir,
    outExtension: ".mjs",
    // No subdirectory: every output must sit where src/'s modules did.
    chunkNames: "chunk-[hash]",
    // The project's own test runner, for createTestIndexer's vitest helpers.
    external: ["vitest"],
    plugins: [
      {
        name: "envio-big-decimal-by-path",
        setup(build) {
          build.onResolve({ filter: /(^|\/)BigDecimal\.js$/ }, () => ({
            path: "./bigdecimal/BigDecimal.js",
            external: true,
          }));
        },
      },
    ],
  });

  // Removing modules leaves their directories behind; drop the empty ones.
  const removeEmpty = (dir: string): boolean => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) removeEmpty(path.join(dir, entry.name));
    }
    if (fs.readdirSync(dir).length > 0) return false;
    fs.rmdirSync(dir);
    return true;
  };
  removeEmpty(srcDir);

  fs.writeFileSync(
    path.join(artifactDir, "index.js"),
    '// envio\'s modules are bundled into src/ (packages/build-envio/src/bundle-envio.ts).\nexport * from "./src/index.mjs";\n',
  );
}

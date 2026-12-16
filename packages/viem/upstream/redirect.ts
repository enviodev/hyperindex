// A vite plugin that runs viem's tests against envio/viem: a test file that
// imports a viem source module exporting an overridden function gets that
// module with the overridden names taken from envio/viem instead.

import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { Plugin } from "vitest/config";
import type { Skip } from "./skips.ts";
import { valueExports } from "./viemSource.ts";

const virtualPrefix = "\0envio-viem-upstream:";

const isTestFile = (id: string) => id.endsWith(".test.ts");

// viem's test aliases (test/vitest.config.ts and test/tsconfig.json in its
// repository), applied to importers inside the checkout only: envio/viem's
// own `import "viem"` must reach the npm package.
const aliasTarget = (sourceRoot: string, specifier: string): string | undefined => {
  if (specifier === "viem") return join(sourceRoot, "src", "index.ts");
  if (specifier.startsWith("viem/")) return join(sourceRoot, "src", specifier.slice("viem/".length), "index.ts");
  if (specifier.startsWith("~test/")) return join(sourceRoot, "test", "src", specifier.slice("~test/".length));
  if (specifier.startsWith("~contracts/")) return join(sourceRoot, "contracts", specifier.slice("~contracts/".length));
  return undefined;
};

export const redirectToEnvioViem = (options: {
  sourceRoot: string;
  overridden: string[];
  envioViemPath: string;
  /** viem's own `viem` package, whose dependencies the source imports. */
  npmViemEntry: string;
  /** Where each error class of the vendored viem can be imported from, by class name. */
  vendoredErrorClasses: Map<string, { file: string; exportName: string }>;
  skips: Skip[];
}): Plugin => {
  const { sourceRoot, envioViemPath, npmViemEntry, vendoredErrorClasses } = options;
  const overridden = new Set(options.overridden);
  const insideSource = (id: string) => id.startsWith(sourceRoot + sep);

  // envio/viem's fallbacks throw the error classes of the viem vendored into
  // it, so a test's `toThrowError(SomeError)` must get those classes, not the
  // checkout's: a class `src/errors/x.ts` defines is taken from the vendored
  // bundle.
  const errorsRoot = join(sourceRoot, "src", "errors") + sep;
  const errorClassesCache = new Map<string, string[]>();
  const errorClasses = (file: string) => {
    let names = errorClassesCache.get(file);
    if (names === undefined) {
      const code = file.startsWith(errorsRoot) ? readFileSync(file, "utf8") : "";
      names = valueExports(code)
        .map((entry) => entry.name)
        .filter((name) => vendoredErrorClasses.has(name) && new RegExp(`^export class ${name}\\b`, "m").test(code));
      errorClassesCache.set(file, names);
    }
    return names;
  };

  const overriddenExportsCache = new Map<string, string[]>();
  const overriddenExports = (file: string) => {
    let names = overriddenExportsCache.get(file);
    if (names === undefined) {
      names = valueExports(readFileSync(file, "utf8"))
        .map((entry) => entry.name)
        .filter((name) => overridden.has(name));
      overriddenExportsCache.set(file, names);
    }
    return names;
  };

  return {
    name: "envio-viem-upstream-redirect",
    enforce: "pre",
    async resolveId(specifier, importer) {
      if (!importer || !insideSource(importer)) return null;
      const aliased = aliasTarget(sourceRoot, specifier);
      let resolved = await this.resolve(aliased ?? specifier, importer, { skipSelf: true });
      // The checkout has no node_modules: its dependencies (ox, @noble/*,
      // abitype, ...) come from the npm viem package of the same version.
      if (!resolved && !aliased && !specifier.startsWith(".") && !specifier.startsWith("/")) {
        resolved = await this.resolve(specifier, npmViemEntry, { skipSelf: true });
      }
      if (!resolved) return null;
      const file = resolved.id.split("?")[0];
      if (isTestFile(importer) && insideSource(file) && file.endsWith(".ts") && (overriddenExports(file).length > 0 || errorClasses(file).length > 0)) {
        return virtualPrefix + file;
      }
      return resolved;
    },
    load(id) {
      if (!id.startsWith(virtualPrefix)) return null;
      const file = id.slice(virtualPrefix.length);
      // An explicit export takes precedence over the same name from `export *`.
      const lines = [`export * from ${JSON.stringify(file)};`];
      const names = overriddenExports(file);
      if (names.length > 0) lines.push(`export { ${names.join(", ")} } from ${JSON.stringify(envioViemPath)};`);
      const classes = errorClasses(file);
      for (const name of classes) {
        const { file: from, exportName } = vendoredErrorClasses.get(name)!;
        lines.push(`export { ${exportName} as ${name} } from ${JSON.stringify(from)};`);
      }
      return lines.join("\n");
    },
    transform(code, id) {
      if (!insideSource(id) || !isTestFile(id)) return null;
      const file = id.slice(sourceRoot.length + 1);
      const fileSkips = options.skips.filter((skip) => skip.file === file);
      if (fileSkips.length === 0) return null;
      let transformed = code;
      for (const skip of fileSkips) {
        const title = skip.test.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const call = new RegExp(`\\b(test|it)\\((\\s*)(['"\`])${title}\\3`);
        if (!call.test(transformed)) {
          throw new Error(`upstream/skips.ts names "${skip.test}" in ${file}, which has no such test: remove or correct the entry.`);
        }
        transformed = transformed.replace(call, "$1.skip($2$3" + skip.test.replace(/\$/g, "$$$$") + "$3");
      }
      return { code: transformed, map: null };
    },
  };
};

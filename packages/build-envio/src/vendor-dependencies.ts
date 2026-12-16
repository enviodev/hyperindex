/**
 * Bundles envio's npm dependencies (its package.json `dependencies`:
 * @rescript/runtime, rescript-schema, dotenv) into a built artifact, so the
 * published package depends on nothing:
 *
 * - `src/vendor/js/`: each module the artifact's JavaScript imports from them,
 *   as one ES module sharing chunks, so every importer shares one instance;
 * - `src/vendor/types/`: the declarations of those its `.d.ts` files import;
 * - `src/vendor/licenses/`: the license of each bundled package;
 *
 * and rewrites those imports to relative paths. envio's own files keep their
 * paths, so `import.meta.url` lookups and the module hooks still find them.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  bareSpecifiers,
  bundle,
  declarationOf,
  filesUnder,
  packageClosure,
  packageNameOf,
  readJson,
  relativeSpecifier,
  rewriteSpecifiers,
  vendoredPath,
  vendorLicenses,
  vendorTypes,
  type PackageJson,
} from "./vendoring.ts";

const isJavaScript = (file: string) => /\.(m?js)$/.test(file);
const isDeclaration = (file: string) => file.endsWith(".d.ts");

/** envio's own modules in `artifactDir`; viem/vendor is already self-contained. */
const ownFiles = (artifactDir: string, keep: (file: string) => boolean): string[] =>
  filesUnder(artifactDir, (file) => keep(file) && !file.startsWith(path.join("viem", "vendor")) && !file.startsWith(path.join("src", "vendor")));

/** The bundle's file name for a specifier: `@rescript/runtime/lib/es6/Stdlib_Array.js` → `@rescript/runtime/lib/es6/Stdlib_Array`. */
const bundleName = (specifier: string): string => {
  const name = specifier.replace(/\.m?js$/, "");
  return name === packageNameOf(specifier) ? `${name}/index` : name;
};

/**
 * Vendors the packages `envioDir`'s package.json lists as `dependencies` into
 * `artifactDir`, built from `envioDir`. Returns the names it vendored.
 */
export async function vendorDependencies(artifactDir: string, envioDir: string): Promise<string[]> {
  const names = Object.keys(readJson<PackageJson>(path.join(envioDir, "package.json")).dependencies ?? {});
  if (names.length === 0) return [];
  const packages = packageClosure(names, envioDir);
  const isVendored = (specifier: string) => packages.has(packageNameOf(specifier));
  const vendorDir = path.join(artifactDir, "src", "vendor");
  const jsDir = path.join(vendorDir, "js");
  const typesDir = path.join(vendorDir, "types");

  const codeFiles = ownFiles(artifactDir, isJavaScript);
  const specifiers = [
    ...new Set(codeFiles.flatMap((file) => bareSpecifiers(fs.readFileSync(file, "utf8")).filter(isVendored))),
  ].sort();
  await bundle({
    fromDir: envioDir,
    entryPoints: specifiers.map((specifier) => ({ in: specifier, out: bundleName(specifier) })),
    outdir: jsDir,
  });
  for (const file of codeFiles) {
    const code = fs.readFileSync(file, "utf8");
    const rewritten = rewriteSpecifiers(code, (specifier) =>
      specifiers.includes(specifier) ? relativeSpecifier(file, path.join(jsDir, `${bundleName(specifier)}.js`)) : undefined,
    );
    if (rewritten !== code) fs.writeFileSync(file, rewritten);
  }

  const declarationFiles = ownFiles(artifactDir, isDeclaration);
  const typed = new Map(
    [...packages].filter(([name]) =>
      declarationFiles.some((file) => bareSpecifiers(fs.readFileSync(file, "utf8")).some((specifier) => packageNameOf(specifier) === name)),
    ),
  );
  vendorTypes(typed, typesDir);
  for (const file of declarationFiles) {
    const code = fs.readFileSync(file, "utf8");
    const rewritten = rewriteSpecifiers(code, (specifier) => {
      if (!isVendored(specifier)) return undefined;
      const declaration = declarationOf(specifier, typed);
      if (declaration === undefined) throw new Error(`${file} imports ${specifier}, which declares no types to vendor`);
      return relativeSpecifier(file, vendoredPath(declaration, typed, typesDir));
    });
    if (rewritten !== code) fs.writeFileSync(file, rewritten);
  }

  vendorLicenses(packages, path.join(vendorDir, "licenses"));
  return names;
}

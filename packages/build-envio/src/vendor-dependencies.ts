/**
 * The declarations and licenses of envio's npm dependencies (its package.json
 * `dependencies`: @rescript/runtime, rescript-schema, dotenv) for a built
 * artifact, whose code bundle-envio.ts has bundled in, so the published
 * package depends on nothing:
 *
 * - `src/vendor/types/`: the declarations of those its `.d.ts` files import
 *   (rescript-schema's, behind `S`), with those imports rewritten to them;
 * - `src/vendor/licenses/`: the license of each bundled package.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import {
  bareSpecifiers,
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

const isDeclaration = (file: string) => file.endsWith(".d.ts");

/** envio's own modules in `artifactDir`; viem/vendor is already self-contained. */
const ownFiles = (
  artifactDir: string,
  keep: (file: string) => boolean,
): string[] =>
  filesUnder(
    artifactDir,
    (file) =>
      keep(file) &&
      !file.startsWith(path.join("viem", "vendor")) &&
      !file.startsWith(path.join("src", "vendor")),
  );

/**
 * Vendors the declarations and licenses of the packages `envioDir`'s
 * package.json lists as `dependencies` into `artifactDir`. Returns their names.
 */
export function vendorDependencies(
  artifactDir: string,
  envioDir: string,
): string[] {
  const names = Object.keys(
    readJson<PackageJson>(path.join(envioDir, "package.json")).dependencies ??
      {},
  );
  if (names.length === 0) return [];
  const packages = packageClosure(names, envioDir);
  const isVendored = (specifier: string) =>
    packages.has(packageNameOf(specifier));
  const vendorDir = path.join(artifactDir, "src", "vendor");
  const typesDir = path.join(vendorDir, "types");

  const declarationFiles = ownFiles(artifactDir, isDeclaration);
  const typed = new Map(
    [...packages].filter(([name]) =>
      declarationFiles.some((file) =>
        bareSpecifiers(fs.readFileSync(file, "utf8")).some(
          (specifier) => packageNameOf(specifier) === name,
        ),
      ),
    ),
  );
  vendorTypes(typed, typesDir);
  for (const file of declarationFiles) {
    const code = fs.readFileSync(file, "utf8");
    const rewritten = rewriteSpecifiers(code, (specifier) => {
      if (!isVendored(specifier)) return undefined;
      const declaration = declarationOf(specifier, typed);
      if (declaration === undefined)
        throw new Error(
          `${file} imports ${specifier}, which declares no types to vendor`,
        );
      return relativeSpecifier(
        file,
        vendoredPath(declaration, typed, typesDir),
      );
    });
    if (rewritten !== code) fs.writeFileSync(file, rewritten);
  }

  vendorLicenses(packages, path.join(vendorDir, "licenses"));
  return names;
}

#!/usr/bin/env node
/**
 * Verifies that a built envio artifact directory is complete and correct.
 *
 * Usage:
 *   node src/verify-artifact.ts <artifact-dir>
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { builtinModules } from "node:module";
import {
  ENVIO_DIR,
  isRescriptSource,
  readPublishFiles,
} from "./build-artifact.ts";
import { bareSpecifiers, packageNameOf } from "./vendoring.ts";

// License files that must ship inside the licenses/ directory.
const REQUIRED_LICENSES = [
  "licenses/EULA.md",
  "licenses/LICENSE.md",
  "licenses/CLA.md",
  "licenses/README.md",
];

// Some .res.mjs files that must exist (proves ReScript compiled)
// envio's modules are bundled (bundle-envio.ts) into these entries, which
// import BigDecimal.js as a file of its own.
const REQUIRED_COMPILED = [
  "src/index.mjs",
  "src/Bin.res.mjs",
  "src/bigdecimal/BigDecimal.js",
];

// Imports a bundled module may make of what the artifact does not ship, as
// the npm package it bundles does: ws (in envio/viem) loads its optional
// native speedups in a try/catch, and envio/viem/tempo needs mppx, an optional
// peer dependency of viem, for its payment actions.
const OPTIONAL_IMPORTS = new Set(["bufferutil", "utf-8-validate", "mppx"]);

// envio/viem's vendored viem (vendor-viem.ts): its code, types and licenses.
const REQUIRED_VENDORED_VIEM = [
  "viem/vendor/js/index.js",
  "viem/vendor/types/entries/index.d.ts",
  "viem/vendor/licenses",
];

/**
 * Lists what is wrong with the artifact in `dir`, empty when it is complete.
 * What it must ship is read from the source package, `envioDir`, not from the
 * artifact's own package.json, so a bad build can't approve itself.
 */
export function verifyArtifact(
  dir: string,
  envioDir: string = ENVIO_DIR,
): string[] {
  const errors: string[] = [];
  const requiredFiles = [
    ...readPublishFiles(envioDir),
    "package.json",
    "README.md",
  ];

  // Check all required files/dirs exist
  for (const file of requiredFiles) {
    if (!fs.existsSync(path.join(dir, file))) {
      errors.push(`Missing: ${file}`);
    }
  }

  // Check no unexpected top-level files/dirs leaked in.
  // The native addon ships via the envio-{os}-{arch} platform package,
  // never bundled in the envio package itself.
  const allowed = new Set(requiredFiles);
  for (const entry of fs.readdirSync(dir)) {
    if (!allowed.has(entry)) {
      errors.push(`Unexpected file in artifact: ${entry}`);
    }
  }

  // Check license files shipped inside licenses/
  for (const file of REQUIRED_LICENSES) {
    if (!fs.existsSync(path.join(dir, file))) {
      errors.push(`Missing license file: ${file}`);
    }
  }

  // Check compiled ReScript files exist
  for (const file of REQUIRED_COMPILED) {
    if (!fs.existsSync(path.join(dir, file))) {
      errors.push(`Missing compiled file: ${file}`);
    }
  }

  for (const file of REQUIRED_VENDORED_VIEM) {
    if (!fs.existsSync(path.join(dir, file))) {
      errors.push(`Missing vendored viem file: ${file}`);
    }
  }

  for (const file of fs.readdirSync(dir, {
    recursive: true,
    encoding: "utf-8",
  })) {
    if (/\.m?js$/.test(file)) {
      for (const specifier of bareSpecifiers(
        fs.readFileSync(path.join(dir, file), "utf-8"),
      )) {
        const name = packageNameOf(specifier);
        if (!builtinModules.includes(name) && !OPTIONAL_IMPORTS.has(name)) {
          errors.push(
            `${file} imports ${specifier}, which the artifact neither ships nor depends on`,
          );
        }
      }
    }
    // Every module of envio's own is in the bundle (bundle-envio.ts): one file
    // per ReScript module costs a process tens of milliseconds to load.
    if (file.endsWith(".res.mjs") && file !== path.join("src", "Bin.res.mjs")) {
      errors.push(
        `Unbundled module in artifact, bundle-envio.ts should have bundled it: ${file}`,
      );
    }
    if (isRescriptSource(file)) {
      errors.push(
        `ReScript source in artifact, only its compiled .res.mjs should ship: ${file}`,
      );
    }
  }

  // Validate package.json
  const pkgPath = path.join(dir, "package.json");
  if (fs.existsSync(pkgPath)) {
    let pkg: Record<string, unknown> | undefined;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
    } catch (e) {
      errors.push(
        `package.json read/parse error: ${(e as Error).message} for ${pkgPath}`,
      );
    }
    if (pkg) {
      if (pkg.private) errors.push("package.json still has private: true");
      if (pkg.bin !== "./bin.mjs")
        errors.push(`package.json bin is "${pkg.bin}", expected "./bin.mjs"`);
      if (!pkg.optionalDependencies)
        errors.push("package.json missing optionalDependencies");
      if (pkg.dependencies)
        errors.push(
          "package.json has dependencies: the artifact bundles them (vendor-dependencies.ts)",
        );
      if (pkg.devDependencies)
        errors.push("package.json still has devDependencies");
    }
  }

  return errors;
}

function main(): void {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: verify-artifact <artifact-dir>");
    process.exit(1);
  }
  const errors = verifyArtifact(path.resolve(dir));
  if (errors.length > 0) {
    console.error("Artifact verification failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`Artifact verified: ${dir}`);
}

// Only run CLI when executed directly (not imported)
if (process.argv[1]?.endsWith("verify-artifact.ts")) {
  main();
}

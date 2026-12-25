import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build, ENVIO_DIR } from "../src/build-artifact.ts";
import { verifyArtifact } from "../src/verify-artifact.ts";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

// The envio package with one more entry in its package.json `files`: the
// artifact has to follow that list, not a copy of it.
const envioDirWithExtraFile = (): string => {
  const envioDir = makeTempDir("envio-source-");
  const pkg = JSON.parse(fs.readFileSync(path.join(ENVIO_DIR, "package.json"), "utf-8"));
  for (const file of pkg.files) {
    if (fs.existsSync(path.join(ENVIO_DIR, file))) {
      fs.symlinkSync(path.join(ENVIO_DIR, file), path.join(envioDir, file));
    }
  }
  pkg.files = [...pkg.files, "extra.txt"];
  fs.writeFileSync(path.join(envioDir, "package.json"), JSON.stringify(pkg));
  fs.writeFileSync(path.join(envioDir, "extra.txt"), "extra");
  return envioDir;
};

const buildArtifact = (envioDir: string): string => {
  const outDir = makeTempDir("envio-artifact-");
  build({ version: "0.0.1-dev", envioDir, outDir, skipRescript: true });
  return outDir;
};

test("the artifact ships every package.json `files` entry and verifies", () => {
  const envioDir = envioDirWithExtraFile();
  const outDir = buildArtifact(envioDir);

  assert.deepEqual(
    { files: fs.readdirSync(outDir).sort(), errors: verifyArtifact(outDir, envioDir) },
    {
      files: [
        "README.md",
        "bin.mjs",
        "config-record.schema.json",
        "evm.schema.json",
        "extra.txt",
        "fuel.schema.json",
        "index.d.ts",
        "index.js",
        "licenses",
        "package.json",
        "src",
        "svm.schema.json",
      ],
      errors: [],
    }
  );
});

test("verification fails when a package.json `files` entry is missing from the artifact", () => {
  const envioDir = envioDirWithExtraFile();
  const outDir = buildArtifact(envioDir);
  fs.rmSync(path.join(outDir, "extra.txt"));

  assert.deepEqual(verifyArtifact(outDir, envioDir), ["Missing: extra.txt"]);
});

test("a platform package carries the envio licence and its files", () => {
  const outDir = makeTempDir("envio-platform-");
  execFileSync(
    process.execPath,
    [
      path.join(import.meta.dirname, "../build-platform-package.ts"),
      ...["--version", "0.0.1-dev", "--platform", "linux", "--arch", "x64", "--out", outDir],
    ],
    { stdio: "ignore" }
  );

  const envioPkg = JSON.parse(fs.readFileSync(path.join(ENVIO_DIR, "package.json"), "utf-8"));
  assert.deepEqual(
    {
      license: JSON.parse(fs.readFileSync(path.join(outDir, "package.json"), "utf-8")).license,
      files: fs.readdirSync(outDir, { recursive: true, encoding: "utf-8" }).sort(),
    },
    {
      license: envioPkg.license,
      files: [
        "README.md",
        "licenses",
        "licenses/CLA.md",
        "licenses/EULA.md",
        "licenses/LICENSE.md",
        "licenses/README.md",
        "package.json",
      ],
    }
  );
});

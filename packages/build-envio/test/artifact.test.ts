import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { build, ENVIO_DIR } from "../src/build-artifact.ts";
import { verifyArtifact } from "../src/verify-artifact.ts";
import { vendorViem } from "../src/vendor-viem.ts";
import ts from "typescript";

// The artifacts below copy envio's viem/ as it is, vendored viem included.
before(async () => {
  await vendorViem();
});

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
  // The dependencies the build bundles are found from envioDir.
  fs.symlinkSync(path.join(ENVIO_DIR, "node_modules"), path.join(envioDir, "node_modules"));
  pkg.files = [...pkg.files, "extra.txt"];
  fs.writeFileSync(path.join(envioDir, "package.json"), JSON.stringify(pkg));
  fs.writeFileSync(path.join(envioDir, "extra.txt"), "extra");
  return envioDir;
};

const buildArtifact = async (envioDir: string): Promise<string> => {
  const outDir = makeTempDir("envio-artifact-");
  await build({ version: "0.0.1-dev", envioDir, outDir, skipRescript: true, skipVendorViem: true });
  return outDir;
};

test("the artifact ships every package.json `files` entry and verifies", async () => {
  const envioDir = envioDirWithExtraFile();
  const outDir = await buildArtifact(envioDir);

  assert.deepEqual(
    { files: fs.readdirSync(outDir).sort(), errors: verifyArtifact(outDir, envioDir) },
    {
      files: [
        "README.md",
        "bin.mjs",
        "evm.schema.json",
        "extra.txt",
        "fuel.schema.json",
        "index.d.ts",
        "index.js",
        "licenses",
        "package.json",
        "src",
        "svm.schema.json",
        "viem",
      ],
      errors: [],
    }
  );
});

test("verification fails when a package.json `files` entry is missing from the artifact", async () => {
  const envioDir = envioDirWithExtraFile();
  const outDir = await buildArtifact(envioDir);
  fs.rmSync(path.join(outDir, "extra.txt"));

  assert.deepEqual(verifyArtifact(outDir, envioDir), ["Missing: extra.txt"]);
});

test("verification fails when one of envio's modules ships unbundled", async () => {
  const envioDir = envioDirWithExtraFile();
  const outDir = await buildArtifact(envioDir);
  fs.writeFileSync(path.join(outDir, "src", "Stray.res.mjs"), "export {};\n");

  assert.deepEqual(verifyArtifact(outDir, envioDir), [
    `Unbundled module in artifact, bundle-envio.ts should have bundled it: ${path.join("src", "Stray.res.mjs")}`,
  ]);
});

// A project outside the repository with the artifact as its only package,
// strict and with library checking on. Returns its type errors and what its
// index.ts prints.
const runConsumer = (artifactDir: string, source: string): { typeErrors: string; output: unknown } => {
  const project = makeTempDir("envio-consumer-");
  fs.mkdirSync(path.join(project, "node_modules"));
  fs.symlinkSync(artifactDir, path.join(project, "node_modules", "envio"));
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ type: "module" }));
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, module: "nodenext", noEmit: true, types: [] }, files: ["index.ts"] }),
  );
  fs.writeFileSync(path.join(project, "index.ts"), source);
  const tsc = path.join(import.meta.dirname, "..", "node_modules", ".bin", "tsc");
  let typeErrors = "";
  try {
    execFileSync(tsc, ["-p", project], { encoding: "utf-8" });
  } catch (error) {
    typeErrors = (error as { stdout: string }).stdout;
  }
  // Node strips the types.
  const output = JSON.parse(execFileSync(process.execPath, ["index.ts"], { cwd: project, encoding: "utf-8" }));
  return { typeErrors, output };
};

test("envio from the artifact runs and type-checks with no other package installed", async () => {
  const outDir = await buildArtifact(ENVIO_DIR);
  const consumer = runConsumer(
    outDir,
    `import { S } from "envio";

const transferSchema = S.schema({ from: S.string, value: S.bigint });
const transfer: { from: string; value: bigint } = S.parseOrThrow({ from: "0xa", value: "10" }, transferSchema);
// @ts-expect-error value is a bigint
const notABigint: { from: string; value: string } = S.parseOrThrow({ from: "0xa", value: "10" }, transferSchema);
const parseError = (() => {
  try {
    S.parseOrThrow({ from: 1, value: "10" }, transferSchema);
  } catch (error) {
    return (error as Error).message;
  }
})();
const rescriptSchemaFound = await import("rescript-schema" as string).then(() => true, () => false);
console.log(JSON.stringify({ transfer: { ...transfer, value: String(transfer.value) }, parseError, rescriptSchemaFound }));
`,
  );

  assert.deepEqual(
    { consumer, dependencies: JSON.parse(fs.readFileSync(path.join(outDir, "package.json"), "utf-8")).dependencies },
    {
      consumer: {
        typeErrors: "",
        output: {
          transfer: { from: "0xa", value: "10" },
          parseError: 'Failed parsing at ["from"]. Reason: Expected string, received 1',
          rescriptSchemaFound: false,
        },
      },
      dependencies: undefined,
    },
  );
});

// A project outside the repository, where no viem is installed, gets viem and
// its types from envio alone.
test("an error thrown inside bundled code and not caught prints no line longer than the bundle's line limit", async () => {
  const outDir = await buildArtifact(ENVIO_DIR);
  // envio/viem/native.js finds the addon through ENVIO_VIEM_ADDON, which
  // loading it from the checkout sets.
  await import(path.join(ENVIO_DIR, "viem", "native.js"));
  const project = makeTempDir("envio-consumer-");
  fs.mkdirSync(path.join(project, "node_modules"));
  fs.symlinkSync(outDir, path.join(project, "node_modules", "envio"));
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ type: "module" }));
  // parseAbiItem is the vendored viem's: Node prints the bundle's line it throws on.
  fs.writeFileSync(path.join(project, "index.js"), `import { parseAbiItem } from "envio/viem";\nparseAbiItem("nonsense");\n`);
  const stderr = (() => {
    try {
      execFileSync(process.execPath, ["index.js"], { cwd: project, encoding: "utf-8", stdio: "pipe" });
      return "";
    } catch (error) {
      return (error as { stderr: string }).stderr;
    }
  })();

  assert.deepEqual(
    { threw: stderr.includes("UnknownSignatureError: Unknown signature."), longLineLengths: stderr.split("\n").map((line) => line.length).filter((length) => length > 500) },
    { threw: true, longLineLengths: [] },
  );
});

test("envio/viem from the artifact runs and type-checks without viem installed", async () => {
  const outDir = await buildArtifact(ENVIO_DIR);
  // envio/viem/native.js finds the addon through ENVIO_VIEM_ADDON, which
  // loading it from the checkout sets.
  await import(path.join(ENVIO_DIR, "viem", "native.js"));
  const { typeErrors, output } = runConsumer(
    outDir,
    `import { createPublicClient, http, keccak256, type Address, type Hex } from "envio/viem";
import { privateKeyToAccount } from "envio/viem/accounts";
import { mainnet } from "envio/viem/chains";

const chainId: 1 = mainnet.id;
const client = createPublicClient({ chain: mainnet, transport: http("http://127.0.0.1:1") });
const clientChainId: 1 = client.chain.id;
const hash: Hex = keccak256("0x");
// @ts-expect-error keccak256 returns a hex string
const notAHash: number = keccak256("0x");
const account = privateKeyToAccount("0x${"11".repeat(32)}");
const address: Address = account.address;
const signature: Hex = await account.signMessage({ message: "hello" });
const viemFound = await import("viem" as string).then(() => true, () => false);
console.log(JSON.stringify({ chainId, clientChainId, hash, address, signature, viemFound }));
`,
  );

  assert.deepEqual(
    { typeErrors, run: output },
    {
      typeErrors: "",
      run: {
        chainId: 1,
        clientChainId: 1,
        hash: "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
        address: "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A",
        signature:
          "0x9208d5f86a1f5d9c1908dbb42969925675ceb388616fc5b186c248e4967a03e02e9d28a1adcb8cce60ebcef9756dee20522a2987afea3055f4edd8380d425f891b",
        viemFound: false,
      },
    },
  );
});

test("envio/viem ships only the declarations its exports' types reach", () => {
  const exports: Record<string, { types?: string }> = JSON.parse(fs.readFileSync(path.join(ENVIO_DIR, "package.json"), "utf-8")).exports;
  const roots = Object.entries(exports)
    .filter(([subpath, entry]) => subpath.startsWith("./viem") && entry.types !== undefined)
    .map(([, entry]) => path.join(ENVIO_DIR, entry.types!));
  // TypeScript's own resolution, as a consumer's type check loads them.
  const program = ts.createProgram(roots, {
    noEmit: true,
    types: [],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  const loaded = new Set(program.getSourceFiles().map((file) => path.resolve(file.fileName)));
  const typesDir = path.join(ENVIO_DIR, "viem", "vendor", "types");
  const unreached = fs
    .readdirSync(typesDir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".d.ts") && !loaded.has(path.join(typesDir, file)));

  assert.deepEqual(unreached, []);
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

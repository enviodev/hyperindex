import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { build, ENVIO_DIR } from "../src/build-artifact.ts";
import { verifyArtifact } from "../src/verify-artifact.ts";
import { vendorViem } from "../src/vendor-viem.ts";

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

// A project outside the repository, where no viem is installed, gets viem and
// its types from envio alone.
test("envio/viem from the artifact runs and type-checks without viem installed", async () => {
  const outDir = await buildArtifact(ENVIO_DIR);
  const project = makeTempDir("envio-viem-consumer-");
  fs.mkdirSync(path.join(project, "node_modules"));
  fs.symlinkSync(outDir, path.join(project, "node_modules", "envio"));
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ type: "module" }));
  fs.writeFileSync(
    path.join(project, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { strict: true, module: "nodenext", noEmit: true, types: [] }, files: ["index.ts"] }),
  );
  fs.writeFileSync(
    path.join(project, "index.ts"),
    `import { createPublicClient, http, keccak256, type Address, type Hex } from "envio/viem";
import { privateKeyToAccount } from "envio/viem/accounts";
import { mainnet } from "envio/viem/chains";

const chainId: 1 = mainnet.id;
const client = createPublicClient({ chain: mainnet, transport: http("http://127.0.0.1:1") });
const clientChainId: 1 = client.chain.id;
const hash: Hex = keccak256("0x");
// @ts-expect-error keccak256 returns a hex string
const notAHash: number = keccak256("0x");
const address: Address = privateKeyToAccount("0x${"11".repeat(32)}").address;
const viemFound = await import("viem" as string).then(() => true, () => false);
console.log(JSON.stringify({ chainId, clientChainId, hash, address, viemFound }));
`,
  );

  const tsc = path.join(import.meta.dirname, "..", "node_modules", ".bin", "tsc");
  let typeErrors = "";
  try {
    execFileSync(tsc, ["-p", project], { encoding: "utf-8" });
  } catch (error) {
    typeErrors = (error as { stdout: string }).stdout;
  }
  // Node strips the types; envio/viem/native.js finds the addon through
  // ENVIO_VIEM_ADDON, which loading it from the checkout sets.
  await import(path.join(ENVIO_DIR, "viem", "native.js"));
  const output = execFileSync(process.execPath, ["index.ts"], { cwd: project, encoding: "utf-8" });

  assert.deepEqual(
    { typeErrors, run: JSON.parse(output) },
    {
      typeErrors: "",
      run: {
        chainId: 1,
        clientChainId: 1,
        hash: "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
        address: "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A",
        viemFound: false,
      },
    },
  );
});

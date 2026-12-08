import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = path.join(packageDir, "fixtures");
const require = createRequire(import.meta.url);

const installedBin = (packageName: string, command: string) => {
  const packageJsonPath = require.resolve(`${packageName}/package.json`);
  const { bin } = JSON.parse(fs.readFileSync(packageJsonPath, "utf8")) as {
    bin: string | Record<string, string>;
  };
  const relativePath = typeof bin === "string" ? bin : bin[command];
  if (relativePath === undefined) {
    throw new Error(`${packageName} has no \`${command}\` command.`);
  }
  return path.resolve(path.dirname(packageJsonPath), relativePath);
};

// The installed envio, which CI redirects to the published artifact.
const envioBin = installedBin("envio", "envio");
const vitestBin = installedBin("vitest", "vitest");
const tscBin = installedBin("typescript", "tsc");

// What `envio init` writes, so a fixture is type-checked as a new project is.
// The runner adds it and a package.json, so a fixture holds only what its case
// is about.
const projectTsconfig = path.join(
  packageDir,
  "../cli/templates/static/blank_template/typescript/tsconfig.json",
);

export type CommandResult = { exitCode: number; stdout: string; stderr: string };

// The outer run's own variables would make the nested vitest think it is one of
// its workers, and pnpm's would point the nested tools at this package.
const childEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { NO_COLOR: "1" };
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(VITEST|npm_|pnpm_)/i.test(name) || name === "NODE_ENV" || name === "FORCE_COLOR") {
      continue;
    }
    env[name] = value;
  }
  return env;
};

const runNode = (args: string[], cwd: string): Promise<CommandResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: childEnv() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (exitCode) => resolve({ exitCode: exitCode ?? 1, stdout, stderr }));
  });

// The log lines envio prints open with the time of day, the one part of its
// output that differs between runs.
const withoutLogTimes = (output: string) =>
  output.replace(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] /gm, "");

export const runEnvio = async (args: string[], cwd: string): Promise<CommandResult> => {
  const { exitCode, stdout, stderr } = await runNode([envioBin, ...args], cwd);
  return { exitCode, stdout: withoutLogTimes(stdout), stderr: withoutLogTimes(stderr) };
};

// A project directory outside this package, so the nested vitest finds no
// config of ours, with this package's dependencies (envio, vitest, typescript)
// linked in as the project's own.
const withProjectDir = async <T>(name: string, use: (dir: string) => Promise<T>): Promise<T> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `envio-black-box-${name}-`));
  try {
    fs.symlinkSync(path.join(packageDir, "node_modules"), path.join(dir, "node_modules"), "dir");
    return await use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// Runs `envio codegen` on a project made of `files`, keyed by their path in it.
export const runCodegen = (files: Record<string, string>): Promise<CommandResult> =>
  withProjectDir("codegen", async (dir) => {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    }
    return runEnvio(["codegen"], dir);
  });

// What `envio codegen` prints for a project whose config or schema it rejects.
export const rejectedConfig = (message: string): CommandResult => ({
  exitCode: 1,
  stdout: `ERROR: Failed parsing config: ${message}\n\n`,
  stderr: "",
});

export type ProjectResult =
  | { passed: true }
  | { passed: false; step: "codegen" | "typecheck" | "test"; output: string };

// Takes `fixtures/<fixture>` through what a user runs: `envio codegen`, `tsc`
// and `vitest run`, stopping at the first step that fails.
export const runProject = (fixture: string): Promise<ProjectResult> =>
  withProjectDir(fixture, async (dir) => {
    fs.cpSync(path.join(fixturesDir, fixture), dir, { recursive: true });
    fs.copyFileSync(projectTsconfig, path.join(dir, "tsconfig.json"));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: fixture, private: true, type: "module" }),
    );
    const steps = [
      ["codegen", () => runEnvio(["codegen"], dir)],
      ["typecheck", () => runNode([tscBin, "--noEmit"], dir)],
      ["test", () => runNode([vitestBin, "run"], dir)],
    ] as const;
    for (const [step, run] of steps) {
      const { exitCode, stdout, stderr } = await run();
      if (exitCode !== 0) {
        return { passed: false, step, output: stdout + stderr };
      }
    }
    return { passed: true };
  });

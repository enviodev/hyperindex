/**
 * CLI Subprocess Tests
 *
 * Drives the real envio binary against fixture projects that have no codegen
 * output: every command here parses the project files directly.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { runCommand } from "../utils/process.js";
import { config } from "../config.js";

const PROJECT_DIR = path.join(config.rootDir, "packages/e2e-tests/fixtures/cli-project");

// Its own schema, so setup/down can't wipe a schema another test file is
// indexing into while the suite runs in parallel.
const PG_SCHEMA = `envio_test_${Date.now()}_${process.pid}_dbmigrate`;

const runEnvio = (args: string[], env?: Record<string, string>, cwd = PROJECT_DIR) =>
  runCommand(config.envioCommand, [...config.envioArgs, ...args], {
    cwd,
    timeout: 30_000,
    env,
  });

describe("envio config view", () => {
  it("prints the config record as JSON", async () => {
    const result = await runEnvio(["config", "view"]);

    expect({ exitCode: result.exitCode, parsed: JSON.parse(result.stdout) }).toEqual({
      exitCode: 0,
      parsed: {
        name: "cli-project",
        chainIdType: { type: "integer", unsigned: false, bits: 32 },
        ecosystems: [
          {
            type: "evm",
            chains: [
              {
                id: 1,
                startBlock: 1,
                contracts: [
                  { name: "Gravatar", addresses: ["0x2b2f78c5bf6d9c12ee1225d5f374aa91204580c3"] },
                ],
              },
            ],
            contracts: [
              {
                name: "Gravatar",
                events: [
                  {
                    name: "NewGravatar",
                    event:
                      "NewGravatar(uint256 id, address owner, string displayName, string imageUrl)",
                  },
                ],
              },
            ],
          },
        ],
        storages: [{ type: "postgres", columnNameFormat: "original" }],
        tables: [
          {
            name: "Gravatar",
            crossChain: true,
            fields: [
              { name: "id", type: { type: "string" } },
              { name: "owner", type: { type: "string" } },
              { name: "displayName", type: { type: "string" } },
              { name: "imageUrl", type: { type: "string" } },
            ],
            storages: [{ type: "postgres" }],
          },
        ],
      },
    });
  });
});

// The same indexer, written the way each of these envio releases takes it. Every
// release accepted its own directory when it was added: run its `envio codegen`
// on a directory you add or change.
describe("envio config view --envio-version", () => {
  const FIXTURES_DIR = path.join(config.rootDir, "packages/e2e-tests/fixtures/config-view");
  const viewConfig = (directory: string, ...args: string[]) =>
    runEnvio(["config", "view", ...args], undefined, path.join(FIXTURES_DIR, directory));

  it("prints one record whatever version the project is written for", async () => {
    const latest = await viewConfig("latest");
    const record = JSON.parse(latest.stdout);
    const records: Record<string, unknown> = {};
    for (const version of ["2.21.5", "2.32.12", "3.0.0"]) {
      const result = await viewConfig(version, "--envio-version", version);
      records[version] = JSON.parse(result.stdout);
    }

    expect(records).toEqual({ "2.21.5": record, "2.32.12": record, "3.0.0": record });
  });

  it("suggests the upgrade beside the record, only for an older project", async () => {
    const suggestions: Record<string, string[]> = {};
    for (const [directory, ...args] of [
      ["2.32.12", "--envio-version", "2.32.12"],
      ["3.0.0", "--envio-version", "3.0.0"],
      ["latest"],
    ]) {
      const { stderr } = await viewConfig(directory, ...args);
      suggestions[directory] = stderr.split("\n").filter((line) => line.startsWith("Tip:"));
    }

    expect(suggestions).toEqual({
      "2.32.12": [
        "Tip: this project is on envio 2.32.12. Later releases sync faster and fix known issues: https://docs.envio.dev/docs/HyperIndex/migrate-to-v3",
      ],
      "3.0.0": [
        "Tip: this project is on envio 3.0.0. Later releases sync faster and fix known issues: pnpm add envio@latest",
      ],
      latest: [],
    });
  });

  it("refuses a config written for another version", async () => {
    const result = await viewConfig("latest", "--envio-version", "2.32.12");

    expect({ exitCode: result.exitCode, output: result.stdout + result.stderr }).toEqual({
      exitCode: 1,
      output: expect.stringContaining(
        "config.yaml sets `chains`, which envio 2.32.12 doesn't have: it was added in 3.0.0. Use `networks` instead, or upgrade the project to envio 3.0.0 or later."
      ),
    });
  });
});

// Regression test for db-migrate setup/down hanging after the postgres pool's
// idle TCP sockets kept Node's event loop alive. The commands must exit on
// their own, well within the timeout.
describe("envio local db-migrate", () => {
  const dbEnv = {
    ENVIO_PG_PORT: String(config.pgPort),
    ENVIO_PG_SCHEMA: PG_SCHEMA,
    // Hasura isn't reachable in the test environment; without this, retries
    // dominate runtime and obscure whether the process actually exited.
    ENVIO_HASURA: "false",
  };

  it("setup exits cleanly without hanging", async () => {
    const result = await runEnvio(["local", "db-migrate", "setup"], dbEnv);

    expect(result.exitCode, result.stderr).toBe(0);
  });

  it("down exits cleanly without hanging", async () => {
    const result = await runEnvio(["local", "db-migrate", "down"], dbEnv);

    expect(result.exitCode, result.stderr).toBe(0);
  });
});

// The template READMEs don't list prerequisites, so a missing one has to say
// what to install.
describe("Missing prerequisites", () => {
  it("names an unsupported Node.js and how to get a newer one", async () => {
    const preload = path.join(config.rootDir, "packages/e2e-tests/fixtures/preload/node-22.14.mjs");
    const result = await runEnvio(["start"], { NODE_OPTIONS: `--import=${preload}` });

    expect({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: [
        "envio needs Node.js 22.15.0 or newer, and this is Node.js 22.14.0.",
        "Install a newer one from https://nodejs.org/en/download, or with your version manager, for example: nvm install --lts",
        "",
      ].join("\n"),
    });
  });

  // No container engine answers: every socket envio probes is missing, and
  // nothing listens on the Postgres port, so `envio dev` needs one.
  const startDevWithoutContainers = async (pathDirs: string[]) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "envio-no-docker-"));
    return runEnvio(["dev"], {
      HOME: home,
      // A run from the repo would otherwise rebuild the addon with cargo, which
      // this HOME and PATH don't reach. A published envio ignores it.
      ENVIO_DEV_ADDON: path.join(config.rootDir, "target/debug/envio.node"),
      XDG_RUNTIME_DIR: home,
      DOCKER_HOST: `unix://${home}/docker.sock`,
      CONTAINER_HOST: `unix://${home}/podman.sock`,
      PATH: pathDirs.join(path.delimiter),
      ENVIO_PG_PORT: "1",
      ENVIO_HASURA: "false",
      ENVIO_TUI: "false",
    }).finally(() => fs.rmSync(home, { recursive: true, force: true }));
  };

  // The PATH without its Docker and Podman, plus a folder with the named
  // executables.
  const pathWith = (executables: Record<string, string>) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "envio-path-"));
    for (const [name, script] of Object.entries(executables)) {
      fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 });
    }
    const dirs = (process.env.PATH ?? "")
      .split(path.delimiter)
      .filter((dir) => !["docker", "podman"].some((name) => fs.existsSync(path.join(dir, name))));
    return { bin, dirs: [bin, ...dirs] };
  };

  it("says to install Docker or Podman when neither is installed", async () => {
    const { bin, dirs } = pathWith({});
    const result = await startDevWithoutContainers(dirs).finally(() =>
      fs.rmSync(bin, { recursive: true, force: true })
    );

    expect({
      exitCode: result.exitCode,
      explains: `${result.stdout}${result.stderr}`.includes(
        [
          "Neither Docker nor Podman is installed, and envio needs one to run Postgres and Hasura locally.",
          "Install Docker Desktop (https://www.docker.com/products/docker-desktop/) or Podman (https://podman.io/), then run this again.",
          "To use a Postgres you run yourself instead, set ENVIO_PG_HOST.",
        ].join("\n")
      ),
    }).toEqual({ exitCode: 1, explains: true });
  });

  it("says to start Docker when it's installed but not running", async () => {
    const { bin, dirs } = pathWith({ docker: "#!/bin/sh\nexit 1\n" });
    const result = await startDevWithoutContainers(dirs).finally(() =>
      fs.rmSync(bin, { recursive: true, force: true })
    );

    expect({
      exitCode: result.exitCode,
      explains: `${result.stdout}${result.stderr}`.includes(
        "Docker or Podman is installed but isn't running, so envio can't start Postgres and Hasura."
      ),
    }).toEqual({ exitCode: 1, explains: true });
  });
});

describe("TypeScript handler errors", () => {
  it("name the handler's TypeScript source line", async () => {
    const result = await runEnvio(
      ["start"],
      {
        ENVIO_PG_PORT: String(config.pgPort),
        ENVIO_PG_SCHEMA: `envio_test_${Date.now()}_${process.pid}_tshandler`,
        ENVIO_HASURA: "false",
      },
      path.join(config.rootDir, "packages/e2e-tests/fixtures/ts-handler-project")
    );

    expect(`${result.stdout}${result.stderr}`).toMatch(/Throwing\.ts:9:/);
  });
});

describe("TypeScript handler type check", () => {
  const fixtureDir = path.join(config.rootDir, "packages/e2e-tests/fixtures/ts-typecheck-project");
  const fixtureTsconfig = fs.readFileSync(path.join(fixtureDir, "tsconfig.json"), "utf8");
  const e2eModules = path.join(config.rootDir, "packages/e2e-tests/node_modules");

  // The type-error fixture, outside the repo so no parent folder has a
  // tsconfig.json or a typescript package. Its `typescript` is one of the
  // versions e2e-tests installs under an alias.
  const startTypeCheckProject = async ({
    typescript = "typescript",
    copyTypescript = false,
    tsconfig = fixtureTsconfig,
    files = {},
  }: {
    // `null` leaves typescript uninstalled.
    typescript?: string | null;
    // A copy can't resolve the packages installed beside the original, so
    // TypeScript 7 finds no native compiler, as after an install that skipped
    // optional dependencies.
    copyTypescript?: boolean;
    tsconfig?: string | null;
    files?: Record<string, string>;
  }) => {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "envio-typecheck-"));
    fs.cpSync(fixtureDir, projectDir, {
      recursive: true,
      filter: (source) => path.basename(source) !== "tsconfig.json",
    });
    for (const [name, contents] of Object.entries({
      "package.json": '{"type":"module"}',
      ...(tsconfig === null ? {} : { "tsconfig.json": tsconfig }),
      ...files,
    })) {
      fs.writeFileSync(path.join(projectDir, name), contents);
    }
    const modules = path.join(projectDir, "node_modules");
    fs.mkdirSync(modules);
    for (const name of fs.readdirSync(e2eModules)) {
      if (!name.startsWith("typescript") && name !== ".bin") {
        fs.symlinkSync(path.join(e2eModules, name), path.join(modules, name));
      }
    }
    if (typescript !== null) {
      const typescriptDir = fs.realpathSync(path.join(e2eModules, typescript));
      if (copyTypescript) {
        fs.cpSync(typescriptDir, path.join(modules, "typescript"), { recursive: true });
      } else {
        fs.symlinkSync(typescriptDir, path.join(modules, "typescript"));
      }
    }

    const before = fs.readdirSync(projectDir);
    let written: string[] = [];
    const result = await runEnvio(
      ["start"],
      {
        ENVIO_PG_PORT: String(config.pgPort),
        ENVIO_PG_SCHEMA: `envio_test_${Date.now()}_${process.pid}_typecheck`,
        ENVIO_HASURA: "false",
        // A globally installed typescript would otherwise resolve.
        NODE_PATH: "",
      },
      projectDir
    ).finally(() => {
      // What the start itself generates aside, the check writes nothing.
      written = fs
        .readdirSync(projectDir)
        .filter((name) => !before.includes(name) && name !== ".envio" && name !== "envio-env.d.ts");
      fs.rmSync(projectDir, { recursive: true, force: true });
    });
    const output = `${result.stdout}${result.stderr}`;
    return {
      exitCode: result.exitCode,
      // A log message ends where the logger resets its color.
      typeErrors: output.match(/The handler type check found errors[^\x1b]*/)?.[0] ?? null,
      warning: output.match(/Skipped the handler type check[^\x1b]*/)?.[0] ?? null,
      loadedHandlers: output.includes("handler loaded"),
      written,
    };
  };

  const expectedType =
    "The expected type comes from property 'id' which is declared here on type '{ readonly id: string; readonly owner: string; readonly displayName: string; readonly imageUrl: string; }'";
  // The report is what the project's own tsc prints, and TypeScript 7 puts a
  // related location's message beside it rather than under its code.
  const typeErrors = (typescript: string) =>
    [
      "The handler type check found errors. Fix them to start the indexer:",
      "",
      "src/handlers/Gravatar.ts:5:5 - error TS2322: Type 'bigint' is not assignable to type 'string'.",
      "",
      "5     id: event.params.id,",
      "      ~~",
      "",
      ...(typescript === "typescript-7"
        ? [`  .envio/types.d.ts:47:20 - ${expectedType}`, '    47           readonly "id": string;', "                          ~~~~"]
        : ["  .envio/types.d.ts:47:20", '    47           readonly "id": string;', "                          ~~~~", `    ${expectedType}`]),
    ].join("\n");

  // https://github.com/enviodev/hyperindex/issues/1684
  it.each(["typescript-5", "typescript", "typescript-7"])(
    "stops the start before handlers load with %s, reporting only handler files",
    async (typescript) => {
      expect(await startTypeCheckProject({ typescript })).toEqual({
        exitCode: 1,
        typeErrors: typeErrors(typescript),
        warning: null,
        loadedHandlers: false,
        written: [],
      });
    }
  );

  it.each(["typescript-5", "typescript", "typescript-7"])(
    "checks a composite project with %s without writing its build info",
    async (typescript) => {
      const tsconfig = fixtureTsconfig.replace('"noEmit": true', '"composite": true, "outDir": "dist"');

      expect(await startTypeCheckProject({ typescript, tsconfig })).toEqual({
        exitCode: 1,
        typeErrors: typeErrors(typescript),
        warning: null,
        loadedHandlers: false,
        written: [],
      });
    }
  );

  it.each(["typescript-5", "typescript", "typescript-7"])(
    "loads type-correct handlers with %s when the tsconfig.json explains its files",
    async (typescript) => {
      const tsconfig = fixtureTsconfig.replace('"noEmit": true', '"noEmit": true, "explainFiles": true');
      const handler = fs
        .readFileSync(path.join(fixtureDir, "src/handlers/Gravatar.ts"), "utf8")
        .replace("id: event.params.id,", "id: event.params.id.toString(),");

      expect(
        await startTypeCheckProject({ typescript, tsconfig, files: { "src/handlers/Gravatar.ts": handler } })
      ).toEqual({
        exitCode: 1,
        typeErrors: null,
        warning: null,
        loadedHandlers: true,
        written: [],
      });
    }
  );

  // tsc type-checks nothing once any file has a syntax error, so the handler's
  // type error would otherwise go unreported.
  it.each(["typescript-5", "typescript", "typescript-7"])(
    "is skipped with the reason when a syntax error stops %s from type-checking",
    async (typescript) => {
      const result = await startTypeCheckProject({
        typescript,
        files: { "src/lib/broken.ts": "export const broken = ;\n" },
      });

      expect(result).toEqual({
        exitCode: 1,
        typeErrors: null,
        warning: [
          "Skipped the handler type check: tsc can't check the handlers until these errors are fixed:",
          "",
          "src/lib/broken.ts:1:23 - error TS1109: Expression expected.",
          "",
          "1 export const broken = ;",
          "                        ~",
        ].join("\n"),
        loadedHandlers: true,
        written: [],
      });
    }
  );

  // TypeScript 6 deprecates `baseUrl` and 7 removes it, and either error stops
  // tsc from type-checking.
  it.each([
    [
      "typescript",
      [
        `tsconfig.json:22:21 - error TS5101: Option 'baseUrl' is deprecated and will stop functioning in TypeScript 7.0. Specify compilerOption '"ignoreDeprecations": "6.0"' to silence this error.`,
        "  Visit https://aka.ms/ts6 for migration information.",
      ],
    ],
    [
      "typescript-7",
      [
        "tsconfig.json:22:21 - error TS5102: Option 'baseUrl' has been removed. Please remove it from your configuration.",
        `  Use '"paths": {"*": ["./*"]}' instead.`,
      ],
    ],
  ])("is skipped with the reason when an option stops %s from type-checking", async (typescript, error) => {
    const tsconfig = fixtureTsconfig.replace('"noEmit": true', '"noEmit": true, "baseUrl": "."');

    expect(await startTypeCheckProject({ typescript, tsconfig })).toEqual({
      exitCode: 1,
      typeErrors: null,
      warning: [
        "Skipped the handler type check: tsc can't check the handlers until these errors are fixed:",
        "",
        ...error,
        "",
        '22     "noEmit": true, "baseUrl": ".",',
        "                       ~~~~~~~~~",
      ].join("\n"),
      loadedHandlers: true,
      written: [],
    });
  });

  it.each(["typescript-5", "typescript", "typescript-7"])(
    "names the handlers %s doesn't check because the tsconfig.json leaves them out",
    async (typescript) => {
      const tsconfig = fixtureTsconfig.replace("{", '{ "include": ["src/types.ts"],');

      expect(await startTypeCheckProject({ typescript, tsconfig })).toEqual({
        exitCode: 1,
        typeErrors: null,
        warning:
          'Skipped the handler type check: tsconfig.json doesn\'t include src/handlers/Gravatar.ts. Add it to "include" to type-check it on start.',
        loadedHandlers: true,
        written: [],
      });
    }
  );

  it("is skipped with the reason when TypeScript 7 is missing its native compiler", async () => {
    const result = await startTypeCheckProject({ typescript: "typescript-7", copyTypescript: true });

    expect(result).toEqual({
      exitCode: 1,
      typeErrors: null,
      warning: [
        "Skipped the handler type check: tsc failed to run:",
        "",
        `Error: Unable to resolve @typescript/typescript-${process.platform}-${process.arch}. Either your platform is unsupported, or you are missing the package on disk.`,
      ].join("\n"),
      loadedHandlers: true,
      written: [],
    });
  });

  it("is skipped with how to install typescript when the project has none", async () => {
    const result = await startTypeCheckProject({ typescript: null });

    expect(result).toEqual({
      exitCode: 1,
      typeErrors: null,
      warning:
        "Skipped the handler type check: typescript isn't installed. Add it to devDependencies to type-check handlers on start.",
      loadedHandlers: true,
      written: [],
    });
  });

  it("is skipped with a pointer to tsconfig.json when the project has none", async () => {
    const result = await startTypeCheckProject({ tsconfig: null });

    expect(result).toEqual({
      exitCode: 1,
      typeErrors: null,
      warning:
        "Skipped the handler type check: no tsconfig.json found. Add one, like the one envio init creates, to type-check handlers on start.",
      loadedHandlers: true,
      written: [],
    });
  });
});

describe("a ReScript project", () => {
  it("is refused with the steps to migrate to TypeScript", async () => {
    const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "envio-rescript-")));
    fs.cpSync(PROJECT_DIR, projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "rescript.json"), '{"name":"indexer"}');

    const result = await runEnvio(["codegen"], undefined, projectDir).finally(() =>
      fs.rmSync(projectDir, { recursive: true, force: true })
    );

    expect({
      exitCode: result.exitCode,
      // A log message ends where the logger resets its color.
      error: `${result.stdout}${result.stderr}`.match(/ReScript handlers are not supported[^\x1b\n]*/)?.[0],
    }).toEqual({
      exitCode: 1,
      error: `ReScript handlers are not supported starting from envio 3.21, and this project has a rescript.json at ${projectDir}. Migrate your handlers to TypeScript and delete rescript.json, then run envio codegen again. To keep ReScript handlers, stay on envio 3.20.`,
    });
  });
});

// The tsconfig is the one found from the working directory, as tsx does, so
// this runs the CLI rather than an in-process indexer.
describe("TypeScript project config", () => {
  it("follow the tsconfig: paths and baseUrl before packages, verbatimModuleSyntax and experimentalDecorators", async () => {
    const result = await runEnvio(
      ["start"],
      {
        ENVIO_PG_PORT: String(config.pgPort),
        ENVIO_PG_SCHEMA: `envio_test_${Date.now()}_${process.pid}_tspaths`,
        ENVIO_HASURA: "false",
      },
      path.join(config.rootDir, "packages/e2e-tests/fixtures/ts-paths-project")
    );

    expect(`${result.stdout}${result.stderr}`).toContain(
      "loaded Gravatar NewGravatar shadowed cjs js side-effect decorated METHOD"
    );
  });
});

// https://github.com/enviodev/hyperindex/issues/1035
describe("envio init into an existing folder", () => {
  const initGreeter = (projectDir: string) =>
    runCommand(
      config.envioCommand,
      [...config.envioArgs, "init", "template", "-t", "greeter", "-l", "typescript", "-d", projectDir, "--api-token", "test-token"],
      { cwd: os.tmpdir(), timeout: config.timeouts.install }
    );

  const withFolder = async <T>(files: Record<string, string>, run: (projectDir: string) => Promise<T>) => {
    const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "envio-init-existing-")));
    for (const [name, contents] of Object.entries(files)) {
      fs.writeFileSync(path.join(projectDir, name), contents);
    }
    try {
      return await run(projectDir);
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
    }
  };

  // What init said about each existing file it kept.
  const existingFileLines = (output: string) => output.match(/(Updated|Kept) your existing [^\s\x1b]+/g);

  it("refuses a folder holding anything but README.md, .gitignore and .env files, before writing", async () => {
    const existing = { "package.json": '{"name":"my-existing-project"}', "config.yaml": "name: mine\n", ".env": "A=1\n" };

    const { projectDir, result, after } = await withFolder(existing, async (projectDir) => {
      const result = await initGreeter(projectDir);
      const after = Object.fromEntries(
        fs.readdirSync(projectDir).map((name) => [name, fs.readFileSync(path.join(projectDir, name), "utf8")])
      );
      return { projectDir, result, after };
    });

    expect({
      exitCode: result.exitCode,
      error: `${result.stdout}${result.stderr}`.match(/envio init adds to an existing folder[^\x1b\n]*/)?.[0],
      after,
    }).toEqual({
      exitCode: 1,
      error: `envio init adds to an existing folder only when it holds nothing but README.md, .gitignore and .env files, and ${JSON.stringify(projectDir)} also has: config.yaml, package.json. Pick a new folder or move those out, then run envio init again.`,
      after: existing,
    });
  });

  it("keeps an existing README.md, and adds its lines to .env, .env.example and .gitignore", async () => {
    const existing = {
      ".env": "MY_SECRET=1",
      ".env.example": "EXTRA=1\n",
      ".gitignore": "dist\n.env\n",
      "README.md": "# My project\n",
    };

    const { result, after } = await withFolder(existing, async (projectDir) => ({
      result: await initGreeter(projectDir),
      after: Object.fromEntries(
        Object.keys(existing).map((name) => [name, fs.readFileSync(path.join(projectDir, name), "utf8")])
      ),
    }));
    const output = `${result.stdout}${result.stderr}`;

    expect({ exitCode: result.exitCode, after, said: existingFileLines(output) }, output).toEqual({
      exitCode: 0,
      after: {
        ".env": [
          "MY_SECRET=1",
          "# To create or update a token visit https://envio.dev/app/api-tokens",
          'ENVIO_API_TOKEN="test-token"',
          "",
        ].join("\n"),
        ".env.example": [
          "EXTRA=1",
          "# To create or update a token visit https://envio.dev/app/api-tokens",
          'ENVIO_API_TOKEN="<YOUR-API-TOKEN>"',
          "",
        ].join("\n"),
        ".gitignore": ["dist", ".env", "*~", "*.bak", ".vscode", "/node_modules/", "benchmarks/", "artifacts", "cache", "build", ".pnpm-store", ""].join("\n"),
        "README.md": "# My project\n",
      },
      said: [
        "Updated your existing .env",
        "Updated your existing .env.example",
        "Updated your existing .gitignore",
        "Kept your existing README.md",
      ],
    });
  }, config.timeouts.install + 30_000);

  it("replaces the API token an existing .env sets with the one passed", async () => {
    const { result, env } = await withFolder({
      ".env": 'MY_SECRET=1\nENVIO_API_TOKEN="old-token"\nexport ENVIO_API_TOKEN="older-token"\n',
    }, async (projectDir) => ({
      result: await initGreeter(projectDir),
      env: fs.readFileSync(path.join(projectDir, ".env"), "utf8"),
    }));
    const output = `${result.stdout}${result.stderr}`;

    expect({ exitCode: result.exitCode, env, said: existingFileLines(output) }, output).toEqual({
      exitCode: 0,
      env: 'MY_SECRET=1\nENVIO_API_TOKEN="test-token"\nENVIO_API_TOKEN="test-token"\n',
      said: ["Updated your existing .env"],
    });
  }, config.timeouts.install + 30_000);
});

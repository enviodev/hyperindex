// The environment is read once, by Rust, into the indexer's config. Logic
// reads the config, so a value can't change between two modules reading it.

import type { file, violation } from "./shared.ts";
import { blankComments, isRescript, runtimeRoot } from "./shared.ts";

// The only statements that touch `process.env`, each in its own module. A
// module that holds one may not touch the environment anywhere else.
export const environmentAllowed: { file: string; code: string; reason: string }[] = [
  {
    file: "Core.res",
    code: "var preBuilt = process.env.ENVIO_DEV_ADDON;",
    reason: "it finds the native addon, before there is any Rust to ask",
  },
  {
    file: "Core.res",
    code: "process.env.ENVIO_DEV_ADDON = nodePath;",
    reason: "it hands the addon it built to the workers it forks",
  },
  {
    file: "Core.res",
    code: '@val external npmUserAgent: option<string> = "process.env.npm_config_user_agent"',
    reason: "it names the install command when the addon is missing, before there is any Rust to ask",
  },
  {
    file: "IndexerEnv.res",
    code: "%%raw(`import 'dotenv/config'`)",
    reason: "it loads .env into the process, where Rust and user handlers read it",
  },
  {
    file: "Bin.res",
    code: "let setEnvVar: (string, string) => unit = %raw(`(k, v) => { process.env[k] = v; }`)",
    reason: "it puts the variables the CLI resolved into the process its workers inherit",
  },
];

const environmentRead = /process\.env|dotenv/;

const isAllowed = (path: string, code: string) =>
  environmentAllowed.some(
    (allowed) => path === `${runtimeRoot}${allowed.file}` && code.trim() === allowed.code,
  );

export const findEnvironmentReads = (files: file[]): violation[] =>
  files
    .filter((file) => file.path.startsWith(runtimeRoot) && isRescript(file))
    .flatMap(({ path, text }) =>
      blankComments(text)
        .split("\n")
        .flatMap((code, index) =>
          environmentRead.test(code) && !isAllowed(path, code)
            ? [
                {
                  file: path,
                  line: index + 1,
                  title: "Reads the environment in ReScript",
                  fix: "Read it in packages/cli/src/config_parsing/indexer_env.rs, add it to IndexerEnv.t, and read it from config.env.",
                },
              ]
            : [],
        ),
    );

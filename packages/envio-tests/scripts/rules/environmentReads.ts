// The environment is read once, by Rust, into the indexer's config. Logic
// reads the config, so a value can't change between two modules reading it.

import type { file, violation } from "./shared.ts";
import { blankComments, isRescript, runtimeRoot } from "./shared.ts";

// The only modules that touch `process.env` are the ones that move it between
// processes, never ones that read a value.
export const environmentAllowed: Record<string, string> = {
  "Core.res": "it finds and loads the native addon, before there is any Rust to ask",
  "IndexerEnv.res": "it loads .env into the process, where Rust and user handlers read it",
  "Bin.res": "it puts the variables the CLI resolved into the process its workers inherit",
  "run/Supervisor.res": "it hands the process environment to the workers it forks",
};

const environmentRead = /process\.env|dotenv/;

export const findEnvironmentReads = (files: file[]): violation[] =>
  files
    .filter(
      (file) =>
        file.path.startsWith(runtimeRoot) &&
        isRescript(file) &&
        !(file.path.slice(runtimeRoot.length) in environmentAllowed),
    )
    .flatMap(({ path, text }) =>
      blankComments(text)
        .split("\n")
        .flatMap((code, index) =>
          environmentRead.test(code)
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

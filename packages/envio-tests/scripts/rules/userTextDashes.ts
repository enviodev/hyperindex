// The typings, the scaffolds and their skills, the config schema and the CLI
// help are read whole. Elsewhere in the CLI and the runtime only a string
// reaches a user (an error, a log line, a metric's help), and code can't hold a
// dash outside one, so a dash left once comments are blanked is in a string.

import type { file, violation } from "./shared.ts";
import { blankComments, runtimeRoot } from "./shared.ts";

const emDash = "—";

// Their comments are user text: `///` on a config field is its JSON schema
// description, and on a clap argument its help.
export const readWhole = [
  "packages/envio/index.d.ts",
  "packages/cli/src/config_parsing/human_config.rs",
  "packages/cli/src/cli_args/clap_definitions.rs",
];

const isReadWhole = (path: string) => readWhole.includes(path) || path.startsWith("packages/cli/templates/");

const isSource = (path: string) =>
  (path.startsWith("packages/cli/src/") && path.endsWith(".rs")) ||
  (path.startsWith(runtimeRoot) && path.endsWith(".res"));

export const findEmDashesInUserText = (files: file[]): violation[] =>
  files.flatMap((file) => {
    // `text` reads the file, so it is only asked of files in scope.
    if (!(isReadWhole(file.path) || isSource(file.path)) || !file.text.includes(emDash)) return [];
    const userText = isReadWhole(file.path) ? file.text : blankComments(file.text);
    return userText.split("\n").flatMap((line, index) =>
      line.includes(emDash)
        ? [
            {
              file: file.path,
              line: index + 1,
              title: "An em dash in text a user reads",
              fix: "Text a user reads has no em dash. Use a comma, a colon or two sentences.",
            },
          ]
        : [],
    );
  });

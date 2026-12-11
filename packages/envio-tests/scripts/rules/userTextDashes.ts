// An em dash in text a user reads, which an AI agent acting on that text reads
// too. The typings, the scaffolds and their skills, the config schema and the
// CLI help are read whole. Elsewhere in the CLI and the runtime only a string
// reaches a user: an error, a log line, a metric's help. Comments don't.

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

const isReadWhole = ({ path }: file) =>
  readWhole.includes(path) || path.startsWith("packages/cli/templates/");

const hasUserStrings = ({ path }: file) =>
  (path.startsWith("packages/cli/src/") && path.endsWith(".rs")) ||
  (path.startsWith(runtimeRoot) && path.endsWith(".res"));

// A dash the comment-blanked line holds and the string-blanked one doesn't
// sits in a string.
const linesWithDashInStrings = (text: string) => {
  const strings = blankComments(text, { andStrings: true }).split("\n");
  return blankComments(text)
    .split("\n")
    .map((code, index) => code.includes(emDash) && !strings[index].includes(emDash));
};

export const findEmDashesInUserText = (files: file[]): violation[] =>
  files.flatMap((file) => {
    const read = isReadWhole(file);
    if (!read && !hasUserStrings(file)) return [];
    if (!file.text.includes(emDash)) return [];
    const isUserText = read ? file.text.split("\n").map((line) => line.includes(emDash)) : linesWithDashInStrings(file.text);
    return isUserText.flatMap((hit, index) =>
      hit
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

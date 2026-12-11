// The repo writes no em dash, in prose, comments or strings alike.

import type { file, violation } from "./shared.ts";

const emDash = "\u2014";

// clap-markdown writes `flag`, an em dash, then the help itself.
export const writtenByTools = ["packages/cli/CommandLineHelp.md"];

export const findEmDashes = (files: file[]): violation[] =>
  files
    .filter((file) => !writtenByTools.includes(file.path) && file.text.includes(emDash))
    .flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, index) =>
        line.includes(emDash)
          ? [
              {
                file: path,
                line: index + 1,
                title: "An em dash",
                fix: "The repo writes no em dash. Use a comma, a colon or two sentences.",
              },
            ]
          : [],
      ),
    );

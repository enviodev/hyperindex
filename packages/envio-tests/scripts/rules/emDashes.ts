// The repo writes no em dash, in prose, comments or strings alike.

import type { file, violation } from "./shared.ts";

const emDash = "\u2014";
// A picture or a sound read as text can hold an em dash's bytes by chance.
const isBinary = (text: string): boolean => text.includes("\0");

export const findEmDashes = (files: file[]): violation[] =>
  files
    .filter((file) => file.text.includes(emDash) && !isBinary(file.text))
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

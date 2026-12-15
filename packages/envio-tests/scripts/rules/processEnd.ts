// What has to finish before the process goes asks `finishOnProcessEnd`, the one
// listener for the process ending (packages/cli/src/process_end.rs). A
// listener of its own decides on its own how a signal ends the process, and
// one that raises the signal again to fall back on its default action never
// ends a container's PID 1, which the kernel applies no default action to.

import type { file, violation } from "./shared.ts";
import { blankComments, isRescript, runtimeRoot } from "./shared.ts";

const processEndListener =
  /\bonSignal\b|\bProcess\.(?:onExit|kill)\b|\bprocess\.(?:on|once|addListener|kill)\(/;

// Each ends the process itself, with `process.exit`, rather than falling back on
// a signal's default action.
export const processEndAllowed: Record<string, string> = {
  "run/Supervisor.res": "it stops its workers on a signal and exits itself",
  "run/Worker.res": "it ignores SIGINT, which its supervisor stops it for",
};

export const findProcessEndListeners = (files: file[]): violation[] =>
  files
    .filter((file) => {
      if (!file.path.startsWith(runtimeRoot) || !isRescript(file)) return false;
      const module = file.path.slice(runtimeRoot.length);
      return !module.startsWith("bindings/") && !(module in processEndAllowed);
    })
    .flatMap(({ path, text }) =>
      blankComments(text)
        .split("\n")
        .flatMap((code, index) =>
          processEndListener.test(code)
            ? [
                {
                  file: path,
                  line: index + 1,
                  title: "Listens for the process ending",
                  fix: "Pass what has to finish to `Core.getAddon().finishOnProcessEnd`, which runs it on exit and on a signal, and ends the process even as a container's PID 1.",
                },
              ]
            : [],
        ),
    );

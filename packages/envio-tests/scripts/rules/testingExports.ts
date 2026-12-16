// The addon's `testing` namespace holds what only tests call: scripted
// sources, the virtual clock, test config loading. The runtime that runs a
// user's indexer reaches none of it, so `Core.Testing` and `Config.Testing`
// are its only doors, and `src/testing/` the only runtime code behind them.

import type { file, violation } from "./shared.ts";
import { blankComments, isRescript, runtimeRoot } from "./shared.ts";

const testingExport = /\bgetAddon\(\)\.testing\b|\bCore\.Testing\b|\bConfig\.Testing\b/;

export const testingExportsAllowed: Record<string, string> = {
  "Core.res": "it binds the namespace as `Core.Testing`",
  "Config.res": "it loads a test's config as `Config.Testing`",
};

export const findTestingExportsInRuntime = (files: file[]): violation[] =>
  files
    .filter((file) => {
      if (!file.path.startsWith(runtimeRoot) || !isRescript(file)) return false;
      const module = file.path.slice(runtimeRoot.length);
      return !module.startsWith("testing/") && !(module in testingExportsAllowed);
    })
    .flatMap(({ path, text }) =>
      blankComments(text)
        .split("\n")
        .flatMap((code, index) =>
          testingExport.test(code)
            ? [
                {
                  file: path,
                  line: index + 1,
                  title: "Reaches the addon's testing exports",
                  fix: "Call it from `packages/envio/src/testing/` or from a test. The `testing` namespace is for tests only; what an indexer run needs belongs in the main addon.",
                },
              ]
            : [],
        ),
    );

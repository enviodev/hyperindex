import module from "node:module";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { unsupportedNodeMessage } from "./NodeVersion.mjs";

const TS_URL = /\.[cm]?tsx?$/;
const JSON_URL = /\.json($|\?)/;
const RELATIVE_JS_SPECIFIER = /^\.\.?\/.*\.[cm]?jsx?$/;
const BIG_DECIMAL_URL = new URL("./bigdecimal/BigDecimal.js", import.meta.url).href;
const NOT_FOUND_CODES = new Set([
  "ERR_MODULE_NOT_FOUND",
  "ERR_PACKAGE_PATH_NOT_EXPORTED",
  "ERR_UNSUPPORTED_DIR_IMPORT",
]);

let registered = false;

// A frame of a module `loadTs` transformed, at the TypeScript line and column.
const toSourcePosition = (callSite) => {
  const fileName = callSite.getFileName();
  const line = callSite.getLineNumber();
  const column = callSite.getColumnNumber();
  if (!fileName || !TS_URL.test(fileName) || line == null || column == null) return callSite;
  const entry = module.findSourceMap(fileName)?.findEntry(line - 1, column - 1);
  if (entry?.originalLine === undefined) return callSite;
  return new Proxy(callSite, {
    get(target, key) {
      if (key === "getLineNumber") return () => entry.originalLine + 1;
      if (key === "getColumnNumber") return () => entry.originalColumn + 1;
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

// Node maps stack frames only while `Error.prepareStackTrace` is its own. A test
// runner replaces it with a formatter that maps the modules it loaded itself
// (vitest does), and would print the transformed lines of handler files.
const mapLoadedTsInStackFormatter = () => {
  const formatter = Error.prepareStackTrace;
  if (typeof formatter !== "function") return;
  Error.prepareStackTrace = (error, callSites) =>
    formatter(error, callSites.map(toSourcePosition));
};

// Bun runs TypeScript itself: it transpiles, resolves as `moduleResolution:
// "bundler"` does, imports JSON without an attribute, maps stack traces and
// lowers `experimentalDecorators`. What's left is the `bignumber.js` redirect,
// and a `.js` spelling whose TypeScript sibling exists too: Bun takes the
// JavaScript file, and the addon's candidates put the TypeScript one first.
const registerInBun = (addon) => {
  const bigDecimalPath = fileURLToPath(BIG_DECIMAL_URL);
  Bun.plugin({
    name: "envio",
    setup(build) {
      build.onResolve({ filter: /^bignumber\.js$/ }, ({ importer }) =>
        importer.includes("/node_modules/") ? undefined : { path: bigDecimalPath },
      );
      build.onResolve({ filter: RELATIVE_JS_SPECIFIER }, ({ path: specifier, importer }) => {
        if (importer.includes("/node_modules/")) return undefined;
        const parentUrl = pathToFileURL(importer).href;
        for (const candidate of addon.tsResolveCandidates(specifier, parentUrl)) {
          const candidatePath = fileURLToPath(new URL(candidate, parentUrl));
          if (existsSync(candidatePath)) return { path: candidatePath };
        }
        return undefined;
      });
    },
  });
};

// Node's own resolver still resolves every candidate the addon offers, so
// package exports and conditions behave as they do without the hooks.
export const register = (addon) => {
  if (registered) return;
  registered = true;

  // The CLI checks this first thing; a test indexer gets here without it.
  const unsupported = unsupportedNodeMessage();
  if (unsupported !== undefined) throw new Error(unsupported);

  if (typeof Bun !== "undefined") {
    registerInBun(addon);
    return;
  }

  // Node ignores the source maps `loadTs` inlines unless this is on.
  module.setSourceMapsSupport(true);
  mapLoadedTsInStackFormatter();

  // What legacy decorators lower to; tslib's `__decorate`, `__param` and
  // `__metadata`.
  const helpers = (globalThis.babelHelpers ??= {});
  // A function rather than an arrow: the argument count tells a class
  // decorator from a member's.
  helpers.decorate ??= function (decorators, target, key, descriptor) {
    const argumentCount = arguments.length;
    let result =
      argumentCount < 3
        ? target
        : descriptor === null
          ? (descriptor = Object.getOwnPropertyDescriptor(target, key))
          : descriptor;
    for (let index = decorators.length - 1; index >= 0; index--) {
      const decorator = decorators[index];
      if (decorator) {
        result =
          (argumentCount < 3
            ? decorator(result)
            : argumentCount > 3
              ? decorator(target, key, result)
              : decorator(target, key)) || result;
      }
    }
    if (argumentCount > 3 && result) Object.defineProperty(target, key, result);
    return result;
  };
  helpers.decorateParam ??= (index, decorator) => (target, key) => decorator(target, key, index);
  helpers.decorateMetadata ??= (key, value) =>
    typeof Reflect === "object" && typeof Reflect.metadata === "function"
      ? Reflect.metadata(key, value)
      : undefined;

  const firstResolved = (candidates, context, nextResolve) => {
    for (const candidate of candidates) {
      try {
        return nextResolve(candidate, context);
      } catch (error) {
        if (!NOT_FOUND_CODES.has(error?.code)) throw error;
      }
    }
    return undefined;
  };

  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      // Handlers are ES modules, so `require()` only comes from dependencies,
      // including the one Node makes to read a CommonJS module's named
      // exports. It resolves as it would without the hooks.
      if (specifier.startsWith("node:") || context.conditions?.includes("require")) {
        return nextResolve(specifier, context);
      }
      // The project's own `bignumber.js` is envio's BigDecimal, so values from
      // both imports are one class. A dependency keeps the package it installed.
      if (specifier === "bignumber.js" && !context.parentURL?.includes("/node_modules/")) {
        return { url: BIG_DECIMAL_URL, format: "module", shortCircuit: true };
      }
      const [path, query] = specifier.split("?");
      let resolved = firstResolved(
        addon.tsResolveCandidates(path, context.parentURL ?? null),
        context,
        nextResolve
      );
      if (resolved === undefined) {
        try {
          resolved = nextResolve(path, context);
        } catch (error) {
          resolved =
            NOT_FOUND_CODES.has(error?.code) &&
            firstResolved(
              addon.tsNotFoundCandidates(error.code, error.url ?? null, error.message),
              context,
              nextResolve
            );
          if (!resolved) throw error;
        }
      }
      const url = query ? `${resolved.url}?${query}` : resolved.url;
      // TypeScript's `resolveJsonModule` imports JSON without the
      // `type: "json"` attribute Node requires.
      if (JSON_URL.test(url) && context.importAttributes?.type === undefined) {
        return {
          ...resolved,
          url,
          importAttributes: { ...context.importAttributes, type: "json" },
          shortCircuit: true,
        };
      }
      return { ...resolved, url, shortCircuit: true };
    },

    load(url, context, nextLoad) {
      if (!url.startsWith("file:") || !TS_URL.test(new URL(url).pathname)) {
        return nextLoad(url, context);
      }
      return { format: "module", source: addon.loadTs(fileURLToPath(url)), shortCircuit: true };
    },
  });
};

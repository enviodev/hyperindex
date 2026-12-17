/**
 * Bundling npm packages into the envio artifact: finding them, bundling their
 * code with esbuild, copying their declarations and licenses, and rewriting
 * the imports that name them. Used by vendor-viem.ts and
 * vendor-dependencies.ts.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as esbuild from "esbuild";
import ts from "typescript";

export type PackageJson = {
  name: string;
  version: string;
  exports?: Record<string, unknown>;
  dependencies?: Record<string, string>;
  types?: string;
};

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8"));

/** `@scope/name/sub/path` → `@scope/name`, `name/sub` → `name`. */
export const packageNameOf = (specifier: string): string => {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
};

export const isBareSpecifier = (specifier: string): boolean =>
  !specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:");

/**
 * The directory of `name` as Node's lookup from `fromDir` finds it. Walked by
 * hand: a package whose exports map leaves out `./package.json` (@noble/curves)
 * cannot be found through `require.resolve`.
 */
export const packageDirOf = (name: string, fromDir: string): string => {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) throw new Error(`${name} is not installed where ${fromDir} can find it`);
  }
};

/** `names`, found from `fromDir`, and the dependencies they install, transitively: name → directory. */
export const packageClosure = (names: string[], fromDir: string): Map<string, string> => {
  const found = new Map<string, string>();
  const visit = (name: string, from: string) => {
    if (found.has(name)) return;
    const dir = packageDirOf(name, from);
    found.set(name, dir);
    const manifest = readJson<PackageJson>(path.join(dir, "package.json"));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, dir);
  };
  for (const name of names) visit(name, fromDir);
  return found;
};

/**
 * The declaration file an exports-map entry points at, relative to `dir`: its
 * `types` condition, or else the `.d.ts` beside the module it names
 * (@noble/curves and @scure/* map `import` to `./esm/x.js`, typed by
 * `./esm/x.d.ts`).
 */
export const typesOf = (entry: unknown, dir: string): string | undefined => {
  if (typeof entry === "string") {
    const declaration = entry.endsWith(".d.ts") ? entry : entry.replace(/\.m?js$/, ".d.ts");
    return fs.existsSync(path.join(dir, declaration)) ? declaration : undefined;
  }
  if (entry === null || typeof entry !== "object") return undefined;
  const conditions = entry as Record<string, unknown>;
  if (typeof conditions.types === "string") return conditions.types;
  for (const key of ["import", "node", "default", "require"]) {
    const found = typesOf(conditions[key], dir);
    if (found) return found;
  }
  return undefined;
};

/** An exports-map pattern entry with its `*` replaced by `value`. */
const substitute = (entry: unknown, value: string): unknown => {
  if (typeof entry === "string") return entry.replace("*", value);
  if (entry === null || typeof entry !== "object") return entry;
  return Object.fromEntries(Object.entries(entry).map(([key, nested]) => [key, substitute(nested, value)]));
};

/** The declaration file a bare `specifier` of one of `packages` resolves to. */
export const declarationOf = (specifier: string, packages: Map<string, string>): string | undefined => {
  const name = packageNameOf(specifier);
  const dir = packages.get(name);
  if (dir === undefined) return undefined;
  const manifest = readJson<PackageJson>(path.join(dir, "package.json"));
  const subpath = "." + specifier.slice(name.length);
  const exports = manifest.exports;
  if (exports === undefined) return subpath === "." && manifest.types ? path.join(dir, manifest.types) : undefined;
  const direct = typesOf(exports[subpath], dir);
  if (direct) return path.join(dir, direct);
  for (const [pattern, entry] of Object.entries(exports)) {
    const star = pattern.indexOf("*");
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const target = typesOf(substitute(entry, subpath.slice(prefix.length, subpath.length - suffix.length)), dir);
    if (target) return path.join(dir, target);
  }
  return undefined;
};

/** Files under `dir`, `node_modules` left out, that `keep` accepts. */
export const filesUnder = (dir: string, keep: (file: string) => boolean): string[] =>
  fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => !file.split(path.sep).includes("node_modules") && keep(file))
    .map((file) => path.join(dir, file));

/** The specifier that imports `toFile` from `fromFile`, a declaration named by its `.js`. */
export const relativeSpecifier = (fromFile: string, toFile: string): string => {
  const relative = path
    .relative(path.dirname(fromFile), toFile)
    .replace(/\.d\.ts$/, ".js")
    .split(path.sep)
    .join("/");
  return relative.startsWith(".") ? relative : `./${relative}`;
};

/**
 * `code` with each import specifier `replace` maps rewritten: static and
 * dynamic imports, re-exports and `import("x")` types. Imports in comments
 * (viem's JSDoc examples) stay as written.
 */
export const rewriteSpecifiers = (code: string, replace: (specifier: string) => string | undefined): string => {
  const { importedFiles } = ts.preProcessFile(code, true, true);
  let rewritten = "";
  let copiedUpTo = 0;
  for (const imported of importedFiles) {
    const replacement = replace(imported.fileName);
    if (replacement === undefined) continue;
    const start = code.indexOf(imported.fileName, imported.pos);
    rewritten += code.slice(copiedUpTo, start) + replacement;
    copiedUpTo = start + imported.fileName.length;
  }
  return rewritten + code.slice(copiedUpTo);
};

/** The bare specifiers `code` imports. */
export const bareSpecifiers = (code: string): string[] =>
  ts
    .preProcessFile(code, true, true)
    .importedFiles.map((imported) => imported.fileName)
    .filter(isBareSpecifier);

/** Where a file of one of `packages` lands under `typesDir`. */
export const vendoredPath = (file: string, packages: Map<string, string>, typesDir: string): string => {
  for (const [name, dir] of packages) {
    if (file.startsWith(dir + path.sep)) return path.join(typesDir, name, path.relative(dir, file));
  }
  throw new Error(`${file} is in no vendored package`);
};

/**
 * Copies the declarations of every one of `packages` into `typesDir/<name>`,
 * with each import of one of them rewritten to the relative path of its
 * declaration.
 */
export const vendorTypes = (packages: Map<string, string>, typesDir: string): void => {
  for (const [name, dir] of packages) {
    // Declarations resolve their relative imports by their package's module
    // format: rescript-schema's CommonJS `S.d.ts` imports `../RescriptSchema.gen`
    // without an extension, which envio's `"type": "module"` would refuse.
    const { type } = readJson<PackageJson & { type?: string }>(path.join(dir, "package.json"));
    fs.mkdirSync(path.join(typesDir, name), { recursive: true });
    fs.writeFileSync(path.join(typesDir, name, "package.json"), JSON.stringify({ type: type ?? "commonjs" }));
    for (const file of filesUnder(dir, (name) => name.endsWith(".d.ts"))) {
      const target = vendoredPath(file, packages, typesDir);
      const rewritten = rewriteSpecifiers(fs.readFileSync(file, "utf8"), (specifier) => {
        if (!isBareSpecifier(specifier)) return undefined;
        const declaration = declarationOf(specifier, packages);
        return declaration && relativeSpecifier(target, vendoredPath(declaration, packages, typesDir));
      });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, rewritten);
    }
  }
};

/**
 * Deletes each declaration under `typesDir` that TypeScript, checking
 * `roots`, never loads: viem's packages ship declarations of modules their
 * own declarations don't import (@noble/ciphers, tempo's relay internals).
 */
export const pruneUnreachedDeclarations = (typesDir: string, roots: string[]): void => {
  const program = ts.createProgram(roots, {
    noEmit: true,
    types: [],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  const loaded = new Set(program.getSourceFiles().map((file) => path.resolve(file.fileName)));
  for (const file of filesUnder(typesDir, (name) => name.endsWith(".d.ts")))
    if (!loaded.has(path.resolve(file))) fs.rmSync(file);
};

/**
 * Copies each package's license file to `licensesDir/<name>@<version>.txt`.
 * A package that ships none (@rescript/runtime, rescript-schema) gets a notice
 * of what its package.json declares.
 */
export const vendorLicenses = (packages: Map<string, string>, licensesDir: string): void => {
  fs.mkdirSync(licensesDir, { recursive: true });
  for (const [name, dir] of packages) {
    const manifest = readJson<PackageJson & { license?: string; repository?: string | { url?: string }; author?: unknown }>(
      path.join(dir, "package.json"),
    );
    const target = path.join(licensesDir, `${name.replace("/", "__")}@${manifest.version}.txt`);
    const license = fs.readdirSync(dir).find((file) => /^licen[cs]e/i.test(file));
    if (license !== undefined) {
      fs.copyFileSync(path.join(dir, license), target);
      continue;
    }
    if (manifest.license === undefined) throw new Error(`${name} declares no license to vendor it under`);
    const repository = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
    const author = typeof manifest.author === "string" ? manifest.author : JSON.stringify(manifest.author);
    fs.writeFileSync(
      target,
      [
        `${name}@${manifest.version}`,
        `License: ${manifest.license} (from its package.json; the package ships no license file)`,
        ...(author ? [`Author: ${author}`] : []),
        ...(repository ? [`Source: ${repository}`] : []),
        "",
      ].join("\n"),
    );
  }
};

/**
 * Bundles `entryPoints` (bare specifiers resolved from `fromDir`) into
 * `outdir`, one ES module per entry sharing chunks, so entries that reach the
 * same module share one instance of it.
 */
export const bundle = async (options: {
  fromDir: string;
  entryPoints: { in: string; out: string }[];
  outdir: string;
  external?: string[];
  /** Where shared chunks go, relative to `outdir`; defaults to `chunks/`. */
  chunkNames?: string;
  outExtension?: string;
  plugins?: esbuild.Plugin[];
}): Promise<void> => {
  const result = await esbuild.build({
    absWorkingDir: options.fromDir,
    entryPoints: options.entryPoints,
    nodePaths: [path.join(options.fromDir, "node_modules"), path.dirname(options.fromDir)],
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outdir: options.outdir,
    chunkNames: options.chunkNames ?? "chunks/[name]-[hash]",
    ...(options.outExtension ? { outExtension: { ".js": options.outExtension } } : {}),
    // Whitespace and syntax only: identifiers keep their names, so stack
    // traces read as the package's own.
    minifyWhitespace: true,
    minifySyntax: true,
    // Node prints the source line an uncaught error was thrown on: without a
    // limit, minifying puts a whole module on that line.
    lineLimit: 200,
    // Bundling renames a class whose name another module also declares (ox
    // and viem both have `BaseError`); its `.name`, and so
    // `error.constructor.name`, must stay the package's.
    keepNames: true,
    legalComments: "none",
    external: options.external ?? [],
    plugins: options.plugins ?? [],
    // CommonJS modules (ws) call `require` for Node built-ins, which
    // an ES module does not have.
    banner: {
      js: 'import { createRequire as __envioCreateRequire } from "node:module";\nconst require = __envioCreateRequire(import.meta.url);',
    },
    logLevel: "warning",
    metafile: true,
  });
  if (result.errors.length > 0) throw new Error(`esbuild failed to bundle ${options.entryPoints.map((entry) => entry.in).join(", ")}`);
  for (const output of Object.keys(result.metafile.outputs)) {
    const file = path.resolve(options.fromDir, output);
    if (file.endsWith(".js") || file.endsWith(".mjs")) fs.writeFileSync(file, dropInferredNames(fs.readFileSync(file, "utf8")));
  }
};

/**
 * keepNames wraps a named function in `__name(fn, "name")`, which redefines
 * its `name` each time the function is created: about 150 ns, for every
 * closure the bundle creates at run time (viem's createPublicClient creates
 * some 70). Where JS gives the function that name itself, the wrapper is
 * dropped: the function is the value of a variable, an assignment to a
 * variable or a property of that name, and has no name of its own that
 * differs. A name bundling changed (`BaseError2` for `BaseError`) keeps it.
 */
export const dropInferredNames = (code: string): string => {
  const source = ts.createSourceFile("bundle.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const nameGivenTo = (call: ts.Node): string | undefined => {
    const { parent } = call;
    if (ts.isVariableDeclaration(parent) && parent.initializer === call && ts.isIdentifier(parent.name)) return parent.name.text;
    if (ts.isPropertyAssignment(parent) && parent.initializer === call && (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)))
      return parent.name.text;
    if (ts.isBinaryExpression(parent) && parent.right === call && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(parent.left))
      return parent.left.text;
    return undefined;
  };
  // `__name(f, "f");` after the declaration of `f` in the same block, which
  // already names it (a class, unless a static `name` member renames it).
  const declaresItsName = (statement: ts.Statement): boolean => {
    if (!ts.isExpressionStatement(statement)) return false;
    const call = statement.expression;
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== "__name" || call.arguments.length !== 2) return false;
    const [target, name] = call.arguments;
    if (!ts.isIdentifier(target) || !ts.isStringLiteral(name) || target.text !== name.text) return false;
    const block = statement.parent;
    if (!ts.isSourceFile(block) && !ts.isBlock(block) && !ts.isModuleBlock(block)) return false;
    return block.statements.some(
      (declaration) =>
        (ts.isFunctionDeclaration(declaration) && declaration.name?.text === target.text) ||
        (ts.isClassDeclaration(declaration) &&
          declaration.name?.text === target.text &&
          !declaration.members.some((member) => member.name !== undefined && ts.isIdentifier(member.name) && member.name.text === "name" &&
            ts.getCombinedModifierFlags(member as ts.Declaration) & ts.ModifierFlags.Static)),
    );
  };
  const cuts: [number, number][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isExpressionStatement(node) && declaresItsName(node)) {
      cuts.push([node.getStart(source), node.end]);
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "__name" && node.arguments.length === 2) {
      const [fn, name] = node.arguments;
      const unnamed = ts.isArrowFunction(fn) || (ts.isFunctionExpression(fn) && (fn.name === undefined || fn.name.text === (name as ts.StringLiteral).text));
      if (unnamed && ts.isStringLiteral(name) && nameGivenTo(node) === name.text)
        cuts.push([node.getStart(source), fn.getStart(source)], [fn.end, node.end]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  let out = code;
  for (const [start, end] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + out.slice(end);
  return out;
};

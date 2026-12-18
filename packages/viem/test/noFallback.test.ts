// A function envio/viem overrides runs on envio/viem's code for every input:
// none of envio/viem's own modules calls viem's version of an overridden
// function, so no input falls back to viem's implementation.
import * as envio from "envio/viem";
import * as envioAccounts from "envio/viem/accounts";
import * as vendored from "envio/viem/vendor/js/index.js";
import * as vendoredAccounts from "envio/viem/vendor/js/accounts.js";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

const require = createRequire(import.meta.url);
const ownDir = dirname(require.resolve("envio/viem/index.js"));

const overriddenOf = (own: object, viem: object) =>
  new Set(Object.keys(own).filter((k) => typeof (own as any)[k] === "function" && (own as any)[k] !== (viem as any)[k]));
const overridden = new Set([...overriddenOf(envio, vendored), ...overriddenOf(envioAccounts, vendoredAccounts)]);

// Each `<namespace>.<name>` and named import of an overridden name that a
// module takes from the vendored viem.
const viemCallsIn = (file: string) => {
  const source = ts.createSourceFile(file, readFileSync(join(ownDir, file), "utf8"), ts.ScriptTarget.Latest, true);
  const namespaces = new Set<string>();
  const found: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !(statement.moduleSpecifier as ts.StringLiteral).text.startsWith("./vendor/")) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements) {
        const name = (element.propertyName ?? element.name).text;
        if (overridden.has(name)) found.push(`${file}: import { ${name} }`);
      }
  }
  const visit = (node: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text) &&
      overridden.has(node.name.text)
    ) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${file}:${line + 1}: ${node.getText()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

test("no envio/viem module calls viem's own version of a function envio/viem overrides", () => {
  const files = readdirSync(ownDir).filter((file) => file.endsWith(".js"));
  expect(files.flatMap(viemCallsIn)).toEqual([]);
});

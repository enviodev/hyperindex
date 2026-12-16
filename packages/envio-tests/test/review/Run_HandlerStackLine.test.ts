import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

// `envio start` loads TypeScript handlers through envio's own module hooks, in
// a plain Node process with no test runner. An error a handler throws there is
// logged with its stack, which should name the TypeScript line that threw.
const handlerSource = `type Unused = {
  a: string;
};

interface AlsoUnused {
  b: number;
}

export const handler = (blockNumber: number) => {
  const doubled: number = blockNumber * 2;
  if (doubled > 0) {
    throw new Error("thrown on line 12");
  }
};
`;

describe("A TypeScript handler's error in a plain Node process", () => {
  it("names the line that threw", (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "envio-stack-line-"));
    const handlerPath = path.join(dir, "Throws.ts");
    writeFileSync(handlerPath, handlerSource);
    const loader = pathToFileURL(
      path.resolve("node_modules/envio/src/handlers/HandlerLoader.res.mjs"),
    ).href;
    const runnerPath = path.join(dir, "run.mjs");
    writeFileSync(
      runnerPath,
      `import { registerTsHooks } from ${JSON.stringify(loader)};
registerTsHooks();
const { handler } = await import(${JSON.stringify(pathToFileURL(handlerPath).href)});
try {
  handler(1);
} catch (error) {
  process.stdout.write(error.stack.split("\\n")[1].trim());
}
`,
    );
    const frame = execFileSync("node", [runnerPath], {
      encoding: "utf-8",
      env: process.env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    t.expect(frame.replace(dir, ".")).toBe("at handler (./Throws.ts:12:11)");
  });
});

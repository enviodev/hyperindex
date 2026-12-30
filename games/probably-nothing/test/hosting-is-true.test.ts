// What the instructions for hosts say about files, settings and workers, against what is there.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const instructions = readFileSync(join(ROOT, "docs/HOSTING.md"), "utf8");
const filesIn = (folder: string) => readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" }).map((file) => join(ROOT, folder, file)).filter((file) => statSync(file).isFile());

test("hosts are told to compress every kind of file that gets a tenth smaller by it", () => {
  const files = filesIn("public");
  const worthIt = [...new Set(files.map((file) => extname(file)))].flatMap((kind) => {
    const data = files.filter((file) => extname(file) === kind).map((file) => readFileSync(file));
    const [plain, small] = [data.reduce((sum, file) => sum + file.length, 0), data.reduce((sum, file) => sum + gzipSync(file, { level: 1 }).length, 0)];
    return plain > 50_000 && small < plain * 0.9 ? [kind] : [];
  });
  const told = instructions.match(/^Compress (.*)$/m)![1]!.toLowerCase();
  expect(worthIt.filter((kind) => !told.includes(kind.slice(1)))).toEqual([]);
});

test("they know every setting of a build, and that nothing in it is a worker", () => {
  const sources = [...filesIn("src"), join(ROOT, "vite.config.ts")].filter((file) => file.endsWith(".ts")).map((file) => readFileSync(file, "utf8"));
  const settings = new Set(sources.flatMap((source) => source.match(/VITE_[A-Z_]+/g) ?? []));
  const workers = sources.flatMap((source) => source.match(/new (?:Shared)?Worker\(|audioWorklet|serviceWorker/g) ?? []);
  expect({ untold: [...settings].filter((name) => !instructions.includes(`| \`${name}\` |`)), workers, isPromised: instructions.includes("worker-src 'none'") }).toEqual({ untold: [], workers: [], isPromised: true });
});

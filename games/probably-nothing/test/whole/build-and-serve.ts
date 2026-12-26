import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve, sep } from "node:path";
import type { TestProject } from "vitest/node";
import { POLICY } from "../../server/policy.ts";

const ROOT = resolve(import.meta.dirname, "../..");
/** Where everything goes that a run leaves behind. */
export const FOLDER = resolve(process.env["WHOLE_FOLDER"] ?? join(ROOT, ".cache", "whole"));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".webp": "image/webp", ".mp3": "audio/mpeg", ".glb": "model/gltf-binary", ".wasm": "application/wasm" };

/** Builds the game into a folder of its own, so that nobody who works on it meanwhile disturbs a run, and serves that as any host would. */
export default async function buildAndServe({ provide }: TestProject): Promise<() => Promise<void>> {
  const build = resolve(process.env["WHOLE_BUILD"] ?? join(FOLDER, "build"));
  mkdirSync(FOLDER, { recursive: true });
  rmSync(join(FOLDER, "pictures"), { recursive: true, force: true });
  if (!process.env["WHOLE_BUILD"]) {
    // In a process of its own, which gives back its memory. Vitest's NODE_ENV would make it another game.
    execFileSync(process.execPath, [join(ROOT, "node_modules/vite/bin/vite.js"), "build", "--mode", "whole", "--outDir", build, "--emptyOutDir", "--sourcemap", "hidden", "--logLevel", "warn"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
  }
  if (!existsSync(join(build, "index.html"))) throw new Error(`There is no build in ${build}. Leave WHOLE_BUILD out to have one made.`);
  const server = createServer((request, response) => {
    const asked = resolve(build, `.${decodeURIComponent(new URL(request.url!, "http://localhost").pathname)}`);
    const file = [asked, `${asked}.html`, join(asked, "index.html")].find((path) => (path + sep).startsWith(build + sep) && existsSync(path) && statSync(path).isFile());
    if (!file) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store", ...(file.endsWith(".html") && { "content-security-policy": POLICY }) });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  provide("origin", `http://localhost:${(server.address() as AddressInfo).port}/`);
  provide("folder", FOLDER);
  provide("build", build);
  return () => new Promise((done) => (server.closeAllConnections(), server.close(() => done())));
}

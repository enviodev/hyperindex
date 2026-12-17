// Times every case in cases.ts against viem and envio/viem on the same
// inputs, and writes bench/results.json and bench/RESULTS.md.
//
//   node bench/run.ts [--filter <substring>] [--time <ms per sample>]
//
// Each case and implementation is timed in a process of its own: what ran
// before changes how V8 compiles viem's code (one case measured 1.7us alone
// and 13us after the others), and a fresh process gives viem its best run.
import * as viem from "viem";
import * as envio from "envio/viem";
import * as viemAccounts from "viem/accounts";
import * as envioAccounts from "envio/viem/accounts";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { cases, type Case } from "./cases.ts";

const { values } = parseArgs({
  options: {
    filter: { type: "string" },
    time: { type: "string", default: "150" },
    samples: { type: "string", default: "5" },
    out: { type: "string" },
    case: { type: "string" },
    impl: { type: "string" },
  },
});
const sampleMs = Number(values.time);
const sampleCount = Number(values.samples);

type Impl = Record<string, (...args: any[]) => any>;

/** The viem module and the envio/viem module a case's function is exported from. */
const modulesOf = (c: Case): { viem: Impl; envio: Impl } =>
  c.module === "accounts" ? { viem: viemAccounts as Impl, envio: envioAccounts as Impl } : { viem: viem as Impl, envio: envio as Impl };

// The median ns per call over `sampleCount` samples of about `sampleMs` each.
const measure = async (impl: Impl, c: Case): Promise<number> => {
  const fn = impl[c.fn];
  const n = c.inputs.length;
  let i = 0;
  const call = c.throws
    ? async (k: number) => {
        for (let j = 0; j < k; j++) {
          try {
            await fn(...c.inputs[i++ % n]);
          } catch {}
        }
      }
    : c.async
      ? async (k: number) => {
          for (let j = 0; j < k; j++) await fn(...c.inputs[i++ % n]);
        }
      : async (k: number) => {
          for (let j = 0; j < k; j++) fn(...c.inputs[i++ % n]);
        };
  // Warm up until the JIT has settled on both the call and the inputs.
  const warmEnd = performance.now() + sampleMs;
  while (performance.now() < warmEnd) await call(64);
  const samples: number[] = [];
  for (let s = 0; s < sampleCount; s++) {
    let calls = 0;
    const start = performance.now();
    let now = start;
    while (now - start < sampleMs) {
      await call(64);
      calls += 64;
      now = performance.now();
    }
    samples.push(((now - start) * 1e6) / calls);
  }
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
};

const stringify = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x instanceof Uint8Array ? `bytes:${Buffer.from(x).toString("hex")}` : x));

// A child: time one case with one implementation and print the result.
if (values.case !== undefined) {
  const c = cases.find((x) => x.name === values.case);
  if (!c) throw new Error(`No case named ${values.case}`);
  console.log(JSON.stringify(await measure(modulesOf(c)[values.impl === "viem" ? "viem" : "envio"], c)));
  process.exit(0);
}

const measureIsolated = (c: Case, impl: "viem" | "envio"): number =>
  Number(
    execFileSync(
      process.execPath,
      [new URL(import.meta.url).pathname, "--case", c.name, "--impl", impl, "--time", String(sampleMs), "--samples", String(sampleCount)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
    ).trim().split("\n").at(-1),
  );

type Row = { name: string; fn: string; viemNs: number; envioNs: number; speedup: number };
const rows: Row[] = [];
for (const c of cases) {
  if (values.filter && !c.name.includes(values.filter)) continue;
  // A benchmark of a wrong answer is worthless: check a few inputs first.
  for (const args of c.inputs.slice(0, 8)) {
    const modules = modulesOf(c);
    // An account's methods are functions of its own: compare what is not.
    const comparable = (v: any) => (typeof v === "object" && v !== null && "signMessage" in v ? { ...v, ...Object.fromEntries(Object.keys(v).filter((k) => typeof v[k] === "function").map((k) => [k, "function"])) } : v);
    // An error compares by class name, message and its own fields.
    const outcome = async (f: any) => {
      try {
        return stringify(comparable(await f(...args)));
      } catch (error: any) {
        return `threw ${error?.constructor?.name} ${stringify({ ...error, message: error?.message })}`;
      }
    };
    const [a, b] = await Promise.all([modules.viem[c.fn], modules.envio[c.fn]].map(outcome));
    if (Boolean(c.throws) !== a.startsWith("threw ")) throw new Error(`${c.name}: viem ${c.throws ? "returned" : "threw"} ${a}`);
    if (a !== b) throw new Error(`${c.name}: envio/viem returned ${b}, viem ${a}`);
  }
  if (modulesOf(c).envio[c.fn] === modulesOf(c).viem[c.fn]) {
    console.warn(`${c.name}: ${c.fn} is viem's own function in envio/viem`);
  }
  const viemNs = measureIsolated(c, "viem");
  const envioNs = measureIsolated(c, "envio");
  const row = { name: c.name, fn: c.fn, viemNs, envioNs, speedup: viemNs / envioNs };
  rows.push(row);
  console.log(
    `${c.name.padEnd(40)} viem ${viemNs.toFixed(0).padStart(8)} ns   envio ${envioNs.toFixed(0).padStart(7)} ns   ${row.speedup.toFixed(1).padStart(6)}x`,
  );
}

const geomean = Math.exp(rows.reduce((s, r) => s + Math.log(r.speedup), 0) / rows.length);
console.log(`geometric mean speedup: ${geomean.toFixed(1)}x over ${rows.length} cases`);

if (!values.filter) {
  const dir = new URL(".", import.meta.url).pathname;
  const meta = { viem: (viem as any).version ?? "", node: process.version, cpu: (await import("node:os")).cpus()[0]?.model, date: new Date().toISOString().slice(0, 10) };
  writeFileSync(values.out ?? `${dir}results.json`, JSON.stringify({ meta, geomean, rows }, null, 2) + "\n");
  const md = [
    `# envio/viem vs viem`,
    ``,
    `Node ${meta.node}, ${meta.cpu}. Median ns per call over ${sampleCount} samples, each case and implementation in a fresh process; each case cycles through its inputs (65,536 distinct unless named "hot"), so caches see realistic misses. Regenerate with \`pnpm --filter envio-viem-tests bench\`.`,
    ``,
    `| case | viem (ns) | envio/viem (ns) | speedup |`,
    `| --- | ---: | ---: | ---: |`,
    ...rows.map((r) => `| ${r.name} | ${r.viemNs.toFixed(0)} | ${r.envioNs.toFixed(0)} | ${r.speedup.toFixed(1)}x |`),
    ``,
    `Geometric mean: **${geomean.toFixed(1)}x** over ${rows.length} cases.`,
    ``,
  ].join("\n");
  writeFileSync(`${dir}RESULTS.md`, md);
}

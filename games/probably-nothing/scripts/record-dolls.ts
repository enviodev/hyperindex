// Records how The DAO was emptied, from HyperSync's traces: a payout inside a payout, nine deep.
import { writeFileSync } from "node:fs";
import { shortAddress } from "../shared/clean.ts";
import type { DaoDolls } from "../shared/recording.ts";

const BLOCK = 1_718_497;
const TX = "0x0ec3f2488a93839524add10ea229e773f6bc891b4eb4794c3337d4495263790b";
const DAO = "0xbb9bc244d798123fde783fcc1c72d3bb8c189413";
/** Each step of a trace's place in the tree is a 64-bit number, in hex. */
const STEP_CHARACTERS = 16;

interface Trace {
  from?: string;
  to?: string;
  value?: string;
  trace_address?: string;
  transaction_hash?: string;
}

const started = performance.now();
const response = await fetch("https://eth-traces.hypersync.xyz/query", {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${process.env.ENVIO_API_TOKEN}` },
  body: JSON.stringify({
    from_block: BLOCK,
    to_block: BLOCK + 1,
    traces: [{}],
    field_selection: { trace: ["from", "to", "value", "trace_address", "transaction_hash"] },
  }),
});
if (!response.ok) throw new Error(`HyperSync answered ${response.status}.`);
const page = (await response.json()) as { data: { traces?: Trace[] }[] };
const milliseconds = Math.round(performance.now() - started);

const calls = page.data
  .flatMap(({ traces }) => traces ?? [])
  .filter((trace) => trace.transaction_hash === TX)
  .map((trace) => ({
    from: trace.from,
    to: trace.to ?? "",
    depth: ((trace.trace_address ?? "0x").length - 2) / STEP_CHARACTERS,
    ether: Number(BigInt(trace.value ?? 0)) / 1e18,
  }));
const dolls: DaoDolls = {
  recordedAt: new Date().toISOString(),
  block: BLOCK,
  tx: TX,
  milliseconds,
  depth: Math.max(...calls.map(({ depth }) => depth)),
  calls: calls.map(({ depth, to, ether }) => ({ depth, to: to ? shortAddress(to) : "a new contract", ether })),
  payouts: calls.filter(({ from, ether }) => from === DAO && ether > 0).map(({ depth, ether }) => ({ depth, ether })),
};
writeFileSync("public/data/dao-dolls.json", JSON.stringify(dolls));
console.log(`${dolls.calls.length} calls, ${dolls.depth} deep, ${dolls.payouts.length} payouts in ${milliseconds}ms`);

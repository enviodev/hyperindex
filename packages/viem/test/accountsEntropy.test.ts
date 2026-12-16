// setSignEntropy changes every later signature of the process, and cannot be
// undone: each case runs in a process of its own.
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";

const run = (entropy: string) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import * as viemAccounts from "viem/accounts";
        import * as envioAccounts from "envio/viem/accounts";
        import { recoverAddress } from "viem";
        const outcome = async (run) => { try { return { value: await run() }; } catch (e) { return { error: e.constructor.name + ": " + e.message }; } };
        const privateKey = "0x${"11".repeat(32)}";
        const hash = "0x${"22".repeat(32)}";
        const entropy = ${entropy};
        const set = { viem: await outcome(() => viemAccounts.setSignEntropy(entropy)), envio: await outcome(() => envioAccounts.setSignEntropy(entropy)) };
        const signatures = { viem: await viemAccounts.sign({ hash, privateKey, to: "hex" }), envio: await envioAccounts.sign({ hash, privateKey, to: "hex" }) };
        const deterministic = await viemAccounts.sign({ hash, privateKey: "0x${"33".repeat(32)}", to: "hex" }) === await envioAccounts.sign({ hash, privateKey: "0x${"33".repeat(32)}", to: "hex" });
        console.log(JSON.stringify({
          set,
          signers: [await recoverAddress({ hash, signature: signatures.viem }), await recoverAddress({ hash, signature: signatures.envio })],
          same: signatures.viem === signatures.envio,
          deterministic,
        }));
        `,
      ],
      { cwd: import.meta.dirname, encoding: "utf8", env: process.env },
    ),
  );

const signer = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";

test("setSignEntropy: signatures with extra entropy are viem's, and setSignEntropy throws as viem's does", () => {
  // The same entropy every time: the same signature as viem's.
  expect(run(`"0x${"ab".repeat(32)}"`)).toEqual({ set: { viem: { value: undefined }, envio: { value: undefined } }, signers: [signer, signer], same: true, deterministic: true });
  // Random entropy: a signature by the same key, unlike any other.
  expect(run("true")).toEqual({ set: { viem: { value: undefined }, envio: { value: undefined } }, signers: [signer, signer], same: false, deterministic: false });
  // No entropy: both throw, and keep signing deterministically.
  const error = { error: "Error: must be a `true` or a hex value." };
  expect(run("false")).toEqual({ set: { viem: error, envio: error }, signers: [signer, signer], same: true, deterministic: true });
});

// viem keeps internal caches for isAddress (keyed by address and `strict`)
// and checksumAddress (keyed by address and chainId); its tests only reach
// them in one call order. envio/viem keeps no caches, and an answer must not
// depend on which call came first either way.

import * as envioViem from "envio/viem";
import * as viem from "viem";
import { expect, test } from "vitest";

const mixedCaseWrongChecksum = "0x787bc77F1700DCE0f8c1581c18A12d3153D1b150";
const lowercase = "0x27b1fdb04752bbc536007a920d24acb045561c26";

const callOrders = {
  "isAddress: non-strict, then strict": (lib: typeof viem) => [
    lib.isAddress(mixedCaseWrongChecksum, { strict: false }),
    lib.isAddress(mixedCaseWrongChecksum),
  ],
  "isAddress: strict, then non-strict": (lib: typeof viem) => [
    lib.isAddress(`${mixedCaseWrongChecksum.slice(0, -1)}1`),
    lib.isAddress(`${mixedCaseWrongChecksum.slice(0, -1)}1`, { strict: false }),
  ],
  "getAddress: no chainId, then EIP-1191 chainId": (lib: typeof viem) => [
    lib.getAddress(lowercase),
    lib.getAddress(lowercase, 30),
    lib.checksumAddress(lowercase),
    lib.checksumAddress(lowercase, 31),
  ],
};

for (const [name, calls] of Object.entries(callOrders)) {
  test(name, () => {
    // The two libraries keep separate caches, so each sees the order fresh.
    expect(calls(envioViem as typeof viem)).toEqual(calls(viem));
  });
}

import { PIECES } from "./pieces.ts";
import type { IndexerSpec } from "./types.ts";

/** Somewhere to start, for people who don't carry contract addresses around. All are recorded, and were busy from their first day: a look-up counts the first 20,000 blocks. */
export const PRESETS = [
  { label: "Pepe", chainId: 1, address: "0x6982508145454Ce325dDbE47a25d4ec3d2311933" },
  { label: "ENS names", chainId: 1, address: "0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85" },
  { label: "Uniswap", chainId: 1, address: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984" },
  { label: "Degen", chainId: 8453, address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed" },
  { label: "Shiba Inu", chainId: 1, address: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE" },
  { label: "Bored Apes", chainId: 1, address: "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D" },
  { label: "Pudgy Penguins", chainId: 1, address: "0xBd3531dA5CF5857e7CfAA92426877b022e612cf8" },
  { label: "CryptoPunks", chainId: 1, address: "0xb47e3cd837dDF8e4c57F05d70Ab865de6e193BBB" },
  { label: "Wrapped ether", chainId: 1, address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
];

export function researchSpec(found: { name: string; address: string; chainId: number; startBlock: number; endBlock: number; events: { signature: string }[] }, event: number, withPiece = false): IndexerSpec {
  const piece = withPiece ? PIECES.dyor : undefined;
  return {
    id: `dyor-${found.chainId}-${found.address.slice(2, 10).toLowerCase()}-${event}${piece ? `-${piece.id}` : ""}`,
    chainId: found.chainId,
    contract: { name: found.name, address: found.address },
    event: found.events[event]!.signature,
    measure: { kind: "count" },
    startBlock: found.startBlock,
    endBlock: found.endBlock,
    ...(piece ? { piece: piece.id } : {}),
  };
}

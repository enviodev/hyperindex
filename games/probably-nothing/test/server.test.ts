import { describe, expect, it } from "vitest";
import { assertSafeSpec } from "../shared/generate.ts";
import { researchSpec } from "../shared/presets.ts";
import { eventsFromAbi, type AbiItem } from "../server/dyor.ts";
import type { RawBlock, RawLog, RawTransaction } from "../server/hypersync.ts";
import { buildLevel, readableAmount, readableText } from "../server/level.ts";

const input = (type: string, name: string, indexed = false) => ({ type, name, indexed });
const event = (name: string, inputs: AbiItem["inputs"] = [], more: Partial<AbiItem> = {}): AbiItem => ({ type: "event", name, inputs, ...more });

describe("eventsFromAbi", () => {
  const events = eventsFromAbi([
    { type: "function", name: "transfer", inputs: [input("address", "to")] },
    event("Paused"),
    event("OrderFilled", [input("tuple", "order"), input("uint256", "amount")]),
    event("OrdersFilled", [input("tuple[]", "orders")]),
    event("LogNote", [input("bytes4", "sig", true)], { anonymous: true }),
    event("Odd$Name", [input("uint256", "a")]),
    event("OddParameter", [input("uint256", "$a")]),
    event("Named", [input("address", "", true), input("uint256[2][]", "")]),
    event("Transfer", [input("address", "from", true), input("address", "to", true), input("uint256", "value")]),
    event("Transfer", [input("address", "from"), input("bytes", "data")]),
    ...["One", "Two", "Three", "Four"].map((name) => event(name)),
  ]);

  it("keeps the first six a signature can describe, transfers first", () => {
    expect(events.map(({ signature }) => signature)).toEqual([
      "Transfer(address indexed from, address indexed to, uint256 value)",
      "Paused()",
      "Named(address indexed arg0, uint256[2][] arg1)",
      "One()",
      "Two()",
      "Three()",
    ]);
  });

  it("offers nothing the server would then refuse to build", () => {
    const found = { name: "Anything", address: `0x${"ab".repeat(20)}`, chainId: 1, startBlock: 1, endBlock: 2, events };
    const specs = events.map((_, index) => researchSpec(found, index));
    expect(specs.map(assertSafeSpec)).toEqual(specs);
  });
});

it("readableAmount fits on a label", () => {
  const amounts: [bigint, number][] = [[0n, 18], [150_000_000_000n, 18], [250_000n, 6], [1_000_000n, 6], [10_500_000n, 6], [100_000_000n, 6], [1_204_500_000n, 6], [2_500_000n * 10n ** 6n, 6], [3n * 10n ** 27n, 18], [2n ** 256n - 1n, 18]];
  expect(amounts.map(([raw, decimals]) => readableAmount(raw, decimals))).toEqual(["0", "1.5e-7", "0.25", "1", "10.5", "100", "1,205", "2.5M", "3.0B", "a ridiculous number of"]);
});

it("readableText keeps what a miner wrote and drops the bytes around it", () => {
  const texts = ["0xd783010203844765746887676f312e342e31856c696e7578", "0x", "0xe4b883e5bda9e7a59ee4bb99e9b1bc", `0x${Buffer.from("x".repeat(80)).toString("hex")}`];
  expect(texts.map(readableText)).toEqual(["Gethgo1.4.1linux", "", "七彩神仙鱼", "x".repeat(32)]);
});

describe("buildLevel", () => {
  const word = (value: bigint | number) => value.toString(16).padStart(64, "0");
  const KITTIES = "0x06012c8cf97bead5deae237070f9587f8e7a266d";
  const block = (number: number): RawBlock => ({
    number, hash: `0xb${number}`, timestamp: "0x5a261e00", gas_used: "0x32", gas_limit: "0x64", base_fee_per_gas: "0x3b9aca00", miner: "0x0", extra_data: "0x",
  });
  const transaction = (blockNumber: number, index: number, more: Partial<RawTransaction> = {}): RawTransaction => ({
    block_number: blockNumber, transaction_index: index, hash: `0x${blockNumber}${index}`, value: "0x0", status: 1, ...more,
  });
  const kittyLog = (index: number, topic0: RawLog["topic0"], words: number[]): RawLog => ({
    block_number: 4_680_001, transaction_index: 0, log_index: index, address: KITTIES, ...(topic0 ? { topic0 } : {}), data: `0x${words.map(word).join("")}`,
  });
  const about = { chapter: "kitties", chainId: 1, chainName: "Ethereum", source: "recorded" } as const;
  const level = buildLevel(
    {
      blocks: [block(4_680_001), block(4_680_000), block(4_680_001)],
      transactions: [
        transaction(4_680_001, 1, { value: "0x8ac7230489e80000" }),
        transaction(4_680_001, 0),
        transaction(4_680_001, 2, { value: "0x3635c9adc5dea00000", status: 0 }),
      ],
      logs: [
        // A birth: from nobody, to its owner.
        kittyLog(0, "0x0a5311bd2a6608f08a180df2ee7c5946819a649b204b554bb8e39825b2c50ad5", [7, 1234, 1, 2, 3]),
        kittyLog(1, "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", [0, 7, 1234]),
        kittyLog(2, "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", [7, 8, 99]),
      ],
      archiveHeight: 5_000_000,
      milliseconds: 12,
    },
    about,
  );

  it("turns blocks into halls: in order, once each, with what happened in them", () => {
    const common = { time: 1512447488, fullness: 0.5, baseFee: 1, graffiti: "" };
    expect(level).toEqual({
      ...about,
      recordedAt: expect.any(String),
      milliseconds: 12,
      transactions: 3,
      logs: 3,
      blocks: [
        { ...common, number: 4_680_000, hash: "0xb4680000", transactions: 0, logs: 0, targets: [{ kind: "reward", label: "Block reward: 3 ETH", tx: "0xb4680000" }] },
        {
          ...common, number: 4_680_001, hash: "0xb4680001", transactions: 3, logs: 3,
          targets: [
            { kind: "reward", label: "Block reward: 3 ETH", tx: "0xb4680001" },
            { kind: "kitty", label: "Birth of Kitty #1,234", tx: "0x46800010", tokenId: "1234" },
            { kind: "nft", label: "Sold on CryptoKitty #99", tx: "0x46800010", tokenId: "99" },
            { kind: "eth", label: "Sent 10 ETH", tx: "0x46800011" },
            { kind: "failed", label: "Reverted. Gas paid in full", tx: "0x46800012" },
          ],
        },
      ],
      whale: { block: 4_680_001, ether: 1000, tx: "0x46800012" },
    });
  });
});

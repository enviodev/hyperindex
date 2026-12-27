// Turns raw blocks into a level: what there is to read in each of them.
import type { BlockRange, RawLog, RawTransaction } from "./hypersync.ts";
import type { LevelBlock, LevelData, Target, TargetKind } from "../shared/types.ts";

const ZERO_TOPIC = `0x${"0".repeat(64)}`;
const TOPIC = {
  transfer: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  approval: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
  approvalForAll: "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31",
  swapV2: "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822",
  swapV3: "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67",
  kittyBirth: "0x0a5311bd2a6608f08a180df2ee7c5946819a649b204b554bb8e39825b2c50ad5",
  deposit: "0x649bbc62d0e31342afea4e5cd82d4049e7e1ee912fc0889aa790803be39038c5",
  letter: "0x29877766fa2bfe3b90008d6d92f965eca91cbc5757ed775740e460799fb92219",
  voted: "0x86abfce99b7dd908bec0169288797f85049ec73cbe046ed9de818fab3a497ae0",
};

/** Tokens worth calling by name. Anything else shows its address. */
const TOKENS: Record<string, [symbol: string, decimals: number]> = {
  "0xdac17f958d2ee523a2206206994597c13d831ec7": ["USDT", 6],
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": ["USDC", 6],
  "0x6b175474e89094c44da98b954eedeac495271d0f": ["DAI", 18],
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": ["WETH", 18],
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": ["WBTC", 8],
  "0x514910771af9ca656af840dff83e8264ecf986ca": ["LINK", 18],
  "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984": ["UNI", 18],
  "0x0e2298e3b3390e3b945a5456fbf59ecc3f55da16": ["YAM", 18],
  "0xc00e94cb662c3520282e6f5717214004a7f26888": ["COMP", 18],
  "0xc011a73ee8576fb46f5e1c5751ca3b9fe0af2a6f": ["SNX", 18],
  "0x0bc529c00c6401aef6d220be8c6ea1667f6ad93e": ["YFI", 18],
  "0xd46ba6d942050d489dbd938a2c909a5d5039a161": ["AMPL", 9],
  "0x4d224452801aced8b2f0aebe155379bb5d594381": ["APE", 18],
  "0xae7ab96520de3a18e5e111b5eaab095312d7fe84": ["stETH", 18],
  "0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce": ["SHIB", 18],
  "0x6982508145454ce325ddbe47a25d4ec3d2311933": ["PEPE", 18],
  "0xbb9bc244d798123fde783fcc1c72d3bb8c189413": ["DAO", 16],
  "0x86fa049857e0209aa7d9e616f7eb3b3b78ecfdb0": ["EOS", 18],
};
const COLLECTIONS: Record<string, string> = {
  "0x34d85c9cdeb23fa97cb08333b511ac86e1c4e258": "Otherdeed",
  "0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d": "Bored Ape",
  "0x60e4d786628fea6478f785a6d7e704777c86a7c6": "Mutant Ape",
  "0x06012c8cf97bead5deae237070f9587f8e7a266d": "CryptoKitty",
  "0x57f1887a8bf19b14fc0df6fd9b2acc9af147ea85": "ENS name",
  "0xc36442b4a4522e871399cd717abdd847ab11fe88": "Uniswap V3 position",
};

/** Pools whose trades say what a dollar token was worth. `coins` are the decimals of each side. */
const DOLLAR_POOLS: Record<string, { address: string; topic: string; coins: number[]; token: number; dollars: number[] }> = {
  peg: { address: "0xceaf7747579696a2f0bb206a14210e3c9e6fb269", topic: "0xd013ca23e77a65003c2c659c5442c00c805371b7fc1ebd4c206c41d1536bd90b", coins: [6, 18, 6, 6], token: 0, dollars: [1, 2, 3] },
  // DAI was backed by USDC and sank with it, so only USDT counts as a dollar here.
  weekend: { address: "0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7", topic: "0x8b3e96f2b889fa771c53c981b40daf005f63f637f1869f707052d15a3dd97140", coins: [18, 6, 6], token: 1, dollars: [2] },
};
/** The two wallets an exchange paid its customers from. */
const EXCHANGE_WALLETS = new Set(["0x2faf487a4414fe77e2327f0bf4ae2a264a776ad2", "0xc098b2a3aa256d2140208c3de6543aaef5cd3a94"]);

const MAX_TARGETS = 10;

const hexToNumber = (value: string | number | undefined): number => (value === undefined ? 0 : Number(value));
const short = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;

export function readableText(hex: string): string {
  const bytes = Buffer.from(hex.replace(/^0x/, ""), "hex").toString("utf8");
  return bytes.replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, "").replace(/[\uFFFD\u0370-\u07FF]/g, "").trim().slice(0, 32);
}

export function readableAmount(raw: bigint, decimals: number): string {
  const amount = Number(raw) / 10 ** decimals;
  if (amount > 1e15) return "a ridiculous number of";
  if (amount >= 1e9) return `${(amount / 1e9).toFixed(1)}B`;
  if (amount >= 1e6) return `${(amount / 1e6).toFixed(1)}M`;
  if (amount >= 1000) return Math.round(amount).toLocaleString("en-US");
  if (amount >= 1) return amount.toFixed(2).replace(/\.?0+$/, "");
  return amount === 0 ? "0" : amount.toPrecision(2).replace(/e.*/, "e-" + Math.ceil(-Math.log10(amount)));
}

const wordAt = (data: string | undefined, index: number): bigint => {
  const word = data?.slice(2 + index * 64, 2 + (index + 1) * 64);
  return word && word.length === 64 ? BigInt(`0x${word}`) : 0n;
};

function targetFromLog(log: RawLog, tx: string): Target | null {
  const address = log.address.toLowerCase();
  switch (log.topic0) {
    case TOPIC.transfer: {
      const collection = COLLECTIONS[address];
      // CryptoKitties predates indexed params, so all three sit in the data.
      const isNft = log.topic3 !== undefined || collection !== undefined;
      if (isNft) {
        // A kitten arrives from nobody, and its Birth says so better.
        if (collection === "CryptoKitty" && wordAt(log.data, 0) === 0n) return null;
        const tokenId = (log.topic3 ? BigInt(log.topic3) : wordAt(log.data, 2)).toString();
        const shortId = tokenId.length > 9 ? `${tokenId.slice(0, 6)}…` : tokenId;
        const isMint = log.topic1 === ZERO_TOPIC;
        const name = collection ?? `NFT ${short(address)}`;
        return { kind: isMint ? "mint" : "nft", label: `${isMint ? "Minted" : "Sold on"} ${name} #${shortId}`, tx, tokenId };
      }
      const token = TOKENS[address];
      const amount = wordAt(log.data, 0);
      return {
        kind: "token",
        label: token ? `Transfer ${readableAmount(amount, token[1])} ${token[0]}` : `Transfer of ${short(address)}`,
        tx,
      };
    }
    case TOPIC.approval: {
      const token = TOKENS[address]?.[0] ?? short(address);
      const unlimited = wordAt(log.data, 0) > 2n ** 200n;
      return { kind: "approval", label: unlimited ? `Approved unlimited ${token}. To a stranger.` : `Approval on ${token}`, tx };
    }
    case TOPIC.approvalForAll:
      return { kind: "approval", label: `Approved ALL of ${COLLECTIONS[address] ?? short(address)}`, tx };
    case TOPIC.swapV2:
    case TOPIC.swapV3:
      return { kind: "swap", label: `Swap on ${log.topic0 === TOPIC.swapV2 ? "Uniswap V2" : "Uniswap V3"}`, tx };
    case TOPIC.kittyBirth: {
      const id = wordAt(log.data, 1).toString();
      return { kind: "kitty", label: `Birth of Kitty #${Number(id).toLocaleString("en-US")}`, tx, tokenId: id };
    }
    case TOPIC.deposit:
      return { kind: "stake", label: "Deposit 32 ETH, no refunds", tx };
    case TOPIC.letter:
      return { kind: "letter", label: `Sealed. ${wordAt(log.data, 1).toString(16).slice(0, 8)}…`, tx };
    case TOPIC.voted:
      return { kind: "vote", label: "A vote! In a DAO!", tx };
  }
  return null;
}

function targetFromTransaction(transaction: RawTransaction): Target | null {
  const tx = transaction.hash;
  const ether = BigInt(transaction.value);
  if (transaction.type === 3) return { kind: "blob", label: "Blob. Expires in 18 days", tx };
  if (transaction.contract_address) return { kind: "deploy", label: `Deployed ${short(transaction.contract_address)}. Unaudited`, tx };
  // Receipts carried no status before Byzantium.
  if (transaction.status === 0) return { kind: "failed", label: "Reverted. Gas paid in full", tx };
  if (ether > 0n) return { kind: "eth", label: `Sent ${readableAmount(ether, 18)} ETH`, tx };
  return null;
}

/** What Ethereum paid a miner for a block, before Byzantium, before Constantinople and after. */
const blockReward = (block: number): number => (block < 4_370_000 ? 5 : block < 7_280_000 ? 3 : 2);

/** What the token sold for in this trade, or null if it wasn't a sale for dollars. */
function dollarPrice(chapter: string, log: RawLog): number | null {
  const pool = DOLLAR_POOLS[chapter];
  if (!pool || log.topic0 !== pool.topic || log.address.toLowerCase() !== pool.address) return null;
  const [sold, soldAmount, bought, boughtAmount] = [0, 1, 2, 3].map((index) => wordAt(log.data, index)) as [bigint, bigint, bigint, bigint];
  const paid = Number(soldAmount) / 10 ** (pool.coins[Number(sold)] ?? 0);
  const got = Number(boughtAmount) / 10 ** (pool.coins[Number(bought)] ?? 0);
  // Small change rounds badly.
  if (Number(sold) !== pool.token || !pool.dollars.includes(Number(bought)) || paid < 500) return null;
  return got / paid;
}

/** After this block the ether those wallets sent was gas money for collecting deposits, not withdrawals. */
const LAST_WITHDRAWAL_BLOCK = 15_924_870;

/** Whether the exchange is paying a customer, or collecting what a customer paid in. */
function exchangeMove(transaction: RawTransaction, logs: RawLog[]): "paidOut" | "collected" | null {
  if (!EXCHANGE_WALLETS.has(transaction.from?.toLowerCase() ?? "")) return null;
  if (BigInt(transaction.value) > 0n) {
    return transaction.block_number <= LAST_WITHDRAWAL_BLOCK && !EXCHANGE_WALLETS.has(transaction.to?.toLowerCase() ?? "") ? "paidOut" : null;
  }
  const address = (topic: string | undefined) => `0x${topic?.slice(-40)}`.toLowerCase();
  for (const log of logs) {
    if (log.topic0 !== TOPIC.transfer) continue;
    const [from, to] = [EXCHANGE_WALLETS.has(address(log.topic1)), EXCHANGE_WALLETS.has(address(log.topic2))];
    if (from !== to) return from ? "paidOut" : "collected";
  }
  return null;
}

/** Takes from each kind in turn, so a block of 300 transfers still shows its one deployment. */
function pickVaried(byKind: Map<TargetKind, Target[]>, limit: number): Target[] {
  // Rarest first: the three blobs of a block matter more than its hundredth transfer.
  const queues = [...byKind.values()].sort((a, b) => a.length - b.length);
  const picked: Target[] = [];
  for (let round = 0; picked.length < limit && queues.some((queue) => round < queue.length); round++) {
    for (const queue of queues) {
      const target = queue[round];
      if (target && picked.length < limit) picked.push(target);
    }
  }
  return picked;
}

export function buildLevel(
  range: BlockRange,
  /** `boxes`: the places of those that are on the ride, counted from the first. All of them, if absent. */
  { boxes, ...about }: { chapter: string; chainId: number; chainName: string; source: "live" | "recorded"; boxes?: readonly number[] },
): LevelData {
  const transactionsOf = new Map<number, RawTransaction[]>();
  for (const transaction of range.transactions) {
    const list = transactionsOf.get(transaction.block_number) ?? [];
    list.push(transaction);
    transactionsOf.set(transaction.block_number, list);
  }
  const logsOf = new Map<string, RawLog[]>();
  const logCount = new Map<number, number>();
  for (const log of range.logs) {
    const key = `${log.block_number}:${log.transaction_index}`;
    const list = logsOf.get(key) ?? [];
    list.push(log);
    logsOf.set(key, list);
    logCount.set(log.block_number, (logCount.get(log.block_number) ?? 0) + 1);
  }

  let whale: LevelData["whale"] = null;
  let price: number | undefined;
  const seen = new Set<number>();
  const blocks: LevelBlock[] = [];
  for (const block of [...range.blocks].sort((a, b) => a.number - b.number)) {
    if (seen.has(block.number)) continue;
    seen.add(block.number);
    const transactions = (transactionsOf.get(block.number) ?? []).sort((a, b) => a.transaction_index - b.transaction_index);
    const byKind = new Map<TargetKind, Target[]>();
    const add = (target: Target | null) => {
      if (!target) return;
      const list = byKind.get(target.kind) ?? [];
      list.push(target);
      byKind.set(target.kind, list);
    };
    const graffiti = readableText(block.extra_data);
    const minedByWork = block.number < 15_537_394 && about.chainId === 1;
    if (minedByWork && transactions.length < 40) {
      add({ kind: "reward", label: graffiti ? `Block reward. Miner says "${graffiti}"` : `Block reward: ${blockReward(block.number)} ETH`, tx: block.hash });
    }
    const moves = { paidOut: 0, collected: 0 };
    for (const transaction of transactions) {
      const logs = logsOf.get(`${block.number}:${transaction.transaction_index}`) ?? [];
      const move = about.chapter === "halt" ? exchangeMove(transaction, logs) : null;
      if (move) moves[move]++;
      for (const log of logs) price = dollarPrice(about.chapter, log) ?? price;
      add(targetFromTransaction(transaction));
      for (const log of logs) add(targetFromLog(log, transaction.hash));
      const ether = Number(BigInt(transaction.value) / 10n ** 15n) / 1000;
      if (ether >= 100 && (whale === null || ether > whale.ether)) whale = { block: block.number, ether, tx: transaction.hash };
    }
    if (boxes && !boxes.includes(seen.size - 1)) continue;
    blocks.push({
      number: block.number,
      hash: block.hash,
      time: hexToNumber(block.timestamp),
      fullness: hexToNumber(block.gas_limit) === 0 ? 0 : Math.round((hexToNumber(block.gas_used) / hexToNumber(block.gas_limit)) * 100) / 100,
      baseFee: Math.round(hexToNumber(block.base_fee_per_gas) / 1e6) / 1000,
      graffiti,
      transactions: transactions.length,
      logs: logCount.get(block.number) ?? 0,
      ...(price === undefined ? {} : { price: Math.round(price * 1000) / 1000 }),
      ...(about.chapter === "halt" ? moves : {}),
      targets: pickVaried(byKind, MAX_TARGETS),
    });
  }
  return {
    ...about,
    recordedAt: new Date().toISOString(),
    milliseconds: range.milliseconds,
    transactions: range.transactions.length,
    logs: range.logs.length,
    blocks,
    whale,
  };
}

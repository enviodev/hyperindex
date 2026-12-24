// The wooden pieces a player clicks into a machine that already works. Each adds one more thing envio
// can do, in files of its own, so the answer the machine gave before stays the answer.
import type { ChapterId } from "./chapters.ts";
import { cleanName, shortAddress } from "./clean.ts";
import type { IndexerSpec } from "./types.ts";

/** What a run with each piece brings back. The next ride is furnished with these. */
export interface PieceRows {
  ballots: { proposal: number; yes: number; no: number; /** Paid in fees, just to vote. */ ether: number };
  kittens: { id: number; mother: number | null; father: number | null; /** 0 for a kitten with no parents. */ generation: number; kittens: number };
  stalls: { /** `null` until it has had a hundred customers, or when nobody knows. */ name: string | null; customers: number; address: string; openedAtBlock: number };
  dollhouses: { wallet: string; /** Held at the end. 0: the lights are out. */ deeds: number; /** The most it ever held. */ most: number };
  slide: { block: number; /** What one "dollar" sold for. */ price: number; exits: number };
  lamps: { /** What the miner signs blocks with. */ name: string | null; miner: string; blocks: number; lastBlock: number };
  till: { /** In UTC, such as "2022-11-08T10". */ hour: string; count: number; reverted: number };
  sieve: { kind: "printed" | "shredded"; dollars: number; block: number };
  postman: { id: string; block: number; seal: string };
  junction: { chainId: number; name: string; transfers: number; dollars: number; lastBlock: number };
  doorbells: { account: string; /** A face or a fingerprint. */ passkeys: number; /** The old kind, long and easy to lose. */ keys: number };
  choir: { address: string; events: number; /** The contract the player looked up. */ isYours: boolean };
}
export type PieceId = keyof PieceRows;
export type PieceRow = PieceRows[PieceId];

/** The one number worth saying out loud. */
export interface PieceFact {
  value: string;
  says: string;
}

type Entity = Record<string, any>;
interface Read {
  entity: string;
  orderBy: string;
  descending: boolean;
  limit: number;
}
interface PieceContract {
  name: string;
  event: string;
  /** Absent: every contract that says it, or the ones registered while running. */
  address?: string;
}

export interface PieceOf<Id extends PieceId> {
  id: Id;
  /** A toy's name. */
  name: string;
  /** What it does, for somebody who has never seen a blockchain or code. */
  plain: string;
  /** What envio calls it. */
  feature: string;
  docs: string;
  /** The lines that make it happen, as they are in the file. */
  snippet: string;
  contracts: PieceContract[];
  /** More chains for the same contract, each from its newest block on. */
  alsoChains: { id: number; name: string; address: string }[];
  schema: string;
  handlers(spec: IndexerSpec): string;
  reads: Read[];
  /** At most 60, most interesting first unless they are a line through time. */
  toRows(spec: IndexerSpec, ...entities: Entity[][]): PieceRows[Id][];
  toFact(rows: PieceRows[Id][], ...entities: Entity[][]): PieceFact | null;
}
export type Piece = { [Id in PieceId]: PieceOf<Id> }[PieceId];

export const MOST_ROWS = 60;

const DOCS = "https://docs.envio.dev/docs/HyperIndex";
const NOWHERE = "0x0000000000000000000000000000000000000000";
const whole = (value: number | bigint) => Number(value).toLocaleString("en-US");
/** Big numbers come out of Postgres as text. */
const units = (value: unknown, decimals: number) => Number(value ?? 0) / 10 ** decimals;
const rounded = (value: number, digits: number) => Number(value.toFixed(digits));
const everyOne = (entity: string): Read => ({ entity, orderBy: "id", descending: false, limit: 1 });

/** Where the exchange's last customer was paid: 8 November 2022, 10:59 UTC. */
const SILENCE = Date.parse("2022-11-08T11:00Z");
const HOUR = 3_600_000;

const ballots: PieceOf<"ballots"> = {
  id: "ballots",
  name: "The Penny Slot",
  plain: "Checks what each vote cost to cast. Democracy is free. Delivery is extra.",
  feature: "field selection",
  docs: `${DOCS}/event-handlers`,
  snippet: `  {
    contract: "TheDAO",
    event: "Voted",
    fields: { transaction: ["gasUsed", "gasPrice"] },
  },`,
  contracts: [],
  alsoChains: [],
  schema: `type Ballot {
  id: ID!
  yes: Int!
  no: Int!
  votes: Int!
  weiSpent: BigInt!
}

type PennyJar {
  id: ID!
  weiSpent: BigInt!
}
`,
  handlers: () => `import { indexer } from "envio";

indexer.onEvent(
  {
    contract: "TheDAO",
    event: "Voted",
    fields: { transaction: ["gasUsed", "gasPrice"] },
  },
  async ({ event, context }) => {
    const { position, proposalID } = event.params;
    const { gasUsed, gasPrice } = event.transaction;
    const fee = gasUsed * (gasPrice ?? 0n);
    const [ballot, jar] = await Promise.all([
      context.Ballot.getOrCreate({ id: String(proposalID), yes: 0, no: 0, votes: 0, weiSpent: 0n }),
      context.PennyJar.getOrCreate({ id: "jar", weiSpent: 0n }),
    ]);
    context.Ballot.set({
      ...ballot,
      yes: ballot.yes + (position ? 1 : 0),
      no: ballot.no + (position ? 0 : 1),
      votes: ballot.votes + 1,
      weiSpent: ballot.weiSpent + fee,
    });
    context.PennyJar.set({ ...jar, weiSpent: jar.weiSpent + fee });
  },
);
`,
  reads: [{ entity: "Ballot", orderBy: "votes", descending: true, limit: MOST_ROWS }, everyOne("PennyJar")],
  toRows: (_, found = []) =>
    found.map((ballot) => ({ proposal: Number(ballot["id"]), yes: ballot["yes"], no: ballot["no"], ether: rounded(units(ballot["weiSpent"], 18), 4) })),
  toFact: (_, __, [jar] = []) =>
    jar ? { value: units(jar["weiSpent"], 18).toFixed(2), says: "ether, spent on postage for having an opinion." } : null,
};

const kittens: PieceOf<"kittens"> = {
  id: "kittens",
  name: "The Family Album",
  plain: "Remembers every kitten's mother and father. Somebody has to, and the kittens never write.",
  feature: "entity relationships",
  docs: `${DOCS}/schema`,
  snippet: `type Kitten {
  id: ID!
  mother: Kitten
  father: Kitten
  generation: Int!
  kittens: Int!
}`,
  contracts: [],
  alsoChains: [],
  schema: `type Kitten {
  id: ID!
  mother: Kitten
  father: Kitten
  generation: Int!
  kittens: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

indexer.onEvent(
  { contract: "CryptoKitties", event: "Birth" },
  async ({ event, context }) => {
    const { kittyId, matronId, sireId } = event.params;
    // Number 0 is nobody. The first kittens have no parents.
    const [mother, father] = await Promise.all([
      matronId ? context.Kitten.get(String(matronId)) : undefined,
      sireId ? context.Kitten.get(String(sireId)) : undefined,
    ]);
    if (mother) context.Kitten.set({ ...mother, kittens: mother.kittens + 1 });
    if (father) context.Kitten.set({ ...father, kittens: father.kittens + 1 });
    context.Kitten.set({
      id: String(kittyId),
      mother_id: mother?.id,
      father_id: father?.id,
      generation: Math.max(mother?.generation ?? -1, father?.generation ?? -1) + 1,
      kittens: 0,
    });
  },
);
`,
  reads: [
    { entity: "Kitten", orderBy: "generation", descending: true, limit: 30 },
    { entity: "Kitten", orderBy: "kittens", descending: true, limit: 30 },
  ],
  toRows: (_, youngest = [], busiest = []) => {
    const parent = (id: unknown) => (id === null || id === undefined ? null : Number(id));
    const once = new Map([...busiest, ...youngest].map((kitten) => [kitten["id"], kitten]));
    return [...once.values()].map((kitten) => ({
      id: Number(kitten["id"]),
      mother: parent(kitten["mother_id"]),
      father: parent(kitten["father_id"]),
      generation: kitten["generation"],
      kittens: kitten["kittens"],
    }));
  },
  toFact: (rows) =>
    rows.length === 0 ? null : { value: whole(Math.max(...rows.map((row) => row.generation))), says: "generations of kittens, in under a month." },
};

const stalls: PieceOf<"stalls"> = {
  id: "stalls",
  name: "The Market Bell",
  plain: "Rings when somebody opens a new stall, then follows that stall forever. Nobody told it the address. It listened.",
  feature: "contractRegister",
  docs: `${DOCS}/dynamic-contracts`,
  snippet: `// A new stall is a new contract. From here on, follow it too.
indexer.contractRegister(
  { contract: "UniswapFactory", event: "PairCreated" },
  async ({ event, context }) => {
    context.chain.Stall.add(event.params.pair);
  },
);`,
  contracts: [
    { name: "UniswapFactory", event: "PairCreated(address indexed token0, address indexed token1, address pair, uint256 index)", address: "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f" },
    { name: "Stall", event: "Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)" },
  ],
  alsoChains: [],
  schema: `type Stall {
  id: ID!
  token: String!
  name: String
  openedAtBlock: Int!
  customers: Int!
}

type Market {
  id: ID!
  stalls: Int!
}
`,
  handlers: () => `import { createEffect, indexer, S } from "envio";

const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";

// Asks Sourcify what a contract is called. Not knowing is fine, so it never holds the market up.
const nameOf = createEffect(
  {
    name: "nameOf",
    mode: "readWithSpeculativeInput",
    crossChain: false,
    input: S.string,
    output: S.nullable(S.string),
    cache: true,
    rateLimit: { calls: 20, per: "second" },
    timeout: { seconds: 10 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 5 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input: token, context }) => {
    try {
      const url = \`https://sourcify.dev/server/v2/contract/\${context.chain.id}/\${token}?fields=compilation\`;
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (response.ok) {
        const contract = (await response.json()) as { compilation?: { name?: string } };
        return contract.compilation?.name ?? null;
      }
    } catch {
      // No answer is an answer.
    }
    context.cache = false;
    return null;
  },
);

// A new stall is a new contract. From here on, follow it too.
indexer.contractRegister(
  { contract: "UniswapFactory", event: "PairCreated" },
  async ({ event, context }) => {
    context.chain.Stall.add(event.params.pair);
  },
);

indexer.onEvent(
  { contract: "UniswapFactory", event: "PairCreated" },
  async ({ event, context }) => {
    const { token0, token1, pair } = event.params;
    const market = await context.Market.getOrCreate({ id: "market", stalls: 0 });
    context.Market.set({ ...market, stalls: market.stalls + 1 });
    context.Stall.set({
      id: pair,
      token: token0 === WETH ? token1 : token0,
      name: undefined,
      openedAtBlock: event.block.number,
      customers: 0,
    });
  },
);

indexer.onEvent({ contract: "Stall", event: "Swap" }, async ({ event, context }) => {
  const stall = await context.Stall.get(event.srcAddress);
  if (!stall) return;
  const customers = stall.customers + 1;
  // The hundredth customer pays for the sign.
  const name = customers === 100 ? await context.effect(nameOf, stall.token) : stall.name;
  context.Stall.set({ ...stall, customers, name: name ?? undefined });
});
`,
  reads: [{ entity: "Stall", orderBy: "customers", descending: true, limit: MOST_ROWS }, everyOne("Market")],
  toRows: (_, found = []) =>
    found.map((stall) => ({
      // Every contract written in Vyper is called that.
      name: stall["name"] && stall["name"] !== "Vyper_contract" ? cleanName(stall["name"]) : null,
      customers: stall["customers"],
      address: shortAddress(stall["id"]),
      openedAtBlock: stall["openedAtBlock"],
    })),
  toFact: (_, __, [market] = []) => (market ? { value: whole(market["stalls"]), says: "new stalls in ten days. Nobody checked the kitchen." } : null),
};

const dollhouses: PieceOf<"dollhouses"> = {
  id: "dollhouses",
  name: "The Dollhouse Key",
  plain: "Looks in again at the end of the evening, to see who still has their land and who sold it.",
  feature: "entities",
  docs: `${DOCS}/schema`,
  snippet: `    context.Dollhouse.set({ ...buyer, deeds: buyer.deeds + 1, most: Math.max(buyer.most, buyer.deeds + 1) });
    if (seller) context.Dollhouse.set({ ...seller, deeds: seller.deeds - 1 });
    const arrived = buyer.deeds === 0 ? 1 : 0;
    const left = seller?.deeds === 1 ? 1 : 0;
    context.Street.set({ ...street, lightsOn: street.lightsOn + arrived - left });`,
  contracts: [],
  alsoChains: [],
  schema: `type Dollhouse {
  id: ID!
  deeds: Int!
  most: Int!
}

type Street {
  id: ID!
  lightsOn: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

indexer.onEvent(
  { contract: "Otherdeed", event: "Transfer" },
  async ({ event, context }) => {
    const { from, to } = event.params;
    if (from === to) return;
    const [seller, buyer, street] = await Promise.all([
      context.Dollhouse.get(from), // Nobody, when the land is new
      context.Dollhouse.getOrCreate({ id: to, deeds: 0, most: 0 }),
      context.Street.getOrCreate({ id: "street", lightsOn: 0 }),
    ]);
    context.Dollhouse.set({ ...buyer, deeds: buyer.deeds + 1, most: Math.max(buyer.most, buyer.deeds + 1) });
    if (seller) context.Dollhouse.set({ ...seller, deeds: seller.deeds - 1 });
    const arrived = buyer.deeds === 0 ? 1 : 0;
    const left = seller?.deeds === 1 ? 1 : 0;
    context.Street.set({ ...street, lightsOn: street.lightsOn + arrived - left });
  },
);
`,
  reads: [
    { entity: "Dollhouse", orderBy: "deeds", descending: true, limit: 35 },
    { entity: "Dollhouse", orderBy: "most", descending: true, limit: 1000 },
    everyOne("Street"),
  ],
  toRows: (_, biggest = [], once = []) =>
    [...biggest.filter((house) => house["deeds"] > 0), ...once.filter((house) => house["deeds"] === 0).slice(0, 25)].map((house) => ({
      wallet: shortAddress(house["id"]),
      deeds: house["deeds"],
      most: house["most"],
    })),
  toFact: (_, __, ___, [street] = []) => (street ? { value: whole(street["lightsOn"]), says: "still had some at the end. The others had already moved out." } : null),
};

const slide: PieceOf<"slide"> = {
  id: "slide",
  name: "The Slide",
  plain: "Writes the price on the wall every couple of hours, even when nobody is looking. Especially then.",
  feature: "onBlock",
  docs: `${DOCS}/event-handlers`,
  snippet: `// Every 640th block, whether or not anything happened in it.
indexer.onBlock(
  {
    name: "WritePriceOnTheWall",
    where: () => ({ block: { number: { _gte: 14726564, _every: 640 } } }),
  },`,
  contracts: [],
  alsoChains: [],
  schema: `type Door {
  id: ID!
  price: Float!
  exits: Int!
}

type PriceOnTheWall {
  id: ID!
  block: Int!
  price: Float!
  exits: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

// UST, DAI, USDC and USDT, in the order the pool keeps them
const DECIMALS = [6, 18, 6, 6];

indexer.onEvent(
  { contract: "CurveUSTPool", event: "TokenExchangeUnderlying" },
  async ({ event, context }) => {
    const { sold_id, tokens_sold, bought_id, tokens_bought } = event.params;
    const door = await context.Door.getOrCreate({ id: "door", price: 1, exits: 0 });
    const paid = Number(tokens_sold) / 1e6;
    const got = Number(tokens_bought) / 10 ** DECIMALS[Number(bought_id)]!;
    // Small change rounds badly.
    const isAPrice = sold_id === 0n && paid >= 500;
    context.Door.set({ ...door, exits: door.exits + 1, price: isAPrice ? got / paid : door.price });
  },
);

// Every 640th block, whether or not anything happened in it.
indexer.onBlock(
  {
    name: "WritePriceOnTheWall",
    where: () => ({ block: { number: { _gte: 14726564, _every: 640 } } }),
  },
  async ({ block, context }) => {
    const door = await context.Door.getOrCreate({ id: "door", price: 1, exits: 0 });
    context.PriceOnTheWall.set({ id: String(block.number), block: block.number, price: door.price, exits: door.exits });
  },
);
`,
  reads: [{ entity: "PriceOnTheWall", orderBy: "block", descending: false, limit: MOST_ROWS }],
  toRows: (_, found = []) => found.map((spot) => ({ block: spot["block"], price: rounded(spot["price"], 3), exits: spot["exits"] })),
  toFact: (rows) => {
    if (rows.length === 0) return null;
    return { value: `$${Math.min(...rows.map((row) => row.price)).toFixed(2)}`, says: "for one dollar, at the lowest the wall ever saw." };
  },
};

const lamps: PieceOf<"lamps"> = {
  id: "lamps",
  name: "The Lamp Board",
  plain: "Reads who made each block on the last day of mining, before it was switched off. Some signed.",
  feature: "onBlock with block fields",
  docs: `${DOCS}/event-handlers`,
  snippet: `indexer.onBlock(
  {
    name: "LastShift",
    where: () => ({ block: { number: { _gte: LAST_MINED_BLOCK - 6500 } } }),
    fields: { block: ["miner", "extraData"] },
  },`,
  contracts: [],
  alsoChains: [],
  schema: `type Lamp {
  id: ID!
  signature: String!
  blocks: Int!
  lastBlock: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

const LAST_MINED_BLOCK = 15537393;

// The last day of mining. Who still had the light on?
indexer.onBlock(
  {
    name: "LastShift",
    where: () => ({ block: { number: { _gte: LAST_MINED_BLOCK - 6500 } } }),
    fields: { block: ["miner", "extraData"] },
  },
  async ({ block, context }) => {
    const lamp = await context.Lamp.get(block.miner);
    const signature = Buffer.from(block.extraData.slice(2), "hex").toString("latin1");
    context.Lamp.set({
      id: block.miner,
      signature: signature.replace(/[^\\x20-\\x7e]/g, ""),
      blocks: (lamp?.blocks ?? 0) + 1,
      lastBlock: block.number,
    });
  },
);
`,
  reads: [{ entity: "Lamp", orderBy: "blocks", descending: true, limit: MOST_ROWS }],
  toRows: (_, found = []) =>
    found.map((lamp) => ({ name: cleanName(lamp["signature"]), miner: shortAddress(lamp["id"]), blocks: lamp["blocks"], lastBlock: lamp["lastBlock"] })),
  toFact: (rows) => (rows.length === 0 ? null : { value: whole(rows.length), says: "lamps were still lit that day. Then somebody found the switch." }),
};

const till: PieceOf<"till"> = {
  id: "till",
  name: "The Till Bell",
  plain: "Dings whenever the exchange pays a customer. Listen for the ding. Keep listening.",
  feature: "onTransaction",
  docs: `${DOCS}/event-handlers`,
  snippet: `// No contract and no event. Just whatever these two wallets sent.
indexer.onTransaction(
  {
    name: "TillBell",
    where: () => ({ transaction: { from: TILLS, status: [0, 1] } }),
    fields: { transaction: ["status"], block: ["timestamp"] },
  },`,
  contracts: [],
  alsoChains: [],
  schema: `type HourAtTheTill {
  id: ID!
  count: Int!
  reverted: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

const TILLS = ["0x2FAF487A4414Fe77e2327F0bf4AE2a264a776AD2", "0xC098B2a3Aa256D2140208C3de6543aAEf5cd3A94"] as const;

// No contract and no event. Just whatever these two wallets sent.
indexer.onTransaction(
  {
    name: "TillBell",
    where: () => ({ transaction: { from: TILLS, status: [0, 1] } }),
    fields: { transaction: ["status"], block: ["timestamp"] },
  },
  async ({ transaction, context }) => {
    const id = new Date(transaction.block.timestamp * 1000).toISOString().slice(0, 13);
    const hour = await context.HourAtTheTill.getOrCreate({ id, count: 0, reverted: 0 });
    context.HourAtTheTill.set({
      ...hour,
      count: hour.count + 1,
      reverted: hour.reverted + (transaction.status === 0 ? 1 : 0),
    });
  },
);
`,
  reads: [{ entity: "HourAtTheTill", orderBy: "id", descending: false, limit: 1000 }],
  toRows: (_, found = []) =>
    found
      .filter((hour) => {
        const start = Date.parse(`${hour["id"]}:00Z`);
        return start >= SILENCE - 48 * HOUR && start < SILENCE + 12 * HOUR;
      })
      .map((hour) => ({ hour: hour["id"], count: hour["count"], reverted: hour["reverted"] })),
  toFact: (rows) => {
    const [last, next] = ["2022-11-08T10", "2022-11-08T11"].map((hour) => rows.find((row) => row.hour === hour)?.count);
    return last === undefined || next === undefined ? null : { value: `${whole(last)} → ${whole(next)}`, says: "dings an hour, before and after eleven o'clock." };
  },
};

const sieve: PieceOf<"sieve"> = {
  id: "sieve",
  name: "The Sieve",
  plain: "Shakes every digital dollar and keeps two kinds: brand new ones, and ones being torn up.",
  feature: "where filters",
  docs: `${DOCS}/wildcard-indexing`,
  snippet: `  // Dollars from nowhere were just printed. Dollars to nowhere were just torn up.
  {
    contract: "USDC",
    event: "Transfer",
    where: { params: [{ from: NOWHERE }, { to: NOWHERE }] },
  },`,
  contracts: [{ name: "USDC", event: "Transfer(address indexed from, address indexed to, uint256 value)", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }],
  alsoChains: [],
  schema: `type Banknote {
  id: ID!
  isNew: Boolean!
  value: BigInt!
  block: Int!
}

type Shredder {
  id: ID!
  value: BigInt!
}
`,
  handlers: () => `import { indexer } from "envio";

const NOWHERE = "${NOWHERE}";

indexer.onEvent(
  // Dollars from nowhere were just printed. Dollars to nowhere were just torn up.
  {
    contract: "USDC",
    event: "Transfer",
    where: { params: [{ from: NOWHERE }, { to: NOWHERE }] },
  },
  async ({ event, context }) => {
    const { from, value } = event.params;
    const isNew = from === NOWHERE;
    context.Banknote.set({ id: \`\${event.block.number}_\${event.logIndex}\`, isNew, value, block: event.block.number });
    const shredder = await context.Shredder.getOrCreate({ id: "shredder", value: 0n });
    if (!isNew) context.Shredder.set({ ...shredder, value: shredder.value + value });
  },
);
`,
  reads: [{ entity: "Banknote", orderBy: "value", descending: true, limit: MOST_ROWS }, everyOne("Shredder")],
  toRows: (_, found = []) =>
    found.map((note) => ({ kind: note["isNew"] ? "printed" : "shredded", dollars: rounded(units(note["value"], 6), 2), block: note["block"] })),
  toFact: (_, __, [shredder] = []) => (shredder ? { value: `$${(units(shredder["value"], 6) / 1e9).toFixed(2)} billion`, says: "torn up in one day. On purpose. By the people who print it." } : null),
};

const postman: PieceOf<"postman"> = {
  id: "postman",
  name: "The Postman",
  plain: "Carries what was found to somebody's door. If nobody opens, the postman comes back. The postman always comes back.",
  feature: "durable delivery",
  docs: `${DOCS}/durable-delivery`,
  snippet: `    name: "postman",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { id: S.string, block: S.number, seal: S.string },`,
  contracts: [],
  alsoChains: [],
  schema: `type Letter {
  id: ID!
  block: Int!
  seal: String!
}

type Postbag {
  id: ID!
  letters: Int!
}
`,
  handlers: () => `import { createEffect, indexer, S } from "envio";

// A letter is saved together with its block, and only then sent. If the door stays shut, it is sent again.
const postman = createEffect(
  {
    name: "postman",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { id: S.string, block: S.number, seal: S.string },
    rateLimit: false,
    timeout: { seconds: 5 },
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 2 } },
      giveUpAfter: { minutes: 10 },
    },
  },
  async ({ input, context }) => {
    const door = process.env.ENVIO_DOOR_URL;
    if (!door) return context.log.info(\`Letter \${input.id}, and no door. Set ENVIO_DOOR_URL to have it brought to you.\`);
    const answer = await fetch(door, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": input.id },
      body: JSON.stringify({ kind: "letter", ...input }),
    });
    if (!answer.ok) throw new Error("Nobody opened the door.");
  },
);

indexer.onEvent(
  { contract: "Umbra", event: "Announcement" },
  async ({ event, context }) => {
    const bag = await context.Postbag.getOrCreate({ id: "bag", letters: 0 });
    context.Postbag.set({ ...bag, letters: bag.letters + 1 });
    // One in a hundred. The postman has a back.
    if (bag.letters % 100 !== 0) return;
    const letter = {
      id: \`\${event.block.number}_\${event.logIndex}\`,
      block: event.block.number,
      seal: event.params.ciphertext.slice(2, 10),
    };
    context.Letter.set(letter);
    context.effect(postman, letter);
  },
);
`,
  reads: [{ entity: "Letter", orderBy: "block", descending: true, limit: MOST_ROWS }, everyOne("Postbag")],
  toRows: (_, found = []) => found.map((letter) => ({ id: letter["id"], block: letter["block"], seal: letter["seal"] })),
  toFact: (_, __, [bag] = []) => (bag ? { value: whole(Math.ceil(bag["letters"] / 100)), says: "letters carried to your door. Still sealed. The postman has manners." } : null),
};

const OTHER_LINES = [
  { id: 8453, name: "Base", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  { id: 42161, name: "Arbitrum", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
  { id: 10, name: "Optimism", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
  { id: 137, name: "Polygon", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
];

const junction: PieceOf<"junction"> = {
  id: "junction",
  name: "The Junction",
  plain: "Four more railways arrive at the same station. One machine watches all five. It has not asked for a raise.",
  feature: "multichain",
  docs: `${DOCS}/multichain-indexing`,
  snippet: `  - id: 8453
    start_block: latest
    contracts:
      - name: USDC
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"`,
  contracts: [],
  alsoChains: OTHER_LINES,
  schema: `type Line {
  id: ID!
  transfers: Int!
  value: BigInt!
  lastBlock: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

// One row for each chain. Answer, in the other file, is one row for all of them.
indexer.onEvent({ contract: "USDC", event: "Transfer" }, async ({ event, context }) => {
  const id = String(event.chainId);
  const line = await context.Line.getOrCreate({ id, transfers: 0, value: 0n, lastBlock: 0 });
  context.Line.set({
    ...line,
    transfers: line.transfers + 1,
    value: line.value + event.params.value,
    lastBlock: event.block.number,
  });
});
`,
  reads: [{ entity: "Line", orderBy: "transfers", descending: true, limit: MOST_ROWS }],
  toRows: (_, found = []) =>
    found.map((line) => ({
      chainId: Number(line["id"]),
      name: OTHER_LINES.find(({ id }) => id === Number(line["id"]))?.name ?? "Ethereum",
      transfers: line["transfers"],
      dollars: rounded(units(line["value"], 6), 2),
      lastBlock: line["lastBlock"],
    })),
  toFact: (rows) => (rows.length === 0 ? null : { value: whole(rows.length), says: "railways, one station, one total. The timetable is a mess." }),
};

const doorbells: PieceOf<"doorbells"> = {
  id: "doorbells",
  name: "The Doorbell",
  plain: "Hears every account that changes its lock, on any door in town. It has no addresses. It just listens.",
  feature: "wildcard indexing",
  docs: `${DOCS}/wildcard-indexing`,
  snippet: `indexer.onEvent(
  { contract: "AnyDoor", event: "AddOwner", wildcard: true },
  async ({ event, context }) => {
    const door = await context.Doorbell.getOrCreate({ id: event.srcAddress, passkeys: 0, keys: 0 });
    // 64 bytes is a face or a fingerprint. 32 is an ordinary key.
    const isPasskey = event.params.owner.length === 2 + 64 * 2;`,
  contracts: [{ name: "AnyDoor", event: "AddOwner(uint256 indexed index, bytes owner)" }],
  alsoChains: [],
  schema: `type Doorbell {
  id: ID!
  passkeys: Int!
  keys: Int!
}

type Town {
  id: ID!
  doors: Int!
  withPasskey: Int!
}
`,
  handlers: () => `import { indexer } from "envio";

indexer.onEvent(
  { contract: "AnyDoor", event: "AddOwner", wildcard: true },
  async ({ event, context }) => {
    const door = await context.Doorbell.getOrCreate({ id: event.srcAddress, passkeys: 0, keys: 0 });
    // 64 bytes is a face or a fingerprint. 32 is an ordinary key.
    const isPasskey = event.params.owner.length === 2 + 64 * 2;
    const town = await context.Town.getOrCreate({ id: "town", doors: 0, withPasskey: 0 });
    context.Town.set({
      ...town,
      doors: town.doors + (door.passkeys + door.keys === 0 ? 1 : 0),
      withPasskey: town.withPasskey + (isPasskey && door.passkeys === 0 ? 1 : 0),
    });
    context.Doorbell.set({
      ...door,
      passkeys: door.passkeys + (isPasskey ? 1 : 0),
      keys: door.keys + (isPasskey ? 0 : 1),
    });
  },
);
`,
  reads: [
    { entity: "Doorbell", orderBy: "passkeys", descending: true, limit: 40 },
    { entity: "Doorbell", orderBy: "keys", descending: true, limit: MOST_ROWS },
    everyOne("Town"),
  ],
  toRows: (_, faces = [], old = []) =>
    [...faces.filter((door) => door["passkeys"] > 0), ...old.filter((door) => door["passkeys"] === 0)]
      .slice(0, MOST_ROWS)
      .map((door) => ({ account: shortAddress(door["id"]), passkeys: door["passkeys"], keys: door["keys"] })),
  toFact: (_, __, ___, [town] = []) => (town ? { value: whole(town["withPasskey"]), says: `of ${whole(town["doors"])} doors now open to a face or a finger.` } : null),
};

const CHOIR_BLOCKS = 1000;

const choir: PieceOf<"choir"> = {
  id: "choir",
  name: "The Choir",
  plain: "Finds everybody else singing the same line as your contract. You thought it was original. So did they.",
  feature: "wildcard indexing",
  docs: `${DOCS}/wildcard-indexing`,
  snippet: `    wildcard: true,
  },
  async ({ event, context }) => {
    const singer = await context.Singer.getOrCreate({ id: event.srcAddress, events: 0 });
    context.Singer.set({ ...singer, events: singer.events + 1 });`,
  contracts: [],
  alsoChains: [],
  schema: `type Singer {
  id: ID!
  events: Int!
}

type Choir {
  id: ID!
  singers: Int!
}
`,
  handlers: ({ contract, event, startBlock, endBlock = startBlock }) => `import { indexer } from "envio";

// The same event from any contract at all, in the last ${CHOIR_BLOCKS} blocks. All of them would take a while.
indexer.onEvent(
  {
    contract: "${contract.name}",
    event: "${event.slice(0, event.indexOf("("))}",
    where: { block: { number: { _gte: ${Math.max(startBlock, endBlock - CHOIR_BLOCKS)} } } },
    wildcard: true,
  },
  async ({ event, context }) => {
    const singer = await context.Singer.getOrCreate({ id: event.srcAddress, events: 0 });
    context.Singer.set({ ...singer, events: singer.events + 1 });
    const choir = await context.Choir.getOrCreate({ id: "choir", singers: 0 });
    if (singer.events === 0) context.Choir.set({ ...choir, singers: choir.singers + 1 });
  },
);
`,
  reads: [{ entity: "Singer", orderBy: "events", descending: true, limit: MOST_ROWS }, everyOne("Choir")],
  toRows: (spec, found = []) =>
    found.map((singer) => ({
      address: shortAddress(singer["id"]),
      events: singer["events"],
      isYours: singer["id"].toLowerCase() === spec.contract.address.toLowerCase(),
    })),
  toFact: (_, __, [all] = []) => ({ value: whole(all?.["singers"] ?? 0), says: "contracts singing the very same line, in the last thousand blocks." }),
};

export const PIECES: Partial<Record<ChapterId, Piece>> = {
  dao: ballots,
  kitties: kittens,
  defi: stalls,
  jpegs: dollhouses,
  peg: slide,
  merge: lamps,
  halt: till,
  weekend: sieve,
  letters: postman,
  head: junction,
  locks: doorbells,
  dyor: choir,
};

export const pieceById = (id: string): Piece | undefined => Object.values(PIECES).find((piece) => piece.id === id);
export const chapterOfPiece = (id: PieceId): ChapterId => (Object.keys(PIECES) as ChapterId[]).find((chapter) => PIECES[chapter]!.id === id)!;

/** What a run's `rows` are, once you know which piece was in it. `[]` when it was another one. */
export function rowsOf<Id extends PieceId>(progress: { piece?: PieceId; rows?: PieceRow[] } | null | undefined, id: Id): PieceRows[Id][] {
  return progress?.piece === id ? ((progress.rows ?? []) as PieceRows[Id][]) : [];
}

/** Runs a piece's reads against whatever holds its entities. */
export async function readPiece(spec: IndexerSpec, read: (what: Read) => Promise<Entity[]>): Promise<{ rows: PieceRow[]; fact: PieceFact | null } | null> {
  const piece = spec.piece ? pieceById(spec.piece) : undefined;
  if (!piece) return null;
  const entities = await Promise.all(piece.reads.map(read));
  // Each piece goes with its own rows, which the union has forgotten here.
  const { toRows, toFact } = piece as PieceOf<PieceId>;
  const rows = toRows(spec, ...entities).slice(0, MOST_ROWS);
  return { rows, fact: toFact(rows as never, ...entities) };
}
export type { Entity as PieceEntity, Read as PieceRead };

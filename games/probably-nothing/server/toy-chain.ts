// A chain of one: a staged chain that adds a block a second and then changes its mind about the last
// few. The indexer that reads it is a real one, and so is its rollback.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ReorgEvent } from "../shared/types.ts";

const CHAIN_ID = 1337;
const TOY = "0x1111111111111111111111111111111111111111";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BLOCK_MILLISECONDS = 900;
const FIRST_BRICKS = 3;
/** At this height the chain takes back its last blocks. */
const CHANGES_ITS_MIND_AT = 12;
const BLOCKS_TAKEN_BACK = 4;
export const LAST_BRICK = 17;

interface ToyBlock {
  number: number;
  hash: string;
  parentHash: string;
}

const hashOf = (text: string) => `0x${createHash("sha256").update(text).digest("hex")}`;
const hex = (value: number) => `0x${value.toString(16)}`;
const word = (value: string) => `0x${value.padStart(64, "0")}`;

export class ToyChain {
  private readonly blocks: ToyBlock[] = [];
  private branch = "first";
  private readonly started = Math.floor(Date.now() / 1000);
  private server: Server | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor() {
    for (let i = 0; i <= FIRST_BRICKS; i++) this.addBlock();
  }

  /** Starts answering like an Ethereum node would, and returns where. */
  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const calls = JSON.parse(body);
      const answer = (call: any) => ({ jsonrpc: "2.0", id: call.id, result: this.answer(call.method, call.params) });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(Array.isArray(calls) ? calls.map(answer) : answer(calls)));
    });
    await new Promise<void>((done, fail) => this.server!.once("error", fail).listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  /** Blocks only come once somebody watches: before that, nobody would see them. */
  beginAddingBlocks(): void {
    this.timer ??= setInterval(() => {
      if (this.branch === "first" && this.height === CHANGES_ITS_MIND_AT) {
        this.branch = "second";
        this.blocks.length -= BLOCKS_TAKEN_BACK;
        for (let i = 0; i <= BLOCKS_TAKEN_BACK; i++) this.addBlock();
      } else if (this.height < LAST_BRICK) this.addBlock();
    }, BLOCK_MILLISECONDS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.server?.close();
    this.server?.closeAllConnections();
  }

  get height(): number {
    return this.blocks.length - 1;
  }

  private addBlock(): void {
    const number = this.blocks.length;
    this.blocks.push({ number, hash: hashOf(`${this.branch} ${number}`), parentHash: this.blocks[number - 1]?.hash ?? word("0") });
  }

  answer(method: string, params: any[]): unknown {
    const at = (tag: string) => (/^0x/.test(tag) ? this.blocks[Number(tag)] : this.blocks.at(-1));
    switch (method) {
      case "eth_chainId":
        return hex(CHAIN_ID);
      case "eth_blockNumber":
        return hex(this.height);
      case "eth_getBlockByNumber":
        return this.describe(at(params[0]));
      case "eth_getBlockByHash":
        return this.describe(this.blocks.find(({ hash }) => hash === params[0]));
      case "eth_getLogs": {
        const [from, to] = [Number(params[0].fromBlock), Number(params[0].toBlock)];
        // One brick in each block but the very first.
        return this.blocks.filter(({ number }) => number > 0 && number >= from && number <= to).map((block) => this.brickIn(block));
      }
      default:
        return null;
    }
  }

  private brickIn({ number, hash }: ToyBlock) {
    return {
      address: TOY, topics: [TRANSFER, word("0"), word("1")], data: word("1"), blockNumber: hex(number), blockHash: hash,
      transactionHash: hashOf(`brick ${hash}`), transactionIndex: "0x0", logIndex: "0x0", removed: false,
    };
  }

  private describe(block: ToyBlock | undefined) {
    if (!block) return null;
    const none = word("0");
    return {
      number: hex(block.number), hash: block.hash, parentHash: block.parentHash, timestamp: hex(this.started + block.number),
      nonce: "0x0000000000000000", sha3Uncles: none, logsBloom: `0x${"0".repeat(512)}`, transactionsRoot: none, stateRoot: none,
      receiptsRoot: none, miner: TOY, difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", size: "0x1", gasLimit: "0x1",
      gasUsed: "0x0", uncles: [], transactions: [], baseFeePerGas: "0x1", mixHash: none,
    };
  }
}

/** The indexer that watches it, and tells the game about every block and every block that wasn't. */
export const toyIndexer = (rpcUrl: string): Record<string, string> => ({
  "config.yaml": `name: toy-chain
contracts:
  - name: Bricks
    events:
      - event: "Transfer(address indexed from, address indexed to, uint256 value)"
chains:
  - id: ${CHAIN_ID}
    start_block: 0
    max_reorg_depth: 10
    rpc:
      - url: ${rpcUrl}
        for: sync
        polling_interval: 200
    contracts:
      - name: Bricks
        address: "${TOY}"
`,
  "schema.graphql": `type Tower {
  id: ID!
  bricks: Int!
}
`,
  "src/handlers/handlers.ts": `import { createEffect, indexer, S } from "envio";

const tellTheGame = createEffect(
  {
    name: "tellTheGame",
    mode: "durableDeliveryAfterCommit",
    crossChain: false,
    ordering: "unordered",
    input: { kind: S.string, block: S.number },
    rateLimit: false,
    timeout: { seconds: 5 },
    retry: {
      backoff: { initial: { milliseconds: 100 }, factor: 2, max: { seconds: 1 } },
      giveUpAfter: { minutes: 1 },
    },
  },
  async ({ input }) => {
    const answer = await fetch(process.env.ENVIO_DOOR_URL!, { method: "POST", body: JSON.stringify(input) });
    if (!answer.ok) throw new Error("Nobody opened the door.");
  },
);

indexer.onEvent({ contract: "Bricks", event: "Transfer" }, async ({ event, context }) => {
  const tower = await context.Tower.getOrCreate({ id: "tower", bricks: 0 });
  context.Tower.set({ ...tower, bricks: tower.bricks + 1 });
  context.effect(tellTheGame, { kind: "brick", block: event.block.number });
});

// The chain changed its mind. envio has already put the tower back to what it was.
indexer.onRollback(async ({ rollback, context }) => {
  context.effect(tellTheGame, { kind: "topple", block: rollback.progressBlockAfter.number });
});
`,
  "package.json": `${JSON.stringify({ name: "toy-chain", type: "module", private: true, dependencies: { envio: "3.21.0" } }, null, 2)}\n`,
});

/** Messages go out side by side, so bricks can arrive in any order. A tower is built from the bottom. */
export function inOrder(emit: (event: ReorgEvent) => void): (parcel: Record<string, unknown>) => boolean {
  const early = new Set<number>();
  let next = 1;
  return ({ kind, block }) => {
    if (typeof block !== "number") return false;
    if (kind === "topple") {
      early.clear();
      next = block + 1;
      emit({ kind: "topple", to: block });
    } else if (block >= next) early.add(block);
    while (early.delete(next)) emit({ kind: "brick", n: next++ });
    return true;
  };
}

import { createEffect, S } from "envio";
import { indexer } from "envio";
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  http,
  parseAbi,
} from "viem";
import { arbitrum, mainnet } from "viem/chains";

// Create Viem clients per chain for RPC reads
const CHAIN_CLIENTS: Record<number, ReturnType<typeof createPublicClient>> = {
  1: createPublicClient({
    chain: mainnet,
    transport: http(process.env.ENVIO_ETHEREUM_MAINNET_RPC!, { batch: true }),
  }),
  42161: createPublicClient({
    chain: arbitrum,
    transport: http(process.env.ENVIO_ARBITRUM_RPC!, { batch: true }),
  }),
};

// Minimal ABI to fetch ERC20 decimals
const ERC20_ABI = parseAbi(["function decimals() view returns (uint8)"]);

// Effect to fetch token metadata (decimals)
const fetchTokenDetails = createEffect(
  {
    name: "fetchTokenDetails", // Name used internally for the effect
    mode: "readWithSpeculativeInput", // Returns data to the handler that calls it
    crossChain: false, // Each chain gets its own cache, and context.chain.id picks the RPC client
    input: S.string, // Input: token address
    output: {
      decimal: S.number, // Output: decimal value for the token
    },
    rateLimit: false, // Disable rate limiting for this effect
    timeout: { seconds: 10 }, // Limits one attempt
    // A throw is retried until an attempt returns, and indexing waits for it
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ input, context }) => {
    try {
      const client = CHAIN_CLIENTS[context.chain.id];
      if (!client) {
        context.log.warn(
          `No RPC client configured for chainId ${context.chain.id}`,
        );
        return { decimal: 18 };
      }

      // Call token.decimals() via RPC
      const decimals = await client.readContract({
        address: input as `0x${string}`,
        abi: ERC20_ABI,
        functionName: "decimals",
      });

      return { decimal: Number(decimals) };
    } catch (error) {
      // A revert, or an address with no contract code, won't pass for this
      // token: fall back to 18 decimals, which most tokens use. Anything else
      // (network, rate limit) is thrown, retried, and indexing waits for it.
      const notAToken =
        error instanceof BaseError &&
        error.walk(
          (cause) =>
            cause instanceof ContractFunctionRevertedError ||
            cause instanceof ContractFunctionZeroDataError,
        );
      if (!notAToken) throw error;
      context.log.warn(`Token ${input} has no decimals(): using 18`);
      return { decimal: 18 };
    }
  },
);

// Handle Uniswap V3 PoolCreated event
indexer.onEvent(
  { contract: "UniswapV3Factory", event: "PoolCreated" },
  async ({ event, context }) => {
    // Run both token decimal fetches in parallel
    const [token0Details, token1Details] = await Promise.all([
      context.effect(fetchTokenDetails, event.params.token0),
      context.effect(fetchTokenDetails, event.params.token1),
    ]);

    // Entity data for indexing
    const entity = {
      id: event.params.pool, // Pool address
      token0: event.params.token0, // Token0 address
      token0Decimals: token0Details.decimal, // Fetched token0 decimals
      token1: event.params.token1, // Token1 address
      token1Decimals: token1Details.decimal, // Fetched token1 decimals
      fee: event.params.fee, // Fee tier
      tickSpacing: event.params.tickSpacing, // Pool tick spacing
      pool: event.params.pool, // Pool address
    };

    // Store entity
    context.UniswapV3Factory_PoolCreated.set(entity);
  },
);

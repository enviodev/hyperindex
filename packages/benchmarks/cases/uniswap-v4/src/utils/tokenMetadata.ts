import { ADDRESS_ZERO } from "./constants";
import { getChainConfig } from "./chains";
import { createEffect, S, type EvmChainId } from "envio";

const TokenMetadata = S.schema({
  name: S.string,
  symbol: S.string,
  decimals: S.number,
});
type TokenMetadata = S.Output<typeof TokenMetadata>;

export const getTokenMetadata = createEffect(
  {
    name: "getTokenMetadata",
    input: S.tuple((t) => ({
      address: t.item(0, S.address),
      chainId: t.item(1, S.number as S.Schema<EvmChainId>),
    })),
    output: TokenMetadata,
    mode: "readWithSpeculativeInput",
    // Per chain, as before: `disable_default_cross_chain: true` made the old
    // default false, and keeping it keeps the per-chain caches in .envio/cache.
    crossChain: false,
    rateLimit: false,
    cache: true,
    timeout: { seconds: 10 },
    // A throw is retried until it succeeds, and indexing waits for it.
    retry: {
      backoff: { initial: { milliseconds: 250 }, factor: 2, max: { seconds: 10 } },
      giveUpAfter: "neverSoUnhandledErrorsBlockIndexing",
    },
  },
  async ({ context, input: { address, chainId } }) => {
    // Handle native token
    if (address.toLowerCase() === ADDRESS_ZERO.toLowerCase()) {
      const chainConfig = getChainConfig(chainId);
      return {
        name: chainConfig.nativeTokenDetails.name,
        symbol: chainConfig.nativeTokenDetails.symbol,
        decimals: Number(chainConfig.nativeTokenDetails.decimals),
      };
    }

    // Check for token overrides in chain config
    const chainConfig = getChainConfig(chainId);
    const tokenOverride = chainConfig.tokenOverrides.find(
      (t) => t.address.toLowerCase() === address.toLowerCase()
    );

    if (tokenOverride) {
      return {
        name: tokenOverride.name,
        symbol: tokenOverride.symbol,
        decimals: Number(tokenOverride.decimals),
      };
    }

    // Stands for the RPC call: the same delay and answer for every runtime.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { name: "T" + address.slice(2, 6), symbol: "T", decimals: 18 };
  }
);

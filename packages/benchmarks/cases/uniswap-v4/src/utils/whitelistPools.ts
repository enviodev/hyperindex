import { BigDecimal, type EvmOnEventContext } from "envio";
import type { ChainConfig } from "./chains";
import { ADDRESS_ZERO } from "./constants";

/**
 * A pool is listed while its whitelisted side is worth at least this share of
 * minimumNativeLocked. findNativePerToken ignores pools below the full minimum,
 * so listing from a tenth of it leaves room for the whitelisted token's price
 * to move up to 10x between two events on the pool.
 */
const LISTING_SHARE = new BigDecimal("0.1");

const addressOf = (tokenId: string) =>
  tokenId.slice(tokenId.indexOf("_") + 1);

/**
 * Whether findNativePerToken prices `tokenId` through pools against `otherId`.
 * Native, wrapped native and stablecoins have a direct price and never read
 * their list, so they don't get one.
 */
function isPricingRoute(
  chainConfig: ChainConfig,
  tokenId: string,
  otherId: string
): boolean {
  const address = addressOf(tokenId);
  return (
    chainConfig.whitelistTokens.includes(addressOf(otherId)) &&
    address !== ADDRESS_ZERO &&
    address !== chainConfig.wrappedNativeAddress &&
    !chainConfig.stablecoinAddresses.includes(address)
  );
}

async function syncRoute(
  context: EvmOnEventContext,
  chainConfig: ChainConfig,
  poolId: string,
  tokenId: string,
  otherId: string,
  otherLocked: BigDecimal,
  otherDerivedETH: BigDecimal
): Promise<void> {
  if (!isPricingRoute(chainConfig, tokenId, otherId)) return;

  const pools = (await context.TokenWhitelistPools.get(tokenId))?.pools ?? [];

  const isListed = pools.includes(poolId);
  const shouldList = otherLocked
    .times(otherDerivedETH)
    .gte(chainConfig.minimumNativeLocked.times(LISTING_SHARE));
  if (isListed === shouldList) return;

  context.TokenWhitelistPools.set({
    id: tokenId,
    pools: shouldList
      ? [...pools, poolId]
      : pools.filter((id) => id !== poolId),
  });
}

/**
 * Lists or unlists a pool as a pricing route for its tokens (see
 * TokenWhitelistPools in the schema). Call it whenever the pool's TVL changes.
 *
 * Creating a pool is nearly free, so listing every pool let anyone grow a list
 * without limit: ~74k spam USDC/DRV pools on Optimism (Nov 2026) made each new
 * pool rewrite a 5 MB array, and crashed the indexer. Those pools held dust, or
 * funds that were pulled out again straight away. A list that only holds pools
 * with real liquidity right now costs real, parked capital to grow.
 */
export async function syncWhitelistPools(
  context: EvmOnEventContext,
  chainConfig: ChainConfig,
  pool: {
    id: string;
    token0: string;
    token1: string;
    totalValueLockedToken0: BigDecimal;
    totalValueLockedToken1: BigDecimal;
  },
  token0DerivedETH: BigDecimal,
  token1DerivedETH: BigDecimal
): Promise<void> {
  await Promise.all([
    syncRoute(
      context,
      chainConfig,
      pool.id,
      pool.token0,
      pool.token1,
      pool.totalValueLockedToken1,
      token1DerivedETH
    ),
    syncRoute(
      context,
      chainConfig,
      pool.id,
      pool.token1,
      pool.token0,
      pool.totalValueLockedToken0,
      token0DerivedETH
    ),
  ]);
}

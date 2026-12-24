import { Market, MarketParams } from "@morpho-org/blue-sdk";
import {
  type Address,
  type Hex,
  type PublicClient,
  parseAbi,
  zeroAddress,
} from "viem";
import { blueAbi } from "../../../packages/sdk/src/blue.ts";
import type { Deployment } from "./market";
import { networks } from "../../../packages/sdk/src/chain.ts";

export const BLUE_RATE_CACHE_MS = 60_000;
export const BLUE_RATE_MAX_AGE_MS = 5 * 60_000;
export type BlueSupplyRate = {
  apr: number;
  source: "api" | "rpc";
  chainId: number;
  marketId: string;
  blockNumber: string;
  timestamp: number;
  observedAt: number;
};
const stateAbi = parseAbi([
  "function market(bytes32 id) view returns (uint128 totalSupplyAssets,uint128 totalSupplyShares,uint128 totalBorrowAssets,uint128 totalBorrowShares,uint128 lastUpdate,uint128 fee)",
]);
const irmAbi = parseAbi([
  "struct MarketParams {address loanToken;address collateralToken;address oracle;address irm;uint256 lltv;}",
  "struct MarketState {uint128 totalSupplyAssets;uint128 totalSupplyShares;uint128 totalBorrowAssets;uint128 totalBorrowShares;uint128 lastUpdate;uint128 fee;}",
  "function borrowRateView(MarketParams params,MarketState state) view returns(uint256)",
  "function rateAtTarget(bytes32 id) view returns(int256)",
]);
type Profile = Pick<
  Deployment,
  "chainId" | "canonicalChainId" | "network" | "loanToken" | "wrappedCollateral"
>;
type BlueMarketProfile = Omit<Profile, "wrappedCollateral"> &
  Partial<Pick<Profile, "wrappedCollateral">>;
function checkParams(
  params: MarketParams,
  marketId: string,
  profile: BlueMarketProfile,
) {
  if (
    params.id.toLowerCase() !== marketId.toLowerCase() ||
    params.loanToken.toLowerCase() !== profile.loanToken.toLowerCase() ||
    (profile.wrappedCollateral &&
      params.collateralToken.toLowerCase() !==
        profile.wrappedCollateral.toLowerCase())
  )
    throw new Error("Blue benchmark market mismatch");
}
function fresh(timestamp: number, now: number) {
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp * 1000 > now + 60_000 ||
    now - timestamp * 1000 > BLUE_RATE_MAX_AGE_MS
  )
    throw new Error("Blue benchmark stale");
}
function apr(market: Market, timestamp: bigint) {
  // The SDK compounds its annual rate with expm1; invert it for simple APR.
  const value = Math.log1p(market.getSupplyApy(timestamp)) * 100;
  if (!Number.isFinite(value) || value < 0)
    throw new Error("Invalid Blue supply APR");
  return value;
}

/** API primary uses current indexed params/state, not a trailing APR average.
 * Follow Morpho's documented SDK recipe: indexed totals/rate are already accrued.
 * https://docs.morpho.org/developers/blue/tutorials/get-data/#fetch-native-apy-from-the-read-api
 */
export async function readApiSupplyRate(
  profile: Profile,
  marketId: string,
  signal: AbortSignal,
  now = Date.now(),
): Promise<BlueSupplyRate> {
  const selector = `${profile.canonicalChainId}:${marketId.toLowerCase()}`;
  const get = async (path: string) => {
    const response = await fetch(`https://api.morpho.org/v0${path}`, {
      signal,
    });
    if (!response.ok) throw new Error("Blue rate API unavailable");
    return (await response.json()).data;
  };
  const [root, state] = await Promise.all([
    get(`/blue/markets/${selector}`),
    get(`/blue/markets/${selector}/state`),
  ]);
  if (
    root.chain_id !== profile.canonicalChainId ||
    state.chain_id !== profile.canonicalChainId ||
    root.market_id?.toLowerCase() !== marketId.toLowerCase() ||
    state.market_id?.toLowerCase() !== marketId.toLowerCase()
  )
    throw new Error("Blue benchmark identity mismatch");
  const params = new MarketParams({
    loanToken: root.loan_token,
    collateralToken: root.collateral_token,
    oracle: root.oracle_address,
    irm: root.irm_address,
    lltv: BigInt(root.lltv_wad),
  });
  checkParams(params, marketId, profile);
  const block = await get(
    `/blocks/${profile.canonicalChainId}:${state.last_indexed_block}/timestamp`,
  );
  if (
    block.chain_id !== profile.canonicalChainId ||
    String(block.block_number) !== String(state.last_indexed_block)
  )
    throw new Error("Blue benchmark block mismatch");
  fresh(block.timestamp, now);
  // Without API provenance, an old RPC-fallback state must not masquerade as current.
  fresh(state.last_accrual_timestamp, now);
  const market = new Market({
    params,
    totalSupplyAssets: BigInt(state.total_supply_assets),
    totalSupplyShares: BigInt(state.total_supply_shares),
    totalBorrowAssets: BigInt(state.total_borrow_assets),
    totalBorrowShares: BigInt(state.total_borrow_shares),
    lastUpdate: BigInt(state.last_accrual_timestamp),
    fee: BigInt(state.fee_wad),
    rateAtTarget:
      state.rate_at_target_per_second_wad == null
        ? undefined
        : BigInt(state.rate_at_target_per_second_wad),
  });
  return {
    apr: apr(market, market.lastUpdate),
    source: "api",
    chainId: profile.canonicalChainId,
    marketId,
    blockNumber: String(state.last_indexed_block),
    timestamp: block.timestamp,
    observedAt: now,
  };
}

/** Every RPC read is pinned to one block. Check the IRM's interval-average
 * rate against the official SDK, accrue once, then quote end-of-interval APR.
 */
export async function readRpcSupplyRate(
  profile: Profile,
  marketId: string,
  client: PublicClient,
  now = Date.now(),
): Promise<BlueSupplyRate> {
  const { market, blockNumber, timestamp } = await readAccruedBlueMarket(
    profile,
    marketId,
    client,
    now,
  );
  return {
    apr: blueSupplyApr(market),
    source: "rpc",
    chainId: profile.chainId,
    marketId,
    blockNumber: blockNumber.toString(),
    timestamp: Number(timestamp),
    observedAt: now,
  };
}

export function blueSupplyApr(market: Market) {
  return apr(market, market.lastUpdate);
}

export async function readAccruedBlueMarket(
  profile: BlueMarketProfile,
  marketId: string,
  client: PublicClient,
  now = Date.now(),
) {
  if ((await client.getChainId()) !== profile.chainId)
    throw new Error("Blue benchmark chain mismatch");
  const block = await client.getBlock();
  if (block.number === null)
    throw new Error("Blue benchmark block unavailable");
  if (![31337, 31338].includes(profile.chainId))
    fresh(Number(block.timestamp), now);
  const blue = networks[profile.network].blue as Address;
  const id = marketId as Hex;
  const [rawParams, raw] = await Promise.all([
    client.readContract({
      address: blue,
      abi: blueAbi,
      functionName: "idToMarketParams",
      args: [id],
      blockNumber: block.number,
    }),
    client.readContract({
      address: blue,
      abi: stateAbi,
      functionName: "market",
      args: [id],
      blockNumber: block.number,
    }),
  ]);
  const params = new MarketParams(rawParams);
  checkParams(params, marketId, profile);
  const state = {
    totalSupplyAssets: raw[0],
    totalSupplyShares: raw[1],
    totalBorrowAssets: raw[2],
    totalBorrowShares: raw[3],
    lastUpdate: raw[4],
    fee: raw[5],
  };
  const [borrowRate, rateAtTarget] =
    params.irm === zeroAddress
      ? [0n, undefined]
      : await Promise.all([
          client.readContract({
            address: params.irm,
            abi: irmAbi,
            functionName: "borrowRateView",
            args: [rawParams, state],
            blockNumber: block.number,
          }),
          client.readContract({
            address: params.irm,
            abi: irmAbi,
            functionName: "rateAtTarget",
            args: [id],
            blockNumber: block.number,
          }),
        ]);
  const market = new Market({ params, ...state, rateAtTarget });
  if (market.getAvgBorrowRate(block.timestamp) !== borrowRate)
    throw new Error("Unsupported or inconsistent Blue IRM");
  return {
    blue,
    market: market.accrueInterest(block.timestamp),
    blockNumber: block.number,
    timestamp: block.timestamp,
  };
}

export async function readBlueSupplyRate(
  profile: Profile,
  marketId: string,
  signal: AbortSignal,
  client: PublicClient | undefined,
  now = Date.now(),
) {
  try {
    return await readApiSupplyRate(
      profile,
      marketId,
      AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      now,
    );
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (!client) throw error;
    return readRpcSupplyRate(profile, marketId, client, now);
  }
}

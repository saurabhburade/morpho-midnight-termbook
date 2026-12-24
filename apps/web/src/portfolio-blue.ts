import { type Address, type Hex, type PublicClient, zeroAddress } from "viem";
import { blueAbi, blueFactoryAbi } from "../../../packages/sdk/src/blue.ts";
import { blueSupplyApr, readAccruedBlueMarket } from "./blue-supply-rate";
import { configuredToken } from "./market-catalog";
import { type Deployment, type QuoteRow, request, short } from "./market";

type BlueSource = {
  profile: Pick<
    Deployment,
    | "chainId"
    | "canonicalChainId"
    | "network"
    | "loanToken"
    | "loanSymbol"
    | "loanDecimals"
  >;
  factory: Address;
  salt: Hex;
  marketId: Hex;
};

export type BlueSupplyPosition = {
  marketId: Hex;
  profile: BlueSource["profile"] &
    Pick<Deployment, "wrappedCollateral" | "collateralSymbol">;
  assets: bigint;
  apr: number;
  fundedCallbacks: Address[];
};

async function readBlueSupplyPosition(
  wallet: Address,
  sources: BlueSource[],
  client: PublicClient,
): Promise<BlueSupplyPosition | null> {
  const { profile, marketId } = sources[0];
  const { blue, market, blockNumber } = await readAccruedBlueMarket(
    profile,
    marketId,
    client,
  );
  const callbacks = await Promise.all(
    sources.map(({ factory, salt }) =>
      client.readContract({
        address: factory,
        abi: blueFactoryAbi,
        functionName: "callbackOf",
        args: [wallet, salt],
        blockNumber,
      }),
    ),
  );
  const balances = await Promise.all(
    [...new Set(callbacks)]
      .filter((callback) => callback !== zeroAddress)
      .map(async (callback) => {
        const [shares] = await client.readContract({
          address: blue,
          abi: blueAbi,
          functionName: "position",
          args: [marketId, callback],
          blockNumber,
        });
        return { callback, assets: market.toSupplyAssets(shares) };
      }),
  );
  const assets = balances.reduce((sum, balance) => sum + balance.assets, 0n);
  if (!assets) return null;

  const wrappedCollateral = market.params.collateralToken;
  const collateral = configuredToken(
    profile.canonicalChainId,
    wrappedCollateral,
  );
  return {
    marketId,
    profile: {
      ...profile,
      wrappedCollateral,
      collateralSymbol: collateral?.symbol ?? short(wrappedCollateral),
    },
    assets,
    apr: blueSupplyApr(market),
    fundedCallbacks: balances
      .filter((balance) => balance.assets > 0n)
      .map(({ callback }) => callback),
  };
}

export function quoteFundingApr(
  quote: QuoteRow,
  positions: BlueSupplyPosition[],
) {
  if (
    !quote.buy ||
    quote.fundingSource !== "blue" ||
    ["cancelled", "expired", "exhausted"].includes(quote.status) ||
    BigInt(quote.remaining) <= 0n
  )
    return null;
  const market = quote.blueMarketId?.toLowerCase();
  const callback = quote.fundingCallback?.toLowerCase();
  return (
    positions.find(
      (position) =>
        position.marketId.toLowerCase() === market &&
        position.fundedCallbacks.some(
          (funded) => funded.toLowerCase() === callback,
        ),
    )?.apr ?? null
  );
}

export async function readPortfolioBlueSupply(
  chainId: number,
  wallet: Address,
  client: PublicClient | undefined,
  signal: AbortSignal,
) {
  const { chainId: sourceChain, sources } = await request<{
    chainId: number;
    sources: BlueSource[];
  }>(
    `/blue-funding-sources?${new URLSearchParams({ chainId: String(chainId), wallet })}`,
    { signal },
  );
  if (
    sourceChain !== chainId ||
    sources.some(({ profile }) => profile.chainId !== chainId)
  )
    throw new Error("Blue funding chain mismatch");
  if (!sources.length) return { positions: [], unavailable: false };
  if (!client) throw new Error("Blue funding RPC unavailable");

  const byMarket = new Map<string, BlueSource[]>();
  for (const source of sources) {
    const key = source.marketId.toLowerCase();
    const rows = byMarket.get(key);
    if (rows) rows.push(source);
    else byMarket.set(key, [source]);
  }
  const results = await Promise.allSettled(
    [...byMarket.values()].map((rows) =>
      readBlueSupplyPosition(wallet, rows, client),
    ),
  );
  signal.throwIfAborted();
  return {
    positions: results.flatMap((result) =>
      result.status === "fulfilled" && result.value ? [result.value] : [],
    ),
    unavailable: results.some((result) => result.status === "rejected"),
  };
}

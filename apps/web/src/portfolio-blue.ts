import { type Address, type Hex, type PublicClient, zeroAddress } from "viem";
import { canTrade } from "./base-trading";
import { blueAbi, blueFactoryAbi } from "../../../packages/sdk/src/blue.ts";
import { blueSupplyApr, readAccruedBlueMarket } from "./blue-supply-rate";
import { configuredToken } from "./market-catalog";
import { type Deployment, type QuoteRow, request, short } from "./market";

export type BlueFundingQuote = Pick<
  Deployment,
  "product" | "tradingMarketId" | "collateralSymbol"
> &
  Pick<QuoteRow, "id" | "tenor">;

export type BlueSource = {
  quotes?: BlueFundingQuote[];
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
  deposits: BlueSupplyDeposit[];
};

export type BlueSupplyDeposit = Pick<
  BlueSource,
  "salt" | "factory" | "quotes"
> & {
  callback: Address;
  shares: bigint;
  assets: bigint;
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
    sources.map(async ({ factory, salt, quotes }) => ({
      quotes,
      factory,
      salt,
      callback: await client.readContract({
        address: factory,
        abi: blueFactoryAbi,
        functionName: "callbackOf",
        args: [wallet, salt],
        blockNumber,
      }),
    })),
  );
  const byCallback = Map.groupBy(callbacks, ({ callback }) =>
    callback.toLowerCase(),
  );
  byCallback.delete(zeroAddress);
  const balances = await Promise.all(
    Array.from(byCallback.values(), async (entries) => {
      const [deposit] = entries;
      const quotes = entries.flatMap((entry) => entry.quotes ?? []);
      const [shares] = await client.readContract({
        address: blue,
        abi: blueAbi,
        functionName: "position",
        args: [marketId, deposit.callback],
        blockNumber,
      });
      return {
        ...deposit,
        quotes,
        shares,
        assets: market.toSupplyAssets(shares),
      };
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
    deposits: balances.filter((balance) => balance.assets > 0n),
  };
}

function usesDeposit(marketId: Hex, callback: Address, quote: QuoteRow) {
  return (
    quote.buy &&
    quote.fundingSource === "blue" &&
    marketId.toLowerCase() === quote.blueMarketId?.toLowerCase() &&
    callback.toLowerCase() === quote.fundingCallback?.toLowerCase()
  );
}

function isOpen(quote: QuoteRow) {
  return (
    !["cancelled", "expired", "exhausted"].includes(quote.status) &&
    BigInt(quote.remaining) > 0n
  );
}

// One withdrawable balance per callback. Quote budgets can share that balance.
export function blueDepositRows(
  position: BlueSupplyPosition,
  groups: { profile: Deployment; quotes?: QuoteRow[] }[],
) {
  const scoped = groups.filter(
    ({ profile }) => profile.chainId === position.profile.chainId,
  );
  const withdrawalProfile = scoped.find(
    ({ profile }) =>
      profile.tradingMarketId.toLowerCase() ===
        position.marketId.toLowerCase() && canTrade(profile),
  )?.profile;
  return position.deposits.map((deposit) => {
    const quotes = new Map(
      (deposit.quotes ?? []).map((quote) => [quote.id.toLowerCase(), quote]),
    );
    let inUse = false;
    for (const { profile, quotes: rows } of scoped) {
      for (const quote of rows ?? []) {
        if (
          !usesDeposit(position.marketId, deposit.callback, quote) &&
          !quotes.has(quote.id.toLowerCase())
        )
          continue;
        if (isOpen(quote)) inUse = true;
        quotes.set(quote.id.toLowerCase(), {
          id: quote.id,
          product: profile.product,
          tradingMarketId: profile.tradingMarketId,
          collateralSymbol: profile.collateralSymbol,
          tenor: quote.tenor,
        });
      }
    }
    return {
      deposit,
      quotes: Array.from(quotes.values()),
      withdrawalProfile: inUse ? undefined : withdrawalProfile,
    };
  });
}

export function quoteFundingApr(
  quote: QuoteRow,
  positions: BlueSupplyPosition[],
) {
  if (!isOpen(quote)) return null;
  return (
    positions.find((position) =>
      position.deposits.some(({ callback }) =>
        usesDeposit(position.marketId, callback, quote),
      ),
    )?.apr ?? null
  );
}

export async function readPortfolioBlueSupply(
  chainId: number,
  wallet: Address,
  client: PublicClient | undefined,
  signal: AbortSignal,
  onSources?: (sources: BlueSource[]) => void,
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

  signal.throwIfAborted();
  onSources?.(sources);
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

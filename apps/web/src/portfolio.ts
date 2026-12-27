import { ORACLE_PRICE_SCALE } from "../../../packages/sdk/src/chain.ts";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { formatUnits, parseUnits } from "viem";
import type { Holding } from "./account-view";
import type { Book, Deployment, QuoteRow } from "./market";
import type { BlueSupplyPosition } from "./portfolio-blue";
import { borrowHealthFactor, borrowLltv } from "./borrow-health";

type Balance = { amount: bigint; symbol: string; decimals: number };
export function portfolioTotals(
  groups: { profile: Deployment; positions: Holding[]; book: Book | null }[],
) {
  const collateral = new Map<string, Balance>();
  const debt = new Map<string, Balance>();
  const credit = new Map<string, Balance>();
  const healths: (number | null)[] = [];
  const add = (
    totals: Map<string, Balance>,
    token: string,
    symbol: string,
    decimals: number,
    amount: bigint,
  ) => {
    if (amount === 0n) return;
    const key = token.toLowerCase();
    totals.set(key, {
      symbol,
      decimals,
      amount: (totals.get(key)?.amount ?? 0n) + amount,
    });
  };
  for (const { profile: p, positions, book } of groups) {
    for (const position of positions) {
      add(
        collateral,
        p.wrappedCollateral,
        p.collateralSymbol,
        p.collateralDecimals,
        position.collateral,
      );
      add(debt, p.loanToken, p.loanSymbol, p.loanDecimals, position.debt);
      add(credit, p.loanToken, p.loanSymbol, p.loanDecimals, position.credit);
      if (position.debt > 0n)
        healths.push(
          borrowHealthFactor(position.debt, position.collateral, book),
        );
    }
  }
  return {
    collateral: [...collateral.values()],
    debt: [...debt.values()],
    credit: [...credit.values()],
    health:
      healths.length && healths.every((h) => h !== null)
        ? Math.min(...(healths as number[]))
        : null,
  };
}

export type PositionSort = "maturity" | "opened";
export function portfolioPositions(
  groups: { profile: Deployment; positions: Holding[] }[],
  sort: PositionSort = "maturity",
) {
  const positions = new Map<
    string,
    { key: string; profile: Deployment; position: Holding }
  >();
  for (const { profile, positions: rows } of [...groups].sort((a, b) =>
    a.profile.id.localeCompare(b.profile.id),
  )) {
    for (const position of rows) {
      if (
        ![
          position.debt,
          position.credit,
          position.collateral,
          position.redeemable,
        ].some((value) => value > 0n)
      )
        continue;
      const key =
        `${profile.chainId}/${profile.core}/${position.id}`.toLowerCase();
      const existing = positions.get(key);
      if (!existing)
        positions.set(key, { key, profile, position: { ...position } });
      else if (
        position.openedAt &&
        (!existing.position.openedAt ||
          position.openedAt < existing.position.openedAt)
      )
        existing.position.openedAt = position.openedAt;
    }
  }
  const validDate = (value: number | undefined | null): value is number =>
    value !== undefined &&
    value !== null &&
    Number.isSafeInteger(value) &&
    value > 0;
  return [...positions.values()].sort((a, b) => {
    const left = sort === "opened" ? a.position.openedAt : a.position.maturity;
    const right = sort === "opened" ? b.position.openedAt : b.position.maturity;
    if (validDate(left) !== validDate(right)) return validDate(left) ? -1 : 1;
    if (validDate(left) && validDate(right) && left !== right)
      return sort === "opened" ? right - left : left - right;
    return a.key.localeCompare(b.key);
  });
}

export type AssetFilters = {
  loan: string | readonly string[];
  collateral: string | readonly string[];
};
export function matchesAssets(
  profile: Pick<Deployment, "chainId" | "loanToken" | "wrappedCollateral">,
  filters: AssetFilters,
) {
  const matches = (selection: string | readonly string[], address: string) => {
    const values =
      typeof selection === "string"
        ? selection
          ? [selection]
          : []
        : selection;
    return (
      !values.length ||
      values.some(
        (value) =>
          value.toLowerCase() === address.toLowerCase() ||
          value.toLowerCase() === `${profile.chainId}:${address.toLowerCase()}`,
      )
    );
  };
  return (
    matches(filters.loan, profile.loanToken) &&
    matches(filters.collateral, profile.wrappedCollateral)
  );
}
export type AssetOption = {
  key: string;
  address: string;
  symbol: string;
  sourceChainId: number;
  network: string;
};
export function portfolioAssetOptions(
  groups: { profile: Deployment; positions: Holding[]; quotes: QuoteRow[] }[],
  side: "loan" | "collateral",
  bluePositions: BlueSupplyPosition[] = [],
) {
  const assets = new Map<string, AssetOption>();
  const profiles = groups
    .filter(
      ({ positions, quotes }) =>
        quotes.length ||
        positions.some((p) =>
          [p.debt, p.credit, p.collateral, p.redeemable].some((v) => v > 0n),
        ),
    )
    .map(({ profile }) => profile);
  for (const profile of [
    ...profiles,
    ...bluePositions.map(({ profile }) => profile),
  ]) {
    const address = (
      side === "loan" ? profile.loanToken : profile.wrappedCollateral
    ).toLowerCase();
    const key = `${profile.chainId}:${address}`;
    assets.set(key, {
      key,
      address,
      symbol: side === "loan" ? profile.loanSymbol : profile.collateralSymbol,
      sourceChainId: profile.canonicalChainId,
      network: profile.network === "base" ? "Base" : "Ethereum",
    });
  }
  return [...assets.values()].sort(
    (a, b) => a.symbol.localeCompare(b.symbol) || a.key.localeCompare(b.key),
  );
}
export type QuoteSort = "created" | "expiry" | "tenor";
// Exhausted revolving bids can reopen when principal is redeemed.
export function isClosedQuote(quote: Pick<QuoteRow, "status" | "revolving">) {
  return (
    quote.status === "cancelled" ||
    quote.status === "expired" ||
    (quote.status === "exhausted" && !quote.revolving)
  );
}

export function portfolioQuotes(
  groups: { profile: Deployment; quotes: QuoteRow[] }[],
  filters: AssetFilters,
  sort: QuoteSort = "created",
) {
  const quotes = new Map<
    string,
    { key: string; profile: Deployment; quote: QuoteRow }
  >();
  for (const { profile, quotes: rows } of groups) {
    if (!matchesAssets(profile, filters)) continue;
    for (const quote of rows) {
      const key =
        `${profile.chainId}/${profile.product}/${quote.id}`.toLowerCase();
      if (!quotes.has(key)) quotes.set(key, { key, profile, quote });
    }
  }
  return [...quotes.values()].sort((a, b) => {
    const left =
      sort === "created"
        ? BigInt(a.quote.receivedAt ?? 0)
        : sort === "expiry"
          ? BigInt(a.quote.expiry)
          : BigInt(a.quote.tenor);
    const right =
      sort === "created"
        ? BigInt(b.quote.receivedAt ?? 0)
        : sort === "expiry"
          ? BigInt(b.quote.expiry)
          : BigInt(b.quote.tenor);
    if (sort === "created" && (left === 0n || right === 0n) && left !== right)
      return left === 0n ? 1 : -1;
    return left === right
      ? a.key.localeCompare(b.key)
      : (left < right ? -1 : 1) * (sort === "created" ? -1 : 1);
  });
}

export type UsdPrice = { usd: number; decimals: number; expiresAt?: number };
export function usdAmount(
  amount: bigint,
  decimals: number,
  price: UsdPrice | undefined,
): number | null {
  if (amount === 0n) return 0;
  if (
    !price ||
    (price.expiresAt !== undefined && Date.now() > price.expiresAt) ||
    price.decimals !== decimals ||
    !Number.isFinite(price.usd) ||
    price.usd <= 0
  )
    return null;
  const priceWad = parseUnits(
    price.usd.toLocaleString("en-US", {
      useGrouping: false,
      maximumFractionDigits: 18,
    }),
    18,
  );
  const value = Number(
    formatUnits((amount * priceWad) / 10n ** BigInt(decimals), 18),
  );
  return Number.isFinite(value) ? value : null;
}
export function portfolioUsd(
  rows: ReturnType<typeof portfolioPositions>,
  prices: Map<string, UsdPrice>,
  bluePositions: BlueSupplyPosition[] = [],
) {
  const totals: Record<"collateral" | "debt" | "lent", number | null> = {
    collateral: 0,
    debt: 0,
    lent: 0,
  };
  for (const { profile, position } of rows) {
    const loanPrice = prices.get(profile.loanToken.toLowerCase());
    const lentPrincipal =
      position.credit === 0n
        ? 0n
        : position.side === "lend"
          ? position.principal
          : null;
    const values = {
      collateral: usdAmount(
        position.collateral,
        profile.collateralDecimals,
        prices.get(profile.wrappedCollateral.toLowerCase()),
      ),
      debt: usdAmount(position.debt, profile.loanDecimals, loanPrice),
      lent:
        lentPrincipal == null
          ? null
          : usdAmount(lentPrincipal, profile.loanDecimals, loanPrice),
    };
    for (const kind of ["collateral", "debt", "lent"] as const) {
      const value = values[kind];
      totals[kind] =
        value === null || totals[kind] === null ? null : totals[kind] + value;
    }
  }
  for (const { profile, assets } of bluePositions) {
    const value = usdAmount(
      assets,
      profile.loanDecimals,
      prices.get(profile.loanToken.toLowerCase()),
    );
    totals.lent =
      value === null || totals.lent === null ? null : totals.lent + value;
  }
  return totals;
}
export function usdLabel(value: number | null) {
  return value === null
    ? "0.00"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }).format(value);
}

export function cumulativeHealth(
  groups: { profile: Deployment; positions: Holding[]; book: Book | null }[],
  prices: Map<string, UsdPrice>,
): number | null {
  let capacity = 0;
  let debt = 0;
  for (const { profile, position } of portfolioPositions(groups)) {
    if (position.debt <= 0n) continue;
    const book = groups.find((g) => g.profile.id === profile.id)?.book;
    const pricing = book?.collateralPricing;
    if (!pricing || book?.snapshot.stale) return null;
    const lltv = borrowLltv(pricing);
    const oracle = BigInt(pricing.price);
    if (lltv <= 0n || oracle <= 0n) return null;
    const maxDebt =
      (((position.collateral * oracle) / ORACLE_PRICE_SCALE) * lltv) / WAD;
    const price = prices.get(profile.loanToken.toLowerCase());
    const debtUsd = usdAmount(position.debt, profile.loanDecimals, price);
    const capacityUsd = usdAmount(maxDebt, profile.loanDecimals, price);
    if (debtUsd === null || capacityUsd === null) return null;
    debt += debtUsd;
    capacity += capacityUsd;
  }
  return debt > 0 && Number.isFinite(capacity / debt) ? capacity / debt : null;
}
export function openQuoteCounts(
  groups: { profile: Deployment; quotes: QuoteRow[] }[],
) {
  let lend = 0;
  let borrow = 0;
  for (const { quote } of portfolioQuotes(groups, {
    loan: [],
    collateral: [],
  })) {
    if (
      ["cancelled", "expired", "exhausted"].includes(quote.status) ||
      BigInt(quote.remaining) <= 0n
    )
      continue;
    if (quote.buy) lend++;
    else borrow++;
  }
  return { lend, borrow, total: lend + borrow };
}

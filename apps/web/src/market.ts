import { type Address, type Hex, formatUnits, parseUnits } from "viem";
import { json } from "../../../packages/sdk/src/quote.ts";

export const DAY = 86_400;
export type Network = "ethereum" | "base";
export type Funding = "wallet" | "blue" | "collateral" | "escrow";
export type Side = "borrow" | "lend";

export type Deployment = {
  id: string;
  network: Network;
  chainId: number;
  canonicalChainId: number;
  core: Address;
  product: Address;
  template: Hex;
  tenors: number[];
  loanToken: Address;
  loanSymbol: string;
  loanDecimals: number;
  collateralSymbol: string;
  collateralDecimals: number;
  wrappedCollateral: Address;
  wrappedCollateralIndex: number;
};

export type QuoteRow = {
  receivedAt?: string;
  maxAssets?: string;
  maxWeth?: string;
  revolving?: boolean;
  lockCollateral?: boolean;
  id: Hex;
  maker: Address;
  buy: boolean;
  tick: number;
  tenor: number;
  expiry: string;
  status: string;
  unitPrice: string;
  indicatedAprWad: string | null;
  remaining: string;
  estimatedUnits: string;
  availableAssets?: string;
  settlementFee: string;
  fundingStatus?: string | null;
  fundingSource: Funding;
  funding: string;
  allowedTaker: Address;
};

export type Book = {
  snapshot: { blockNumber: string; timestamp: string; stale: boolean };
  collateralPricing?: { price: string; lltv: string; blueLltv?: string } | null;
  bids: QuoteRow[];
  asks: QuoteRow[];
};

export type QuoteDraft = Partial<
  Pick<
    QuoteInput,
    | "salt"
    | "buy"
    | "cap"
    | "apr"
    | "hours"
    | "funding"
    | "blueMarket"
    | "maxWeth"
    | "lockCollateral"
  >
>;

export type QuoteInput = {
  salt: Hex;
  buy: boolean;
  cap: string;
  apr: string;
  tenor: number;
  hours: number;
  funding: "wallet" | "blue";
  blueMarket: string;
  collateralPerUnitWad: bigint;
  maxWeth: string;
  lockCollateral?: boolean;
};

const shortNumber = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const moneyNumber = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const compactNumber = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});
const bookNumber = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 7,
});
const calendar = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const calendarWithTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
  timeZoneName: "short",
});

export const short = (value: string) =>
  `${value.slice(0, 6)}…${value.slice(-4)}`;
export const networkName = (name: Network) =>
  name === "base" ? "Base" : "Ethereum";
export const apr = (q: QuoteRow) =>
  q.indicatedAprWad === null
    ? null
    : Number(formatUnits(BigInt(q.indicatedAprWad), 16));
export const aprLabel = (q: QuoteRow) => apr(q)?.toFixed(2) ?? "0.00";
export const fillable = (q: QuoteRow) =>
  q.status === "active" || q.status === "partially filled";
export const display = (
  raw: bigint | string,
  decimals: number,
  precise = false,
) =>
  (precise ? moneyNumber : shortNumber).format(
    Number(formatUnits(BigInt(raw), decimals)),
  );
export const compact = (amount: number) => compactNumber.format(amount);
export function bookValue(value: bigint, decimals: number, fixed = false) {
  const exact = formatUnits(value, decimals);
  const amount = Number(exact);
  if (!fixed && amount < 1000 && exact.length <= 10) return exact;
  const label = (fixed ? moneyNumber : bookNumber).format(amount);
  if (label.length <= 10 && (value === 0n || label !== "0.00")) return label;
  const compactLabel = compactNumber.format(amount);
  return amount >= 1 && compactLabel.length <= 10
    ? compactLabel
    : amount.toExponential(3);
}
export const capacity = (q: QuoteRow) => {
  if (q.availableAssets !== undefined) return BigInt(q.availableAssets);
  const funding = BigInt(q.funding);
  const remaining = BigInt(q.remaining);
  return q.buy && remaining > funding ? funding : remaining;
};
export function rollingMaturity(tenor: number) {
  return `${tenor / DAY} ${tenor === DAY ? "day" : "days"} after each fill`;
}

export function maturityDate(seconds: number, includeTime = false) {
  return Math.abs(seconds * 1000) > 8.64e15
    ? "Unavailable"
    : (includeTime ? calendarWithTime : calendar).format(
        new Date(seconds * 1000),
      );
}

export function expiresIn(expiry: string, reference: number) {
  const delta = Number(expiry) - reference;
  if (delta <= 0) return "Expired";
  const hours = Math.floor(delta / 3600);
  const minutes = Math.floor((delta % 3600) / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  return hours
    ? `${hours}h ${minutes.toString().padStart(2, "0")}m`
    : `${Math.max(1, minutes)}m`;
}

export function amount(value: string, decimals: number): bigint {
  const normalized = value.replaceAll(",", "");
  if (
    !/^\d+(\.\d+)?$/.test(normalized) ||
    (normalized.split(".")[1]?.length ?? 0) > decimals
  )
    return 0n;
  return parseUnits(normalized, decimals);
}

export function quoteExpiryHours(buy: boolean, hours: number): number {
  return buy ? hours : 24;
}

export function validQuoteExpiry(hours: number): boolean {
  return (
    hours > 0 &&
    Number.isSafeInteger(hours) &&
    Number.isSafeInteger(hours * 3600)
  );
}

export function uid(): Hex {
  return `0x${Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function request<T>(
  path: string,
  options?: { body?: unknown; signal?: AbortSignal },
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    signal: options?.signal,
    ...(options?.body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: json(options.body),
        }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error ?? "Quote book is unavailable.");
  }
  return (await response.json()) as T;
}

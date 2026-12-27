import { zeroAddress } from "viem";
import { APR_FLAG, DAY, MAX_TICK, WAD, usesExactApr } from "./quote.ts";

function halfDown(value: bigint, divisor: bigint) {
  return (value + (divisor - 1n) / 2n) / divisor;
}

// Integer port of the verified Midnight TickLib. BigInt division truncates towards zero, like Solidity.
function wExp(value: bigint): bigint {
  if (value < 0n) return (WAD * WAD) / wExp(-value);
  const ln2 = 693147180559945309n;
  const power = (value + 322611214989459870n) / ln2;
  const remainder = value - power * ln2;
  const squared = (remainder * remainder) / (2n * WAD);
  const cubed = (remainder * squared) / (3n * WAD);
  return (WAD + remainder + squared + cubed) << power;
}

export function tickPrice(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < 0 || tick > MAX_TICK)
    throw new Error("Tick out of range");
  const exponential = wExp(4987541511039073n * (3372n - BigInt(tick)));
  const step = 100_000_000_000n;
  return halfDown(halfDown(WAD * WAD, WAD + exponential), step) * step;
}

export function ceilDiv(num: bigint, den: bigint) {
  if (num < 0n || den <= 0n)
    throw new Error(
      "ceilDiv requires nonnegative numerator and positive denominator",
    );
  return (num + den - 1n) / den;
}

const YEAR_BPS = 365n * DAY * 10_000n;
export function limitPriceCode(
  chainId: number,
  apr: bigint,
  tenor: number,
  spacing: number,
  buy: boolean,
  supportsExactApr = false,
) {
  if (!usesExactApr(chainId, supportsExactApr))
    return proposedTick(apr, tenor, spacing, buy ? "up" : "down");
  const bps = apr / 10n ** 14n;
  if (apr < 0n || bps >= BigInt(APR_FLAG) || bps * 10n ** 14n !== apr)
    throw new RangeError("APR must be 0 to 327.67% in basis points");
  return APR_FLAG + Number(bps);
}
function factor(code: number, tenor?: number) {
  if (!tenor || tenor <= 0) throw new RangeError("APR quote requires a tenor");
  return YEAR_BPS + BigInt(code - APR_FLAG) * BigInt(tenor);
}
export function aprUnits(assets: bigint, code: number, tenor: number) {
  return ceilDiv(assets * factor(code, tenor), YEAR_BPS);
}
export function quotePrice(code: number, tenor?: number) {
  return code >= APR_FLAG
    ? (WAD * YEAR_BPS) / factor(code, tenor)
    : tickPrice(code);
}
export function prices(
  buy: boolean,
  tick: number,
  fee: bigint,
  tenor?: number,
) {
  const price = quotePrice(tick, tenor);
  return {
    buyer: buy ? price : price + fee,
    seller: buy ? (price > fee ? price - fee : 0n) : price,
  };
}

export function settle(
  buy: boolean,
  tick: number,
  fee: bigint,
  units: bigint,
  tenor?: number,
) {
  if (tick >= APR_FLAG) {
    const principal = (units * YEAR_BPS) / factor(tick, tenor);
    return { buyerAssets: principal, sellerAssets: principal };
  }
  const p = prices(buy, tick, fee);
  const assets = (price: bigint) =>
    buy ? (units * price) / WAD : ceilDiv(units * price, WAD);
  return { buyerAssets: assets(p.buyer), sellerAssets: assets(p.seller) };
}

export function unitsForCap(assets: bigint, price: bigint, roundUp: boolean) {
  if (assets <= 0n || price <= 0n) return 0n;
  return roundUp ? (assets * WAD) / price : ((assets + 1n) * WAD - 1n) / price;
}

// Smallest units that settle at the requested floor-rounded bid payment (if grid permits it).
export function unitsForBidPayment(assets: bigint, tick: number) {
  const units = ceilDiv(assets * WAD, tickPrice(tick));
  if (settle(true, tick, 0n, units).buyerAssets !== assets)
    throw new Error("Requested bid payment is unreachable");
  return units;
}

export function indicatedApr(price: bigint, tenor: number) {
  return price === 0n
    ? null
    : ((WAD - price) * WAD * (365n * DAY)) / (price * BigInt(tenor));
}

export function proposedTick(
  aprWad: bigint,
  tenor: number,
  spacing: number,
  roundApr: "up" | "down" = "down",
) {
  if (
    aprWad < 0n ||
    !Number.isSafeInteger(tenor) ||
    tenor <= 0 ||
    !Number.isInteger(spacing) ||
    spacing <= 0 ||
    MAX_TICK % spacing !== 0
  ) {
    throw new RangeError("Invalid APR, tenor or tick grid");
  }
  const year = 365n * DAY;
  const numerator = WAD * WAD * year;
  const denominator = WAD * year + aprWad * BigInt(tenor);
  const price = ceilDiv(numerator, denominator);
  let low = 0;
  let high = MAX_TICK / spacing;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    if (tickPrice(mid * spacing) < price) low = mid + 1;
    else high = mid;
  }
  const tick = low * spacing;
  if (roundApr === "down" || tickPrice(tick) * denominator <= numerator)
    return tick;

  // A lower price gives the lender a higher APR. Check the exact target
  // fraction before stepping back so an already-valid tick is preserved.
  const lowerTick = tick - spacing;
  if (lowerTick < 0 || tickPrice(lowerTick) === 0n)
    throw new RangeError("Minimum APR exceeds the available price grid");
  return lowerTick;
}

type Terms = {
  tick?: number;
  maker: string;
  allowedTaker: string;
  unitPrice: bigint;
  settlementFee: bigint;
  estimatedUnits: bigint;
  collateralUnits: bigint;
  remaining: bigint;
  tenor: number;
  buy: boolean;
};
const min = (a: bigint, b: bigint) => (a < b ? a : b);

// Mirror Midnight's bid settlement. The ask cap is denominated in proceeds,
// so a better bid can consume the same principal with fewer debt units.
export function matchUnits(bid: Terms, ask: Terms) {
  const net = bid.unitPrice - bid.settlementFee;
  if (
    !bid.buy ||
    ask.buy ||
    bid.tenor !== ask.tenor ||
    bid.maker === ask.maker ||
    (bid.allowedTaker !== zeroAddress && bid.allowedTaker !== ask.maker) ||
    (ask.allowedTaker !== zeroAddress && ask.allowedTaker !== bid.maker) ||
    (((bid.tick ?? 0) >= APR_FLAG || (ask.tick ?? 0) >= APR_FLAG) &&
      (bid.settlementFee !== 0n || ask.settlementFee !== 0n)) ||
    net <= 0n ||
    net < ask.unitPrice
  )
    return 0n;
  if (bid.tick !== undefined && bid.tick >= APR_FLAG) {
    const limit = min(bid.estimatedUnits, ask.collateralUnits);
    const principal = min(
      ask.remaining,
      settle(true, bid.tick, 0n, limit, bid.tenor).buyerAssets,
    );
    return aprUnits(principal, bid.tick, bid.tenor);
  }
  const cap = unitsForCap(ask.remaining, net, false);
  const units = min(cap, min(bid.estimatedUnits, ask.collateralUnits));
  const proceeds = (units * net) / WAD;
  return ceilDiv(proceeds * WAD, net);
}

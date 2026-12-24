import { zeroAddress } from "viem";
import { DAY, MAX_TICK, WAD } from "./quote.ts";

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

export function prices(buy: boolean, tick: number, fee: bigint) {
  const price = tickPrice(tick);
  return {
    buyer: buy ? price : price + fee,
    seller: buy ? (price > fee ? price - fee : 0n) : price,
  };
}

export function settle(buy: boolean, tick: number, fee: bigint, units: bigint) {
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

export function proposedTick(aprWad: bigint, tenor: number, spacing: number) {
  if (
    aprWad < 0n ||
    tenor <= 0 ||
    !Number.isInteger(spacing) ||
    spacing <= 0 ||
    MAX_TICK % spacing !== 0
  ) {
    throw new Error("Invalid APR, tenor or tick grid");
  }
  const year = 365n * DAY;
  const price = ceilDiv(WAD * WAD * year, WAD * year + aprWad * BigInt(tenor));
  let low = 0;
  let high = MAX_TICK / spacing;
  while (low < high) {
    const mid = low + ((high - low) >> 1);
    if (tickPrice(mid * spacing) < price) low = mid + 1;
    else high = mid;
  }
  return low * spacing;
}

type Terms = {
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
    net <= 0n ||
    net < ask.unitPrice
  )
    return 0n;
  const cap = unitsForCap(ask.remaining, net, false);
  const units = min(cap, min(bid.estimatedUnits, ask.collateralUnits));
  const proceeds = (units * net) / WAD;
  return ceilDiv(proceeds * WAD, net);
}

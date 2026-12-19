import { formatUnits } from "viem";
import { settle } from "../../../packages/sdk/src/math.ts";
import { DAY, type QuoteRow } from "./market";

export function quoteApy(row: QuoteRow): number | null {
  const price = Number(formatUnits(BigInt(row.unitPrice), 18));
  if (price <= 0 || row.tenor <= 0) return null;
  const rate = Math.expm1((Math.log(1 / price) * 365 * DAY) / row.tenor) * 100;
  return Number.isFinite(rate) ? rate : null;
}

// Within a tenor, lower debt prices mean higher APYs. Sort before limiting
// and accumulating so depth follows the displayed APY order on both sides.
// Size is the maker's available USDC principal;
// debt units include interest due at maturity and are not the quote size.
export function bookLevels(rows: QuoteRow[], depth = rows.length) {
  const visible = rows
    .toSorted((a, b) => {
      const aPrice = BigInt(a.unitPrice);
      const bPrice = BigInt(b.unitPrice);
      return aPrice < bPrice ? -1 : aPrice > bPrice ? 1 : 0;
    })
    .slice(0, depth);
  let total = 0n;
  return visible.map((row) => {
    const amounts = settle(
      row.buy,
      row.tick,
      BigInt(row.settlementFee),
      BigInt(row.estimatedUnits),
    );
    const size = row.buy ? amounts.buyerAssets : amounts.sellerAssets;
    total += size;
    return { row, size, total, apy: quoteApy(row) };
  });
}

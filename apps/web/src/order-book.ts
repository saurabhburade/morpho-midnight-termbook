import { formatUnits } from "viem";
import { settle } from "../../../packages/sdk/src/math.ts";
import { groupDepth } from "./book-depth";
import { DAY, type QuoteRow } from "./market";

export function quoteApr(row: QuoteRow): number | null {
  const price = Number(formatUnits(BigInt(row.unitPrice), 18));
  if (price <= 0 || row.tenor <= 0) return null;
  const rate = (((1 / price - 1) * 365 * DAY) / row.tenor) * 100;
  return Number.isFinite(rate) ? rate : null;
}

// Within a tenor, lower debt prices mean higher APRs. Sort before grouping
// so depth follows the displayed APR order on both sides.
// Size is the maker's available USDC principal;
// debt units include interest due at maturity and are not the quote size.
export function bookLevels(rows: QuoteRow[]) {
  const sorted = rows.toSorted((a, b) => {
    const aPrice = BigInt(a.unitPrice);
    const bPrice = BigInt(b.unitPrice);
    return aPrice < bPrice ? -1 : aPrice > bPrice ? 1 : 0;
  });
  const quotes = sorted.map((row) => {
    const amounts = settle(
      row.buy,
      row.tick,
      BigInt(row.settlementFee),
      BigInt(row.estimatedUnits),
    );
    const size = row.buy ? amounts.buyerAssets : amounts.sellerAssets;
    return { row, size, apr: quoteApr(row) };
  });
  return groupDepth(quotes);
}

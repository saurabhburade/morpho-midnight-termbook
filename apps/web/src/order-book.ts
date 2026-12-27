import { formatUnits } from "viem";
import { settle } from "../../../packages/sdk/src/math.ts";
import { groupDepth } from "./book-depth";
import {
  apr,
  type Book,
  DAY,
  fillable,
  type QuoteRow,
  request,
} from "./market";

export function readProductBook(
  deploymentId: string,
  tenor: number,
  signal: AbortSignal,
) {
  return request<Book>(
    `/book?tenor=${tenor}&deployment=${encodeURIComponent(deploymentId)}`,
    { signal },
  );
}

export function fillableBookQuotes(book: Book | null | undefined) {
  const byPrice = (a: QuoteRow, b: QuoteRow) => {
    const aPrice = BigInt(a.unitPrice);
    const bPrice = BigInt(b.unitPrice);
    return aPrice < bPrice ? -1 : aPrice > bPrice ? 1 : 0;
  };
  return {
    bids: (book?.bids ?? []).filter(fillable).sort((a, b) => byPrice(b, a)),
    asks: (book?.asks ?? []).filter(fillable).sort(byPrice),
  };
}

export function bookAprs({
  bids,
  asks,
}: ReturnType<typeof fillableBookQuotes>) {
  const bid = bids.find((quote) => quote.indicatedAprWad !== null);
  const ask = asks.find((quote) => quote.indicatedAprWad !== null);
  const bidApr = bid ? apr(bid) : null;
  const askApr = ask ? apr(ask) : null;
  return {
    bid: bidApr,
    ask: askApr,
    spread: bidApr === null || askApr === null ? null : askApr - bidApr,
  };
}

export function quoteApr(row: QuoteRow): number | null {
  const price = Number(formatUnits(BigInt(row.unitPrice), 18));
  if (price <= 0 || row.tenor <= 0) return null;
  const rate = (((1 / price - 1) * 365 * DAY) / row.tenor) * 100;
  return Number.isFinite(rate) ? rate : null;
}

// Within a tenor, lower debt prices mean higher APRs. Accumulate depth from
// the highest APR before reversing the levels for display.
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
      row.tenor,
    );
    const size = row.buy ? amounts.buyerAssets : amounts.sellerAssets;
    return { row, size, apr: quoteApr(row) };
  });
  return groupDepth(quotes);
}

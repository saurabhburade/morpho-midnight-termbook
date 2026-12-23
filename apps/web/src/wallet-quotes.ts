import type { Address } from "viem";
import { type Book, type Deployment, request } from "./market";

/** All wallet-owned rows from this product's tenor books, preserving quote terms. */
export function walletQuotes(books: Book[], wallet: Address) {
  return [
    ...new Map(
      books
        .flatMap((book) => [...book.bids, ...book.asks])
        .filter((quote) => quote.maker.toLowerCase() === wallet.toLowerCase())
        .map((quote) => [quote.id.toLowerCase(), quote]),
    ).values(),
  ];
}

export async function readWalletQuotes(
  profile: Pick<Deployment, "id" | "tenors">,
  wallet: Address,
  signal: AbortSignal,
  readBook: (
    path: string,
    options: { signal: AbortSignal },
  ) => Promise<Book> = (path, options) => request<Book>(path, options),
) {
  const books = await Promise.all(
    [...new Set(profile.tenors)].map((tenor) =>
      readBook(
        `/book?tenor=${tenor}&deployment=${encodeURIComponent(profile.id)}`,
        { signal },
      ),
    ),
  );
  return walletQuotes(books, wallet);
}

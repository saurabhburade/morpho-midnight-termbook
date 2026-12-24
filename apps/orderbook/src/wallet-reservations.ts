import type { Address, Hex } from "viem";
import type { Quote } from "../../../packages/sdk/src/index.ts";
import {
  allowance,
  balance,
  NO_BLUE_MARKET,
  productConfig,
} from "../../../packages/sdk/src/index.ts";
import type { Book } from "./book.ts";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const tokenOf = (book: Book, buy: boolean) =>
  buy ? book.deployment.market.loanToken : book.deployment.wrapped;
const spenderOf = (book: Book, buy: boolean) =>
  buy ? book.deployment.core : book.product;
const pending = new Map<string, Promise<void>>();

// One process must own all books sharing this funding resource. Different
// spenders share a wallet balance, so spender is deliberately absent here.
export async function withWalletFundingLock<T>(
  book: Book,
  quote: Quote,
  action: () => Promise<T>,
) {
  const key =
    `${book.deployment.chainId}/${tokenOf(book, quote.buy)}/${quote.maker}`.toLowerCase();
  const previous = pending.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  pending.set(key, current);
  await previous;
  try {
    return await action();
  } finally {
    release();
    if (pending.get(key) === current) pending.delete(key);
  }
}

export async function walletReservations(
  book: Book,
  books: readonly Book[],
  wallet: Address,
  buy: boolean,
  snapshot?: Awaited<ReturnType<Book["snapshot"]>>,
  exclude?: Hex,
) {
  const at = snapshot ?? (await book.snapshot());
  if (at.stale) throw new Error("Chain snapshot is stale");
  const token = tokenOf(book, buy);
  const spender = spenderOf(book, buy);
  let reserved = 0n;
  let balanceReserved = 0n;
  const seen = new Set<string>();
  for (const source of books) {
    if (source.deployment.chainId !== book.deployment.chainId) continue;
    for (const {
      id,
      signed: { quote: q },
    } of await source.store.active(at.timestamp)) {
      const key = `${source.product}/${id}`.toLowerCase();
      if (
        seen.has(key) ||
        (exclude && same(id, exclude) && same(source.product, book.product))
      )
        continue;
      seen.add(key);
      if (
        !same(q.maker, wallet) ||
        !same(tokenOf(source, q.buy), token) ||
        q.lockCollateral ||
        q.blueMarketId !== NO_BLUE_MARKET ||
        q.expiry < at.timestamp
      )
        continue;
      const [, , , remaining, cancelled, posted] =
        await book.client.readContract({
          ...productConfig(source.product),
          functionName: "quoteStatus",
          args: [q],
          blockNumber: at.blockNumber,
        });
      if (cancelled || !remaining) continue;
      const amount = q.buy ? remaining : q.maxCollateral - posted;
      balanceReserved += amount;
      if (same(spenderOf(source, q.buy), spender)) reserved += amount;
    }
  }
  const [funds, approved] = await Promise.all([
    balance(book.client, token, wallet, at.blockNumber),
    allowance(book.client, token, wallet, spender, at.blockNumber),
  ]);
  return {
    snapshot: at,
    token,
    spender,
    reserved,
    balanceReserved,
    balance: funds,
    allowance: approved,
    availableToQuote: funds > balanceReserved ? funds - balanceReserved : 0n,
  };
}

import { type Address, type Hex, zeroAddress } from "viem";
import {
  blueFactoryAbi,
  productConfig,
  readBlueMarket,
  type Quote,
} from "../../../packages/sdk/src/index.ts";
import type { Book } from "./book.ts";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function blueBooks(book: Book, books: readonly Book[]) {
  const d = book.deployment;
  return books.filter(
    ({ deployment: other }) =>
      other.chainId === d.chainId &&
      same(other.blue, d.blue) &&
      same(other.blueFactory, d.blueFactory) &&
      same(other.market.loanToken, d.market.loanToken),
  );
}

// Serialize the capacity check and durable publication across products in this
// server. Chain balances stay authoritative; there is no local balance deduction.
const pending = new Map<string, Promise<void>>();
export async function withBlueFundingLock<T>(
  book: Book,
  quote: Quote,
  action: () => Promise<T>,
): Promise<T> {
  const d = book.deployment;
  const key =
    `${d.chainId}/${d.blue}/${d.blueFactory}/${quote.maker}/${quote.salt}`.toLowerCase();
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

export async function blueReservations(
  book: Book,
  books: readonly Book[],
  wallet: Address,
  blueMarketId: Hex,
  salt?: Hex,
  tenor = book.deployment.tenors[0],
  snapshot?: Awaited<ReturnType<Book["snapshot"]>>,
) {
  const at = snapshot ?? (await book.snapshot());
  if (at.stale) throw new Error("Chain snapshot is stale");
  if (!book.deployment.tenors.includes(tenor))
    throw new RangeError("Unsupported tenor");
  await readBlueMarket(
    book.client,
    book.deployment.blue,
    blueMarketId,
    book.deployment.market.loanToken,
    at.blockNumber,
  );
  const sources = blueBooks(book, books);
  const positions = new Map<Hex, bigint>();
  if (salt) positions.set(salt, 0n);
  const seen = new Set<string>();
  for (const source of sources) {
    for (const {
      id,
      signed: { quote },
    } of await source.store.all()) {
      if (
        !quote.buy ||
        !same(quote.maker, wallet) ||
        !same(quote.blueMarketId, blueMarketId) ||
        (salt && !same(quote.salt, salt))
      )
        continue;
      const key = `${source.product}/${id}`.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const reserved = positions.get(quote.salt) ?? 0n;
      positions.set(quote.salt, reserved);
      if (quote.expiry < at.timestamp) continue;
      const [, , , remaining, cancelled] = await book.client.readContract({
        ...productConfig(source.product),
        functionName: "quoteStatus",
        args: [quote],
        blockNumber: at.blockNumber,
      });
      if (!cancelled) positions.set(quote.salt, reserved + remaining);
    }
  }
  const rows = await Promise.all(
    [...positions].map(async ([positionSalt, reserved]) => {
      const callback = await book.client.readContract({
        address: book.deployment.blueFactory,
        abi: blueFactoryAbi,
        functionName: "callbackOf",
        args: [wallet, positionSalt],
        blockNumber: at.blockNumber,
      });
      let withdrawable = 0n;
      if (callback !== zeroAddress) {
        // Capacity is read even without a stored order, using the supplied salt.
        // blueBidCapacity only needs the funding identity and execution tenor.
        const quote: Quote = {
          maker: wallet,
          buy: true,
          tenor,
          start: at.timestamp,
          expiry: at.timestamp,
          tick: 0,
          maxAssets: 0n,
          continuousFeeCap: 0,
          allowedTaker: zeroAddress,
          templateCommitment: book.deployment.template,
          salt: positionSalt,
          wethPerUnitWad: 0n,
          maxWeth: 0n,
          blueMarketId,
          revolving: false,
          lockCollateral: false,
        };
        const [fundingCallback, assets] = await book.client.readContract({
          ...productConfig(book.product),
          functionName: "blueBidCapacity",
          args: [quote, at.timestamp],
          blockNumber: at.blockNumber,
        });
        if (!same(fundingCallback, callback))
          throw new Error("Blue callback changed");
        withdrawable = assets;
      }
      return {
        salt: positionSalt,
        callback,
        blueMarketId,
        withdrawable,
        reserved,
        availableToQuote:
          withdrawable > reserved ? withdrawable - reserved : 0n,
      };
    }),
  );
  return {
    snapshot: at,
    positions: rows,
    reserved: rows.reduce((sum, row) => sum + row.reserved, 0n),
    withdrawable: rows.reduce((sum, row) => sum + row.withdrawable, 0n),
    availableToQuote: rows.reduce((sum, row) => sum + row.availableToQuote, 0n),
  };
}

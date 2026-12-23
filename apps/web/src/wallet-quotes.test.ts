import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import type { Book, QuoteRow } from "./market";
import { readWalletQuotes, walletQuotes } from "./wallet-quotes";

const wallet: Address = "0x00000000000000000000000000000000000000aB";
const other: Address = "0x00000000000000000000000000000000000000cd";
const row = (id: Hex, tenor: number, maker = wallet, buy = false) =>
  ({ id, tenor, maker, buy, remaining: "42", status: "active" }) as QuoteRow;
const book = (bids: QuoteRow[] = [], asks: QuoteRow[] = []): Book => ({
  bids,
  asks,
  snapshot: { blockNumber: "123", timestamp: "456", stale: false },
});

describe("wallet quotes across product tenors", () => {
  it("reads every supported tenor without a ticket-tenor dependency and preserves exact rows for actions", async () => {
    const short = row("0x01", 2592000);
    const long = row("0x02", 7776000, wallet.toLowerCase() as Address, true);
    const longest = row("0x03", 15552000);
    const books = [
      book([], [short, row("0x04", 2592000, other)]),
      book([long]),
      book([], [longest]),
    ];
    let next = 0;
    const read = vi.fn(
      async (_path: string, _options: { signal: AbortSignal }) => {
        const value = books[next++];
        if (!value) throw new Error("Unexpected extra book read");
        return value;
      },
    );
    const signal = new AbortController().signal;
    const result = await readWalletQuotes(
      { id: "product/a", tenors: [2592000, 7776000, 15552000, 2592000] },
      wallet,
      signal,
      read,
    );
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      "/book?tenor=2592000&deployment=product%2Fa",
      "/book?tenor=7776000&deployment=product%2Fa",
      "/book?tenor=15552000&deployment=product%2Fa",
    ]);
    expect(result).toEqual([short, long, longest]);
    expect(result[1]).toBe(long);
    expect(
      read.mock.calls.every(([, options]) => options.signal === signal),
    ).toBe(true);
  });

  it("deduplicates rows without dropping temporarily unavailable or cancelled own quotes", () => {
    const unavailable = {
      ...row("0x01", 2592000),
      fundingStatus: "Insufficient allowance",
    };
    const cancelled = { ...row("0x02", 7776000), status: "cancelled" };
    expect(
      walletQuotes(
        [book([], [unavailable]), book([cancelled], [unavailable])],
        wallet,
      ),
    ).toEqual([unavailable, cancelled]);
    expect(walletQuotes([book([], [unavailable])], other)).toEqual([]);
  });

  it("reports a failed tenor read rather than presenting an apparently complete partial list", async () => {
    const read = vi.fn(async (path: string) => {
      if (path.includes("7776000")) throw new Error("book unavailable");
      return book([], [row("0x01", 2592000)]);
    });
    await expect(
      readWalletQuotes(
        { id: "product", tenors: [2592000, 7776000] },
        wallet,
        new AbortController().signal,
        read,
      ),
    ).rejects.toThrow("book unavailable");
  });
});

import { afterEach, expect, test, vi } from "vitest";
import {
  availableWalletFunds,
  canFundLend,
  blueLendPosition,
  type BlueFunding,
  type LendSource,
  blueFundingShortfall,
  blueQuotableWithWallet,
  readBlueFunding,
  walletLimitFunds,
} from "./blue-funding";

afterEach(() => vi.unstubAllGlobals());

test("an outdated API response cannot be mistaken for zero Blue reservations", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ reserved: "0" }))),
  );
  await expect(
    readBlueFunding("one", "wallet", "market", 2592000),
  ).rejects.toThrow("Blue funding balance unavailable");
});

test("fills lower Blue funds and reservations together without double deduction", () => {
  expect(
    blueFundingShortfall(5000n, { withdrawable: "10000", reserved: "6000" }),
  ).toBe(1000n);
  expect(
    blueFundingShortfall(5000n, { withdrawable: "8000", reserved: "4000" }),
  ).toBe(1000n);
  expect(
    blueFundingShortfall(3000n, { withdrawable: "8000", reserved: "4000" }),
  ).toBe(0n);
});

test("deposits must cover existing reservation deficits before funding new quotes", () => {
  const funding = { withdrawable: "1000", reserved: "4000" };
  expect(blueFundingShortfall(2000n, funding)).toBe(5000n);
  expect(blueQuotableWithWallet(5000n, funding)).toBe(2000n);
  expect(blueQuotableWithWallet(2000n, funding)).toBe(0n);
  expect(availableWalletFunds(5000n, "2000")).toBe(3000n);
  expect(availableWalletFunds(1000n, "2000")).toBe(0n);
});

const blueSource: Extract<LendSource, { type: "blue" }> = {
  type: "blue",
  market: `0x${"1".repeat(64)}`,
  salt: `0x${"2".repeat(64)}`,
  callback: `0x${"3".repeat(40)}`,
};
const funding: BlueFunding = {
  snapshot: { blockNumber: "10", timestamp: "100", stale: false },
  withdrawable: "10000",
  reserved: "6000",
  availableToQuote: "4000",
  positions: [
    {
      ...blueSource,
      blueMarketId: blueSource.market,
      withdrawable: "10000",
      reserved: "6000",
      availableToQuote: "4000",
    },
  ],
};

test("market lending can withdraw only the selected position's unreserved funds", () => {
  expect(blueLendPosition(funding, blueSource, 4000n)).toBe(
    funding.positions[0],
  );
  for (const assets of [0n, -1n, 4001n, 10000n])
    expect(() => blueLendPosition(funding, blueSource, assets)).toThrow(
      "unreserved",
    );
  for (const changed of [
    { market: `0x${"4".repeat(64)}` as const },
    { salt: `0x${"5".repeat(64)}` as const },
    { callback: `0x${"6".repeat(40)}` as const },
  ])
    expect(() =>
      blueLendPosition(funding, { ...blueSource, ...changed }, 1n),
    ).toThrow("selected Blue deposit");
});

test("wallet limit review reuses only the current draft's deposit when the wallet is empty", () => {
  expect(walletLimitFunds(0n)).toBe(0n);
  expect(walletLimitFunds(2000n)).toBe(2000n);
  expect(walletLimitFunds(0n, funding.positions[0])).toBe(4001n);
  expect(walletLimitFunds(2000n, funding.positions[0])).toBe(6000n);
  expect(
    walletLimitFunds(2000n, {
      ...funding.positions[0],
      withdrawable: "1000",
      reserved: "4000",
      availableToQuote: "0",
    }),
  ).toBe(0n);
});

test("market lending validates the selected funding source without silently using a different available balance", () => {
  const wallet = { type: "wallet" as const };
  expect(
    canFundLend(blueSource, 10n, {
      ready: true,
      selection: wallet,
      available: 10000n,
    }),
  ).toBe(false);
  expect(
    canFundLend(blueSource, 10n, {
      ready: true,
      selection: blueSource,
      available: 0n,
    }),
  ).toBe(false);
  expect(
    canFundLend(blueSource, 10n, {
      ready: false,
      selection: blueSource,
      available: 100n,
    }),
  ).toBe(false);
  expect(
    canFundLend(blueSource, 10n, {
      ready: true,
      selection: {
        ...blueSource,
        callback: "0x0000000000000000000000000000000000000001",
      },
      available: 100n,
    }),
  ).toBe(false);
  expect(
    canFundLend(blueSource, 100n, {
      ready: true,
      selection: blueSource,
      available: 100n,
    }),
  ).toBe(true);
  expect(
    canFundLend(wallet, 10n, {
      ready: true,
      selection: wallet,
      available: 10n,
    }),
  ).toBe(true);
});

import { expect, test } from "vitest";
import { type Hex, zeroAddress } from "viem";
import { DAY, type Deployment, type QuoteRow } from "./market";
import { quoteCancellationDetails } from "./quote-cancel-review";

const maker = `0x${"01".repeat(20)}` as Hex;
const taker = `0x${"02".repeat(20)}` as Hex;
const deployment = {
  loanSymbol: "USDC",
  loanDecimals: 6,
  collateralSymbol: "cbBTC",
  collateralDecimals: 8,
  network: "base",
} as Deployment;
const ask: QuoteRow = {
  id: `0x${"01".repeat(32)}` as Hex,
  maker,
  buy: false,
  tick: 4300,
  tenor: 30 * DAY,
  start: "1798070400",
  expiry: "1798156800",
  status: "partially filled",
  unitPrice: "995000000000000000",
  indicatedAprWad: "55000000000000000",
  maxAssets: "75000001",
  consumed: "25000000",
  remaining: "50000001",
  estimatedUnits: "0",
  settlementFee: "1000000000000000",
  continuousFeeCap: 0,
  fundingSource: "escrow",
  funding: "50000",
  maxCollateral: "75000",
  remainingCollateral: "50000",
  collateralPerUnitWad: "1000000000000000",
  allowedTaker: taker,
};

test("borrow cancellation highlights the exact remaining amount and groups signed and filled amounts", () => {
  const { hero, summary, warning } = quoteCancellationDetails(ask, deployment);
  expect(hero).toEqual({
    label: "Borrow ask · Remaining",
    amount: "50.000001",
    symbol: "USDC",
  });
  expect(summary).toEqual([
    { label: "Order size", value: "75.000001 USDC signed · 25 USDC filled" },
    { label: "Market", value: "USDC / cbBTC · Base" },
    { label: "Fixed APR", value: "5.50%" },
    { label: "Maturity", value: "30 days after each fill" },
    { label: "Quote expiry", value: "Dec 25, 2026, 00:00 UTC" },
  ]);
  expect(warning).toContain("Unused locked collateral returns to your wallet.");
});

test("revolving lend cancellation uses cumulative fills and the current budget independently of the signed cap", () => {
  const { hero, summary } = quoteCancellationDetails(
    {
      ...ask,
      buy: true,
      consumed: "110000000",
      remaining: "65000000",
      revolving: true,
      fundingSource: "wallet",
      indicatedAprWad: null,
      allowedTaker: zeroAddress,
    },
    deployment,
  );
  expect(hero).toEqual({
    label: "Lend bid · Remaining",
    amount: "65",
    symbol: "USDC",
  });
  expect(summary).toContainEqual({
    label: "Order size",
    value: "75.000001 USDC signed · 110 USDC filled",
  });
  expect(summary).toContainEqual({ label: "Fixed APR", value: "Unavailable" });
});

test("an unfilled Blue bid shows zero filled and explains how to withdraw unused funds", () => {
  const { summary, warning, warningDetail } = quoteCancellationDetails(
    {
      ...ask,
      buy: true,
      maxAssets: "1000000",
      remaining: "1000000",
      consumed: "0",
      fundingSource: "blue",
      status: "active",
    },
    deployment,
  );
  expect(summary).toContainEqual({
    label: "Order size",
    value: "1 USDC signed · 0 USDC filled",
  });
  expect(warning).toContain("Existing positions follow their original terms.");
  expect(warningDetail).toContain(
    "Unused funds stay in Morpho Blue until you withdraw them.",
  );
  expect(warningDetail).toContain(
    "reuse the available balance for a new Blue-funded quote",
  );
});

test("cancel and withdraw distinguishes the quote budget from the full Blue withdrawal", () => {
  const { hero, warning, warningDetail } = quoteCancellationDetails(
    { ...ask, buy: true, fundingSource: "blue" },
    deployment,
    "cancel-and-withdraw",
  );
  expect(hero.label).toBe("Lend bid · Remaining");
  expect(warning).toContain("Existing positions follow their original terms.");
  expect(warningDetail).toContain(
    "a separate withdrawal of the full Blue deposit to your wallet",
  );
  expect(warningDetail).toContain("no other open quotes using this deposit");
});

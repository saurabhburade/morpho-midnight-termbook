import { expect, test } from "vitest";
import { bookUrl } from "./book-url";
import { matchesProductMarket } from "./market";

test("book and catalog requests use the same-origin API", () => {
  expect(bookUrl("/book")).toBe("/api/book");
  expect(bookUrl("/morpho/graphql")).toBe("/api/morpho/graphql");
});
test("live terminal requires the exact Base Blue market and both product tokens", () => {
  const d = {
    chainId: 8453,
    blueMarketId: "0xab",
    loanToken: "0xcd",
    wrappedCollateral: "0xef",
  } as const;
  const market = {
    chainId: 8453,
    id: "0xAB",
    loanToken: "0xcd",
    collateralToken: "0xef",
  };
  expect(matchesProductMarket(d, market)).toBe(true);
  expect(
    matchesProductMarket({ ...d, chainId: 1 }, { ...market, chainId: 1 }),
  ).toBe(true);
  for (const change of [
    { chainId: 1 },
    { id: "other" },
    { loanToken: "other" },
    { collateralToken: "other" },
  ])
    expect(matchesProductMarket(d, { ...market, ...change })).toBe(false);
});

import { describe, expect, it } from "vitest";
import {
  portfolioTotals,
  portfolioAssetOptions,
  cumulativeHealth,
  isClosedQuote,
  openQuoteCounts,
  portfolioUsd,
  usdAmount,
  portfolioPositions,
  portfolioQuotes,
  matchesAssets,
} from "./portfolio";
import type { Deployment, Book, QuoteRow } from "./market";
import type { Holding } from "./account-view";

const profile: Deployment = {
  id: "test",
  network: "ethereum",
  chainId: 31337,
  canonicalChainId: 1,
  core: "0x01",
  product: "0x02",
  tradingMarketId: "0x04",
  policyHash: "0x03",
  tenors: [86400],
  wrappedCollateralIndex: 0,
  loanToken: "0x01",
  loanSymbol: "USDC",
  loanDecimals: 6,
  wrappedCollateral: "0x02",
  collateralSymbol: "WETH",
  collateralDecimals: 18,
};
const position = {
  debt: 1_000_000n,
  credit: 2_000_000n,
  collateral: 10n ** 18n,
} as Holding;
const book: Book = {
  snapshot: { blockNumber: "1", timestamp: "1", stale: false },
  collateralPricing: {
    price: (2n * 10n ** 24n).toString(),
    lltv: (8n * 10n ** 17n).toString(),
  },
  bids: [],
  asks: [],
};

describe("cumulative portfolio", () => {
  it("sums matching tokens across markets and keeps different collateral separate", () => {
    const totals = portfolioTotals([
      { profile, positions: [position], book },
      {
        profile: {
          ...profile,
          wrappedCollateral: "0x03",
          collateralSymbol: "cbBTC",
          collateralDecimals: 8,
        },
        positions: [{ ...position, collateral: 100n }],
        book,
      },
    ]);
    expect(totals.debt).toEqual([
      { amount: 2_000_000n, symbol: "USDC", decimals: 6 },
    ]);
    expect(totals.credit[0].amount).toBe(4_000_000n);
    expect(totals.collateral).toEqual([
      { amount: 10n ** 18n, symbol: "WETH", decimals: 18 },
      { amount: 100n, symbol: "cbBTC", decimals: 8 },
    ]);
  });
  it("reports the weakest borrow health instead of averaging away risk", () => {
    const totals = portfolioTotals([
      {
        profile,
        positions: [position, { ...position, debt: 2_000_000n }],
        book,
      },
    ]);
    expect(totals.health).toBe(0.8);
  });
  it("does not report health when any borrow lacks fresh pricing", () => {
    expect(
      portfolioTotals([
        { profile, positions: [position], book },
        { profile, positions: [position], book: null },
      ]).health,
    ).toBeNull();
    expect(portfolioTotals([])).toEqual({
      collateral: [],
      debt: [],
      credit: [],
      health: null,
    });
  });
});

describe("flat portfolio lists", () => {
  const holding = (id: string, maturity: number, openedAt?: number) =>
    ({
      id,
      maturity,
      openedAt,
      side: "borrow",
      debt: 10n,
      credit: 0n,
      collateral: 2n,
      redeemable: 0n,
    }) as Holding;
  it("aggregates real positions across products, excludes empty balances and deduplicates native positions", () => {
    const a = holding("0x01", 200, 10);
    const b = holding("0x02", 100, 20);
    const result = portfolioPositions([
      {
        profile,
        positions: [a, { ...a, id: "0x03", debt: 0n, collateral: 0n }],
      },
      {
        profile: { ...profile, id: "other", product: "0x99" },
        positions: [b, { ...a, openedAt: 5 }],
      },
      { profile: { ...profile, id: "empty" }, positions: [] },
    ]);
    expect(result.map((row) => row.position.id)).toEqual([b.id, a.id]);
    expect(
      result.find((row) => row.position.id === a.id)?.position.openedAt,
    ).toBe(5);
  });
  it("sorts by opening newest first with unknowns last and stable ties", () => {
    const positions = [
      holding("0x03", 100),
      holding("0x02", 100, 20),
      holding("0x01", 100, 20),
      holding("0x04", 0, 10),
    ];
    expect(
      portfolioPositions([{ profile, positions }], "opened").map(
        (r) => r.position.id,
      ),
    ).toEqual(["0x01", "0x02", "0x04", "0x03"]);
    expect(
      portfolioPositions([{ profile, positions }], "maturity").at(-1)?.position
        .id,
    ).toBe("0x04");
    expect(positions[0].openedAt).toBeUndefined();
  });
  it("filters loan and collateral assets independently and orders pending quotes by honest dates or tenor", () => {
    const quote = (
      id: string,
      receivedAt: string | undefined,
      expiry: string,
      tenor: number,
    ) => ({ id, receivedAt, expiry, tenor }) as QuoteRow;
    const groups: { profile: Deployment; quotes: QuoteRow[] }[] = [
      {
        profile,
        quotes: [
          quote("0x01", "100", "300", 90),
          quote("0x02", undefined, "200", 30),
        ],
      },
      {
        profile: {
          ...profile,
          id: "btc",
          product: "0x99",
          wrappedCollateral: "0x03",
          collateralSymbol: "cbBTC",
        },
        quotes: [quote("0x03", "200", "100", 180)],
      },
    ];
    expect(
      portfolioQuotes(groups, { loan: "", collateral: "" }).map(
        (r) => r.quote.id,
      ),
    ).toEqual(["0x03", "0x01", "0x02"]);
    expect(
      portfolioQuotes(groups, { loan: "", collateral: "" }, "expiry").map(
        (r) => r.quote.id,
      ),
    ).toEqual(["0x03", "0x02", "0x01"]);
    expect(
      portfolioQuotes(groups, { loan: "", collateral: "" }, "tenor").map(
        (r) => r.quote.id,
      ),
    ).toEqual(["0x02", "0x01", "0x03"]);
    expect(
      portfolioQuotes(groups, { loan: "0x01", collateral: "0x03" }),
    ).toHaveLength(1);
    expect(portfolioQuotes(groups, { loan: "0x99", collateral: "" })).toEqual(
      [],
    );
    expect(matchesAssets(profile, { loan: "", collateral: "0x03" })).toBe(
      false,
    );
  });
});

it("values token decimals correctly, sums USD across assets and marks incomplete totals unavailable", () => {
  const btc = {
    ...profile,
    id: "btc",
    wrappedCollateral: "0x03",
    collateralSymbol: "cbBTC",
    collateralDecimals: 8,
  } as Deployment;
  const positions = portfolioPositions([
    {
      profile,
      positions: [
        {
          ...position,
          id: "0x01",
          side: "lend",
          principal: 1_000_000n,
          maturity: 100,
          redeemable: 0n,
        },
      ],
    },
    {
      profile: btc,
      positions: [
        {
          ...position,
          id: "0x02",
          side: "lend",
          principal: 1_000_000n,
          maturity: 100,
          collateral: 100000000n,
          redeemable: 0n,
        },
      ],
    },
  ]);
  const prices = new Map([
    ["0x01", { usd: 0.99, decimals: 6 }],
    ["0x02", { usd: 2000, decimals: 18 }],
    ["0x03", { usd: 100000, decimals: 8 }],
  ]);
  expect(portfolioUsd(positions, prices)).toEqual({
    collateral: 102000,
    debt: 1.98,
    lent: 1.98,
  });
  prices.delete("0x03");
  expect(portfolioUsd(positions, prices)).toEqual({
    collateral: null,
    debt: 1.98,
    lent: 1.98,
  });
  expect(usdAmount(1n, 8, { usd: 100000, decimals: 18 })).toBeNull();
  expect(usdAmount(0n, 8, undefined)).toBe(0);
  expect(
    usdAmount(1000000n, 6, { usd: 1, decimals: 6, expiresAt: 0 }),
  ).toBeNull();
});

it("adds Blue supply to lending principal and requires principal for open fixed credit", () => {
  const lender: Holding = {
    id: "0x01",
    side: "lend",
    maturity: 100,
    credit: 100_537_291n,
    principal: 100_000_000n,
    debt: 0n,
    collateral: 0n,
    redeemable: 0n,
  };
  const borrower: Holding = {
    ...lender,
    id: "0x02",
    side: "borrow",
    credit: 0n,
    debt: 50_500_000n,
    principal: 50_000_000n,
  };
  const prices = new Map([[profile.loanToken, { usd: 1, decimals: 6 }]]);
  const blue = [
    {
      profile,
      marketId: "0x03" as const,
      assets: 200_010_000n,
      apr: 5.28,
      deposits: [],
    },
  ];
  const value = (positions: Holding[]) =>
    portfolioUsd(portfolioPositions([{ profile, positions }]), prices, blue);

  expect(value([lender, borrower])).toEqual({
    collateral: 0,
    debt: 50.5,
    lent: 300.01,
  });
  expect(value([{ ...lender, principal: null }, borrower]).lent).toBeNull();
  expect(value([borrower]).lent).toBe(200.01);
});

it("multi-select filters use OR within each asset and AND across loan/collateral, with chain-aware identities", () => {
  expect(
    matchesAssets(profile, {
      loan: ["31337:0x01", "31337:0x99"],
      collateral: ["31337:0x02"],
    }),
  ).toBe(true);
  expect(
    matchesAssets(profile, {
      loan: ["31337:0x01"],
      collateral: ["31337:0x99"],
    }),
  ).toBe(false);
  expect(
    matchesAssets(
      { ...profile, chainId: 31338 },
      { loan: ["31337:0x01"], collateral: [] },
    ),
  ).toBe(false);
  expect(matchesAssets(profile, { loan: [], collateral: [] })).toBe(true);
  const assets = portfolioAssetOptions(
    [
      { profile, positions: [position], quotes: [] },
      {
        profile: { ...profile, id: "empty", loanToken: "0x99" },
        positions: [],
        quotes: [],
      },
      {
        profile: { ...profile, id: "other-chain", chainId: 31338 },
        positions: [],
        quotes: [{ id: "0x01" } as unknown as QuoteRow],
      },
    ],
    "loan",
  );
  expect(assets.map((asset) => asset.key)).toEqual([
    "31337:0x01",
    "31338:0x01",
  ]);
});
it("cumulative health weights USD borrowing capacity by debt and excludes lending credit", () => {
  const other = { ...profile, id: "other", loanToken: "0x03" } as Deployment;
  const groups: {
    profile: Deployment;
    positions: Holding[];
    book: Book | null;
  }[] = [
    {
      profile,
      positions: [{ ...position, id: "0x01", maturity: 100, redeemable: 0n }],
      book,
    },
    {
      profile: other,
      positions: [
        {
          ...position,
          id: "0x02",
          maturity: 100,
          debt: 2000000n,
          redeemable: 0n,
        },
      ],
      book,
    },
    {
      profile,
      positions: [
        {
          ...position,
          id: "0x03",
          maturity: 100,
          debt: 0n,
          credit: 999999999999n,
          collateral: 0n,
          redeemable: 0n,
        },
      ],
      book,
    },
  ];
  const prices = new Map([
    ["0x01", { usd: 1, decimals: 6 }],
    ["0x03", { usd: 2, decimals: 6 }],
  ]);
  expect(cumulativeHealth(groups, prices)).toBeCloseTo(0.96);
  expect(cumulativeHealth([{ ...groups[0], book: null }], prices)).toBeNull();
  expect(
    cumulativeHealth(
      [
        {
          ...groups[0],
          book: { ...book, snapshot: { ...book.snapshot, stale: true } },
        },
      ],
      prices,
    ),
  ).toBeNull();
  expect(cumulativeHealth([groups[2]], prices)).toBeNull();
  prices.delete("0x03");
  expect(cumulativeHealth(groups, prices)).toBeNull();
});
it("open quote counts distinguish lending/borrowing without closed or duplicate quotes", () => {
  const quote = (
    id: string,
    buy: boolean,
    status = "active",
    remaining = "100",
  ) => ({ id, buy, status, remaining, expiry: "100", tenor: 30 }) as QuoteRow;
  const rows = [
    quote("0x01", true),
    quote("0x02", false, "currently unfillable"),
    quote("0x03", false, "cancelled"),
    quote("0x04", true, "expired"),
    { ...quote("0x05", true, "exhausted", "0"), revolving: true },
  ];
  expect(
    openQuoteCounts([
      { profile, quotes: rows },
      { profile, quotes: rows },
    ]),
  ).toEqual({ lend: 1, borrow: 1, total: 2 });
});

it("keeps actionable quotes separate from closed quote activity", () => {
  for (const status of ["cancelled", "expired", "exhausted"])
    expect(isClosedQuote({ status })).toBe(true);
  for (const status of [
    "active",
    "future",
    "partially filled",
    "currently unfillable",
  ])
    expect(isClosedQuote({ status })).toBe(false);
  expect(isClosedQuote({ status: "exhausted", revolving: true })).toBe(false);
  expect(isClosedQuote({ status: "cancelled", revolving: true })).toBe(true);
});

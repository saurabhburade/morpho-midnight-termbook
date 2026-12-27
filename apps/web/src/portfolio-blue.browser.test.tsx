import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { PositionsTable, QuotesTable } from "./account-tables";
import type { Holding } from "./account-view";
import { DAY, type Deployment, type QuoteRow } from "./market";
import type { BlueSupplyPosition } from "./portfolio-blue";
import { PortfolioTableSkeleton } from "./portfolio-loading";
import "./style.css";
import "./terminal.css";

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

const profile: Deployment = {
  id: "test",
  network: "ethereum",
  chainId: 31337,
  canonicalChainId: 1,
  core: "0x01",
  product: "0x02",
  tradingMarketId: "0x03",
  policyHash: "0x04",
  tenors: [30 * DAY, 90 * DAY, 180 * DAY],
  wrappedCollateralIndex: 0,
  loanToken: "0x05",
  loanSymbol: "USDC",
  loanDecimals: 6,
  wrappedCollateral: "0x06",
  collateralSymbol: "WETH",
  collateralDecimals: 18,
};
const position: BlueSupplyPosition = {
  profile,
  marketId: "0x03",
  assets: 100_010_000n,
  apr: 5.28,
  deposits: [
    {
      factory: "0x09",
      salt: "0x01",
      callback: "0xabc1",
      shares: 120_000_000n,
      assets: 100_010_000n,
    },
  ],
};
const quote: QuoteRow = {
  id: "0x01",
  maker: "0x02",
  buy: true,
  tick: 100,
  tenor: 30 * DAY,
  expiry: "2000000000",
  status: "active",
  unitPrice: "990000000000000000",
  indicatedAprWad: null,
  remaining: "100000000",
  estimatedUnits: "100000000",
  settlementFee: "0",
  fundingSource: "blue",
  blueMarketId: position.marketId,
  fundingCallback: "0xABC1",
  funding: "100000000",
  allowedTaker: "0x0000000000000000000000000000000000000000",
};

it("separates Blue deposits and summarizes participating markets without fill history", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await page.viewport(1210, 680);
  const active = { ...quote, id: "0x1234567890" as const };
  const archived = {
    id: "0x2345678901" as const,
    product: profile.product,
    tradingMarketId: profile.tradingMarketId,
    collateralSymbol: profile.collateralSymbol,
    tenor: 90 * DAY,
  };
  const other = {
    ...archived,
    id: "0x3456789012" as const,
    tradingMarketId: "0x07" as const,
    collateralSymbol: "cbBTC",
  };
  const shared = {
    ...position.deposits[0],
    quotes: [archived, other],
    assets: 70_010_000n,
  };
  const separate = {
    ...shared,
    callback: "0xdef2" as const,
    salt: "0x09" as const,
    assets: 30_000_000n,
    quotes: [{ ...archived, id: "0x4567890123" as const }],
  };
  const onBlueWithdraw = vi.fn();
  const load = vi.fn();
  vi.stubGlobal("fetch", load);
  try {
    flushSync(() =>
      root.render(
        <PositionsTable
          rows={[]}
          groups={[
            {
              profile,
              book: null,
              quotes: [
                active,
                active,
                { ...quote, blueMarketId: "0x33" },
                { ...quote, fundingCallback: "0x55" },
              ],
            },
            {
              profile: { ...profile, chainId: 31338 },
              book: null,
              quotes: [{ ...quote, fundingCallback: separate.callback }],
            },
          ]}
          bluePositions={[{ ...position, deposits: [shared, separate] }]}
          prices={new Map()}
          busy=""
          onAction={() => {}}
          onBlueWithdraw={onBlueWithdraw}
        />,
      ),
    );
    const rows = page.getByRole("row", { name: /Morpho Blue supply/ });
    expect(rows.all()).toHaveLength(2);
    const first = rows.nth(0);
    expect(first.element().textContent).toContain("70.01 USDC");
    expect(rows.nth(1).element().textContent).toContain("30.00 USDC");
    await page.getByRole("button", { name: "Withdraw" }).click();
    expect(onBlueWithdraw).toHaveBeenCalledExactlyOnceWith(
      profile,
      position.marketId,
      separate,
    );
    await first.getByRole("button", { name: "2 markets" }).hover();
    const tip = page.getByRole("tooltip");
    await expect.element(tip).toBeVisible();
    expect(tip.element().textContent).toContain("USDC / WETH · 30d, 90d");
    expect(tip.element().textContent).toContain("USDC / cbBTC · 90d");
    expect(load).not.toHaveBeenCalled();
    expect(page.getByRole("button", { name: /fills/i }).all()).toHaveLength(0);
    expect(page.getByRole("table").all()).toHaveLength(1);
  } finally {
    root.unmount();
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("can cancel a Blue-funded quote from the Quotes table", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onQuoteAction = vi.fn();

  try {
    flushSync(() =>
      root.render(
        <QuotesTable
          rows={[{ key: quote.id, profile, quote }]}
          bluePositions={[position]}
          busy=""
          onAction={onQuoteAction}
        />,
      ),
    );
    await page
      .getByRole("button", { name: "Cancel quote", exact: true })
      .click();
    expect(onQuoteAction).toHaveBeenCalledExactlyOnceWith(
      profile,
      quote,
      "cancel",
    );
  } finally {
    root.unmount();
    host.remove();
  }
});

it("removes Withdraw Blue once the cancelled quote's deposit is empty", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (funding: string) => {
    const closed = { ...quote, status: "cancelled", remaining: "0", funding };
    flushSync(() =>
      root.render(
        <QuotesTable
          rows={[{ key: closed.id, profile, quote: closed }]}
          busy=""
          onAction={() => {}}
        />,
      ),
    );
  };
  try {
    render("100000000");
    expect(host.textContent).toContain("Withdraw Blue");
    render("0");
    expect(host.textContent).toContain("Cancelled");
    expect(host.querySelector("button")).toBeNull();
  } finally {
    root.unmount();
    host.remove();
  }
});

it("offers withdrawal from the Blue supply row when the deposit has no open quotes", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onBlueWithdraw = vi.fn();
  const render = (quotes: QuoteRow[], checking = false) =>
    flushSync(() =>
      root.render(
        <PositionsTable
          rows={[]}
          groups={[{ profile, book: null, quotes }]}
          bluePositions={[position]}
          checkingWithdrawals={
            checking ? new Set(position.deposits) : undefined
          }
          prices={new Map()}
          busy=""
          onAction={() => {}}
          onBlueWithdraw={onBlueWithdraw}
        />,
      ),
    );
  const withdraw = page.getByRole("button", { name: "Withdraw", exact: true });
  try {
    render([quote]);
    await expect.element(withdraw).not.toBeInTheDocument();
    render([], true);
    await expect
      .element(
        page.getByRole("status", { name: "Checking withdrawal availability" }),
      )
      .toBeVisible();
    await expect.element(withdraw).not.toBeInTheDocument();
    render([]);
    await withdraw.click();
    expect(onBlueWithdraw).toHaveBeenCalledExactlyOnceWith(
      profile,
      position.marketId,
      position.deposits[0],
    );
  } finally {
    root.unmount();
    host.remove();
  }
});

it.each([1400, 390])("keeps position columns stable at %ipx", async (width) => {
  await page.viewport(width, 720);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const holding: Holding = {
    id: "0x08",
    side: "lend",
    maturity: 1_800_000_000,
    debt: 0n,
    credit: 10_050_000n,
    collateral: 0n,
    redeemable: 0n,
  };
  const columnWidths = () =>
    Array.from(
      container.querySelectorAll("th"),
      (cell) => cell.getBoundingClientRect().width,
    );
  const firstRowHeight = () =>
    container.querySelector("tbody tr")?.getBoundingClientRect().height;
  const renderPositions = (
    bluePositions: BlueSupplyPosition[],
    fixedApr?: number,
    principal?: bigint,
  ) => {
    flushSync(() =>
      root.render(
        <PositionsTable
          rows={[
            {
              key: holding.id,
              profile,
              position: { ...holding, fixedApr, principal },
            },
          ]}
          groups={[{ profile, book: null, quotes: [quote] }]}
          bluePositions={bluePositions}
          prices={new Map()}
          busy=""
          onAction={() => {}}
        />,
      ),
    );
  };

  try {
    flushSync(() =>
      root.render(<PortfolioTableSkeleton view="positions" showPositionRate />),
    );
    const loadingWidths = columnWidths();
    const loadingHeight = firstRowHeight();
    expect(loadingWidths).toHaveLength(7);

    renderPositions([]);
    expect(columnWidths()).toEqual(loadingWidths);
    expect(firstRowHeight()).toBeCloseTo(loadingHeight ?? 0, 0);
    const cells = page.getByRole("row", { name: /Lend/ }).getByRole("cell");
    expect(cells.nth(1).element().textContent).toBe(
      "10.05 USDCAt maturity · 0.00",
    );
    expect(cells.nth(2).element().textContent).toBe("UnavailableFixed APR");

    renderPositions([], 0);
    expect(cells.nth(2).element().textContent).toBe("0.00%Fixed APR");

    renderPositions(
      [{ ...position, assets: 10_000_000_000_000_000n }],
      5.2603,
      10_000_000n,
    );
    expect(columnWidths()).toEqual(loadingWidths);
    expect(firstRowHeight()).toBeCloseTo(loadingHeight ?? 0, 0);
    expect(cells.nth(1).element().textContent).toBe("10.00 USDC0.00");
    expect(cells.nth(2).element().textContent).toBe("5.26%Fixed APR");
    expect(cells.nth(3).element().querySelector("p")?.textContent).toBe(
      "10.05 USDC",
    );
  } finally {
    root.unmount();
    container.remove();
  }
});

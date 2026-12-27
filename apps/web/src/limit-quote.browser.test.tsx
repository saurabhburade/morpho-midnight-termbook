import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { zeroAddress, zeroHash } from "viem";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { QuoteDialog } from "./account-view";
import { LimitTicket } from "./limit-ticket";
import {
  type Book,
  DAY,
  type Deployment,
  type QuoteDraft,
  type QuoteInput,
  type Side,
} from "./market";
import "./style.css";
import "./terminal.css";

vi.mock("./borrow-funding", () => ({
  useBorrowFunding: () => ({
    data: { availableToQuote: "1000000000000000000" },
  }),
}));

vi.mock("./lend-source", () => ({
  useLendSource: () => ({
    source: "wallet",
    available: 100_000_000n,
    ready: true,
    selection: { type: "wallet" },
  }),
  LendSourcePicker: () => null,
}));

vi.mock("wagmi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("wagmi")>()),
  usePublicClient: () => undefined,
}));

vi.mock("./blue-supply-rate", () => ({
  BLUE_RATE_CACHE_MS: 60_000,
  readBlueSupplyRate: async () => null,
}));

const tenor = 30 * DAY;
const deployment: Deployment = {
  id: "test",
  network: "base",
  chainId: 8453,
  canonicalChainId: 8453,
  core: zeroAddress,
  product: zeroAddress,
  tradingMarketId: zeroHash,
  policyHash: zeroHash,
  tenors: [tenor],
  loanToken: zeroAddress,
  loanDecimals: 6,
  loanSymbol: "USDC",
  collateralSymbol: "WETH",
  collateralDecimals: 18,
  wrappedCollateral: zeroAddress,
  wrappedCollateralIndex: 0,
};
const book: Book = {
  snapshot: { blockNumber: "1", timestamp: "1", stale: false },
  tickSpacing: 4,
  zeroFees: true,
  bids: [],
  asks: [],
  collateralPricing: {
    price: String(2_000n * 10n ** 36n),
    lltv: "840000000000000000",
  },
};

function QuoteFlow({
  supportsExactApr,
  side,
  onPublish,
}: {
  supportsExactApr: boolean;
  side: Side;
  onPublish: (quote: QuoteInput) => void;
}) {
  const [draft, setDraft] = useState<QuoteDraft>();
  const props = {
    book,
    deployment: { ...deployment, supportsExactApr },
    tenor,
    account: zeroAddress,
    busy: "",
  };
  return (
    <>
      <LimitTicket
        {...props}
        side={side}
        blueMarket={zeroHash}
        tenorControl={null}
        onConnect={() => {}}
        onCreate={setDraft}
      />
      <QuoteDialog
        {...props}
        open={!!draft}
        initial={draft}
        marketId={zeroHash}
        state={{ phase: "review" }}
        onClose={() => setDraft(undefined)}
        onPublish={onPublish}
      />
    </>
  );
}

it.each([
  ["lend", "Minimum APR", "7.00", "7.08%", 4404, false],
  ["lend", "Minimum APR", "7.00", "7.00%", 0x8000 + 700, true],
  ["borrow", "Maximum APR", "3.00", "2.94%", 4580, false],
  ["borrow", "Maximum APR", "3.00", "3.00%", 0x8000 + 300, true],
] as const)(
  "reviews and publishes the Base %s price for %s at %s as %s",
  async (side, label, limit, fixed, tick, supportsExactApr) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const queryClient = new QueryClient();
    const publish = vi.fn();
    try {
      root.render(
        <QueryClientProvider client={queryClient}>
          <QuoteFlow
            supportsExactApr={supportsExactApr}
            side={side}
            onPublish={publish}
          />
        </QueryClientProvider>,
      );
      const amount = page.getByRole("textbox", { name: "Amount", exact: true });
      const grouped = side === "borrow" && !supportsExactApr;
      await amount.fill(grouped ? "1,234.56" : "100");
      await page.getByRole("textbox", { name: `${label} (%)` }).fill(limit);
      const collateral =
        side === "borrow" && supportsExactApr ? "0.096157206067957659" : null;
      if (grouped) await expect.element(amount).toHaveValue("1,234.56");
      if (collateral) {
        const field = page.getByRole("textbox", { name: "Collateral" });
        await field.click();
        await field.fill(collateral);
        await expect.element(field).toHaveValue(collateral);
        await amount.click();
        await expect.element(field).toHaveValue("0.096157");
        await field.click();
        await expect.element(field).toHaveValue(collateral);
      }
      await expect
        .element(page.getByText(fixed, { exact: true }))
        .toBeVisible();
      await page.getByRole("button", { name: "Review quote" }).click();
      const dialog = page.getByRole("dialog", { name: "Review limit order" });
      await expect
        .element(dialog.getByText(`${limit}%`, { exact: true }).first())
        .toBeVisible();
      await expect
        .element(dialog.getByText(fixed, { exact: true }).last())
        .toBeVisible();
      if (grouped)
        expect(dialog.element().textContent).toContain("1,234.56 USDC");
      if (collateral) {
        const value = dialog.getByText("0.096157 WETH", { exact: true });
        expect(getComputedStyle(value.element()).textDecorationLine).toBe(
          "none",
        );
        await value.click();
        await expect
          .element(page.getByRole("tooltip"))
          .toHaveTextContent(`${collateral} WETH`);
      }
      await dialog.getByRole("button", { name: "Publish quote" }).click();
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          cap: grouped ? "1234.56" : "100",
          apr: limit,
          reviewedTick: tick,
          ...(collateral && { maxCollateral: collateral }),
        }),
      );
    } finally {
      root.unmount();
      queryClient.clear();
      container.remove();
    }
  },
);

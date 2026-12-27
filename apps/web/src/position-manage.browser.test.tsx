import { QueryClient } from "@tanstack/react-query";
import {
  blueWithdrawalQuery,
  cachedBlueWithdrawal,
  prefetchBlueWithdrawals,
} from "./blue-withdrawal";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { networks, parseMarket } from "../../../packages/sdk/src/chain.ts";
import {
  address,
  BASE_TICK_PRODUCT,
  POLICY_HASH,
} from "../../../packages/sdk/src/quote.ts";
import {
  PositionsTable,
  type BlueWithdrawalAction,
  type PositionTableAction,
} from "./account-tables";
import type { Holding } from "./account-view";
import { baseProduct } from "./base-trading";
import { markets } from "./config/markets";
import TerminalProviders from "./main";
import { DAY, type Deployment, short } from "./market";
import type { BlueSupplyDeposit } from "./portfolio-blue";
import {
  closePosition,
  previewBlueSupplyWithdrawal,
  readPosition,
  withdrawBlueSupply,
  type Position,
} from "./wallet";
import { zeroHash } from "viem";
import "./style.css";
import "./terminal.css";

const { account } = vi.hoisted(() => ({
  account: "0x0000000000000000000000000000000000000001" as const,
}));

vi.mock("next/navigation", () => {
  const navigation = {
    usePathname: () => "/portfolio",
    useSearchParams: () => new URLSearchParams(),
  };
  return { ...navigation, default: navigation };
});
vi.mock("wagmi", async (original) => ({
  ...(await original<typeof import("wagmi")>()),
  WagmiProvider: ({ children }: { children: ReactNode }) => children,
  useAccount: () => ({
    address: account,
    connector: { getProvider: async () => ({}) },
    chainId: 8453,
  }),
  useSwitchChain: () => ({}),
}));
vi.mock("./wallet-config", () => ({
  anvilEnabled: false,
  combinedFork: false,
  forkWagmiConfig: undefined,
  isCombinedForkRoute: () => false,
  localChain: { id: 31337 },
  wagmiConfig: {},
  walletModal: undefined,
}));
vi.mock("./wallet-modal", () => ({
  useOpenWallet: () => () => {},
  WalletButton: () => null,
  WalletDialogs: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./wallet", () => ({
  closePosition: vi.fn(),
  fillQuote: vi.fn(),
  manageQuote: vi.fn(),
  matchQuotes: vi.fn(),
  publishQuote: vi.fn(),
  previewBlueSupplyWithdrawal: vi.fn(),
  readPosition: vi.fn(),
  readWalletFunds: async () => ({ loan: 100_000_000n, collateral: 10n ** 18n }),
  withdrawBlueSupply: vi.fn(),
}));
vi.mock("./market", async (original) => ({
  ...(await original<typeof import("./market")>()),
  request: async (path: string) => {
    if (path.startsWith("/deployments")) return [profile];
    throw new Error(`No fixture for ${path}`);
  },
}));
vi.mock("./portfolio-view", () => ({
  PortfolioView: ({
    busy,
    onPositionAction,
    onBlueWithdraw,
  }: {
    busy: string;
    onPositionAction: PositionTableAction;
    onBlueWithdraw: BlueWithdrawalAction;
  }) => (
    <PositionsTable
      rows={[{ key: holding.id, profile, position: holding }]}
      groups={[{ profile, book: null }]}
      bluePositions={[
        {
          profile,
          marketId: pair.id,
          assets: deposit.assets,
          apr: 4.32,
          deposits: [deposit],
        },
      ]}
      prices={new Map()}
      busy={busy}
      onAction={onPositionAction}
      onBlueWithdraw={onBlueWithdraw}
    />
  ),
}));

const pair = markets[0];
const profile: Deployment = {
  id: `base-${pair.id}`,
  network: "base",
  chainId: 8453,
  canonicalChainId: 8453,
  core: address(networks.base.core),
  product: baseProduct,
  supportsExactApr: baseProduct !== BASE_TICK_PRODUCT,
  blueMarketId: pair.id,
  tradingMarketId: pair.id,
  policyHash: POLICY_HASH,
  tenors: [30 * DAY, 90 * DAY, 180 * DAY],
  loanToken: pair.loan.address,
  loanSymbol: pair.loan.symbol,
  loanDecimals: pair.loan.decimals,
  wrappedCollateral: pair.collateral.address,
  wrappedCollateralIndex: 0,
  collateralSymbol: pair.collateral.symbol,
  collateralDecimals: pair.collateral.decimals,
  lltv: pair.lltvWad,
  oracle: pair.oracle,
};
const holding: Holding = {
  id: "0x1234",
  side: "borrow",
  maturity: 1_800_000_000,
  debt: 5_000_000n,
  collateral: 10n ** 18n,
  credit: 0n,
  redeemable: 0n,
};
const deposit: BlueSupplyDeposit = {
  factory: address(networks.base.blueFactory),
  callback: "0x0000000000000000000000000000000000000002",
  salt: zeroHash,
  shares: 885_228_793_697n,
  assets: 1_000_201n,
};

it("opens Manage position while the live balance read is still pending", async () => {
  const live = Promise.withResolvers<Position>();
  vi.mocked(readPosition).mockReturnValueOnce(live.promise);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  try {
    root.render(<TerminalProviders />);
    await page.getByRole("button", { name: "Manage", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Manage position" });
    await expect.element(dialog, { timeout: 1000 }).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Confirm" }))
      .toBeDisabled();
    live.resolve({
      ...holding,
      market: {
        ...parseMarket(networks.base.market),
        maturity: BigInt(holding.maturity),
      },
      user: account,
      rawCredit: 0n,
      pendingFee: 0n,
      healthy: true,
      withdrawable: 0n,
      debt: 4_000_000n,
      collateral: [
        { token: profile.wrappedCollateral, assets: holding.collateral },
      ],
    });
    await expect
      .element(dialog.getByText("4 USDC", { exact: true }))
      .toBeVisible();
    await dialog.getByRole("tab", { name: "Repayment" }).click();
    await dialog.getByRole("button", { name: "Max", exact: true }).click();
    await expect
      .element(dialog.getByText("Collateral returned to your wallet"))
      .toBeVisible();
    vi.mocked(closePosition).mockResolvedValueOnce(zeroHash);
    await dialog
      .getByRole("button", { name: "Repay and release collateral" })
      .click();
    await expect
      .poll(() => vi.mocked(closePosition).mock.lastCall)
      .toEqual([
        profile,
        expect.objectContaining({ account }),
        holding.id,
        "repay",
        expect.any(Function),
        4_000_000n,
        holding.collateral,
      ]);
  } finally {
    root.unmount();
    host.remove();
  }
});

it("prefetches before balances and books resolve and reuses only a matching, fresh simulation", async () => {
  const client = new QueryClient();
  const preview =
    Promise.withResolvers<
      Awaited<ReturnType<typeof previewBlueSupplyWithdrawal>>
    >();
  const simulate = vi.mocked(previewBlueSupplyWithdrawal).mockClear();
  simulate.mockReturnValueOnce(preview.promise);
  const source = {
    profile,
    marketId: pair.id,
    factory: deposit.factory,
    salt: deposit.salt,
  };
  const options = blueWithdrawalQuery(profile, account, pair.id, deposit);
  try {
    prefetchBlueWithdrawals(
      client,
      account,
      [source],
      [{ ...profile, chainId: 31337 }],
    );
    expect(simulate).not.toHaveBeenCalled();
    prefetchBlueWithdrawals(client, account, [source], [profile]);
    expect(simulate).toHaveBeenCalledExactlyOnceWith(
      profile,
      account,
      pair.id,
      source,
    );
    expect(cachedBlueWithdrawal(client, options, deposit)).toBeUndefined();
    const review = client.fetchQuery({ ...options, staleTime: 0 });
    const result = {
      assets: 1_000_233n,
      shares: deposit.shares,
      callback: deposit.callback,
    };
    preview.resolve(result);
    await expect(review).resolves.toEqual(result);
    expect(cachedBlueWithdrawal(client, options, deposit)).toEqual(result);
    expect(simulate).toHaveBeenCalledTimes(1);
    const otherWallet = blueWithdrawalQuery(
      profile,
      deposit.callback,
      pair.id,
      deposit,
    );
    expect(cachedBlueWithdrawal(client, otherWallet, deposit)).toBeUndefined();
    expect(
      cachedBlueWithdrawal(client, options, { ...deposit, callback: account }),
    ).toBeUndefined();
    expect(
      cachedBlueWithdrawal(client, options, {
        ...deposit,
        shares: deposit.shares - 1n,
      }),
    ).toBeUndefined();
    await client.invalidateQueries();
    expect(cachedBlueWithdrawal(client, options, deposit)).toBeUndefined();
    client.setQueryData(options.queryKey, result, {
      updatedAt: Date.now() - 31_000,
    });
    expect(cachedBlueWithdrawal(client, options, deposit)).toBeUndefined();
  } finally {
    client.clear();
  }
});

it.each([900, 360])(
  "reviews a Blue withdrawal over RPC at %ipx",
  async (width) => {
    await page.viewport(width, 720);
    const previousTheme = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = width === 360 ? "dark" : "light";
    vi.clearAllMocks();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const preview =
      Promise.withResolvers<
        Awaited<ReturnType<typeof previewBlueSupplyWithdrawal>>
      >();
    vi.mocked(previewBlueSupplyWithdrawal).mockReturnValueOnce(preview.promise);
    vi.mocked(withdrawBlueSupply).mockResolvedValueOnce(zeroHash);

    try {
      root.render(<TerminalProviders />);
      await page.getByRole("button", { name: "Withdraw", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Withdraw Blue funds" });
      await expect.element(dialog).toBeVisible();
      const confirm = dialog.getByRole("button", {
        name: "Withdraw",
        exact: true,
      });
      const skeletons = () =>
        dialog.element().querySelectorAll('[data-slot="skeleton"]');
      expect(skeletons()).toHaveLength(0);
      expect(dialog.element().textContent).toContain("1.000201 USDC");
      expect(dialog.element().textContent).toContain(
        "885,228,793,697 raw units",
      );
      await expect
        .element(dialog.getByRole("button", { name: "Checking…" }))
        .toBeDisabled();
      expect(previewBlueSupplyWithdrawal).toHaveBeenCalledWith(
        profile,
        account,
        pair.id,
        deposit,
      );
      for (const value of [deposit.callback, account]) {
        const trigger = dialog.getByRole("button", { name: short(value) });
        await trigger.hover();
        const tooltip = page
          .getByRole("tooltip")
          .getByText(value, { exact: true });
        await expect.element(tooltip, { timeout: 2000 }).toBeVisible();
        const bounds = tooltip.element().getBoundingClientRect();
        expect(bounds.left).toBeGreaterThanOrEqual(0);
        expect(bounds.right).toBeLessThanOrEqual(width);
      }
      await dialog.getByText("Blue deposit").hover();
      await expect.element(page.getByRole("tooltip")).not.toBeInTheDocument();
      const close = dialog.getByRole("button", { name: "Close review" });
      (close.element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{Tab}");
      const tip = page.getByRole("tooltip");
      await expect.element(tip).toBeVisible();
      expect(tip.element().textContent).toBe(deposit.callback);
      const trigger = dialog.getByRole("button", {
        name: short(deposit.callback),
      });
      expect(trigger.element().getAttribute("aria-describedby")).toBe(
        tip.element().id,
      );
      await userEvent.keyboard("{Escape}");
      await expect.element(tip).not.toBeInTheDocument();
      const height = dialog.element().clientHeight;
      preview.resolve({
        assets: 1_000_233n,
        shares: 885_228_793_697n,
        callback: deposit.callback,
      });
      await expect.element(confirm).toBeEnabled();
      expect(dialog.element().textContent).toContain("1.000233 USDC");
      expect(skeletons()).toHaveLength(0);
      expect(dialog.element().scrollWidth).toBe(dialog.element().clientWidth);
      expect(dialog.element().clientHeight).toBe(height);
      await expect
        .element(dialog.getByText("885,228,793,697 raw units", { exact: true }))
        .toBeVisible();
      expect(withdrawBlueSupply).not.toHaveBeenCalled();
      await confirm.click();
      await expect
        .poll(() => vi.mocked(withdrawBlueSupply).mock.lastCall)
        .toEqual([
          profile,
          expect.objectContaining({ account }),
          pair.id,
          deposit,
          expect.any(Function),
          885_228_793_697n,
        ]);
    } finally {
      root.unmount();
      host.remove();
      if (previousTheme === undefined)
        delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = previousTheme;
    }
  },
);

it("stops loading and keeps withdrawal disabled on preview failure", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.mocked(previewBlueSupplyWithdrawal).mockRejectedValueOnce(
    new Error("Blue funding unavailable."),
  );
  try {
    root.render(<TerminalProviders />);
    await page.getByRole("button", { name: "Withdraw", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Withdraw Blue funds" });
    await expect
      .element(dialog.getByRole("alert"))
      .toHaveTextContent("Blue funding unavailable.");
    expect(dialog.element().querySelector('[data-slot="skeleton"]')).toBeNull();
    await expect
      .element(dialog.getByRole("button", { name: "Withdraw", exact: true }))
      .toBeDisabled();
  } finally {
    root.unmount();
    host.remove();
  }
});

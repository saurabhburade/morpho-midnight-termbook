import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { defineChain, getAddress } from "viem";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createConfig, createConnector, http, WagmiProvider } from "wagmi";
import { getAccount } from "wagmi/actions";
import { mock } from "wagmi/connectors";
import { anvilAccountKey } from "./anvil-accounts";
import { WalletButton, WalletDialogs } from "./wallet-modal";
import "./style.css";

vi.mock("./wallet-config", () => ({
  anvilEnabled: true,
  walletModal: undefined,
}));

const first = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const second = "0x976EA74026E726554dB657fA54763abd0C3a0aa9";
const chain = defineChain({
  id: 31337,
  name: "Anvil",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:1"] } },
});

it("switches Anvil accounts from the wallet dialog and keeps wallet actions available", async () => {
  const connector = createConnector((config) => ({
    ...mock({ accounts: [first, second] })(config),
    id: "midnight-anvil",
    name: "Anvil Test Wallet",
    type: "anvil",
    getAccounts: async () => [first, second],
    onAccountsChanged: (accounts) =>
      config.emitter.emit("change", {
        accounts: accounts.map((address) => getAddress(address)),
      }),
  }));
  const config = createConfig({
    chains: [chain],
    connectors: [connector],
    storage: null,
    transports: { [chain.id]: http() },
  });
  const queryClient = new QueryClient();
  const container = document.createElement("div");
  const storageKey = anvilAccountKey(chain.id);
  const savedAccount = localStorage.getItem(storageKey);
  document.body.append(container);
  const root = createRoot(container);

  try {
    root.render(
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={queryClient}>
          <WalletDialogs local>
            <WalletButton />
          </WalletDialogs>
        </QueryClientProvider>
      </WagmiProvider>,
    );

    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: "Anvil Test Wallet" }).click();
    await page.getByRole("button", { name: "0xf39F…2266" }).click();
    const dialog = page.getByRole("dialog", { name: "Wallet" });
    await expect.element(dialog.getByText(first)).toBeVisible();
    await dialog.getByRole("button", { name: second }).click();

    await expect.element(dialog).not.toBeInTheDocument();
    expect(getAccount(config).address).toBe(second);
    expect(localStorage.getItem(storageKey)).toBe(second);

    await page.getByRole("button", { name: "0x976E…0aa9" }).click();
    await expect.element(dialog.getByText(second)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Copy address" }))
      .toBeEnabled();
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expect
      .element(page.getByRole("button", { name: "Connect wallet" }))
      .toBeEnabled();
  } finally {
    root.unmount();
    container.remove();
    queryClient.clear();
    if (savedAccount === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, savedAccount);
  }
});

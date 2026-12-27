import { anvilAccountKey, preferredAnvilAccounts } from "./anvil-accounts";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { type AppKitOptions, createAppKit } from "@reown/appkit/react";
import {
  type Address,
  type EIP1193Provider,
  defineChain,
  getAddress,
} from "viem";
import { base } from "viem/chains";
import { createConfig, createConnector, createStorage, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { request } from "./market";
import { networkIcons } from "./network-icons";
import {
  READ_MULTICALL,
  RPC_BATCH,
  RPC_READ_METHODS,
} from "../../../packages/sdk/src/rpc-batch.ts";

export const combinedFork = process.env.NEXT_PUBLIC_ETHEREUM_FORK === "1";
export const anvilEnabled =
  combinedFork ||
  (process.env.NODE_ENV === "development" &&
    process.env.NEXT_PUBLIC_ANVIL_WALLET === "1");
export const localChain = defineChain({
  id: 31337,
  name: "Ethereum Anvil",
  nativeCurrency: { name: "Test Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8545"] } },
  testnet: true,
});
export const localBase = defineChain({
  ...localChain,
  id: 31338,
  name: "Base Anvil",
});

export type WalletSession = {
  account: Address;
  provider: Pick<EIP1193Provider, "request">;
};
const forkChain =
  process.env.NEXT_PUBLIC_FORK_NETWORK === "base" ? localBase : localChain;
const sessionKey = "midnight-anvil-connected";

function anvilWallet() {
  return createConnector((config) => {
    let sequence = 0;
    const reads = http("/api/dev/rpc", { batch: RPC_BATCH })({
      chain: forkChain,
    });
    const rpc: Pick<EIP1193Provider, "request"> = {
      request: (async (args: {
        method: string;
        params?: readonly unknown[];
      }) => {
        if (RPC_READ_METHODS.has(args.method)) return reads.request(args);
        const result = await request<{
          result?: unknown;
          error?: { message: string; code?: number; data?: unknown };
        }>("/dev/rpc", {
          body: { ...args, id: ++sequence, jsonrpc: "2.0" },
        });
        if (result.error)
          throw Object.assign(new Error(result.error.message), result.error);
        return result.result;
      }) as EIP1193Provider["request"],
    };
    const accounts = async () =>
      preferredAnvilAccounts(
        await rpc.request({ method: "eth_accounts" }),
        localStorage.getItem(anvilAccountKey(forkChain.id)),
      );
    return {
      id: "midnight-anvil",
      name: "Anvil Test Wallet",
      type: "anvil",
      async connect<withCapabilities extends boolean = false>(options?: {
        chainId?: number;
        isReconnecting?: boolean;
        withCapabilities?: withCapabilities | boolean;
      }) {
        if (options?.chainId !== undefined && options.chainId !== forkChain.id)
          throw new Error("The test wallet connects to the active Anvil fork.");
        const addresses = await accounts();
        if (!addresses.length)
          throw new Error("The local test wallet is unavailable.");
        localStorage.setItem(sessionKey, "1");
        const returned = options?.withCapabilities
          ? addresses.map((address) => ({ address, capabilities: {} }))
          : addresses;
        return {
          accounts: returned as unknown as withCapabilities extends true
            ? readonly {
                address: Address;
                capabilities: Record<string, unknown>;
              }[]
            : readonly Address[],
          chainId: forkChain.id,
        };
      },
      async disconnect() {
        localStorage.removeItem(sessionKey);
      },
      getAccounts: accounts,
      async getChainId() {
        return forkChain.id;
      },
      async getProvider() {
        return rpc;
      },
      async isAuthorized() {
        if (localStorage.getItem(sessionKey) !== "1") return false;
        return (await accounts().catch(() => [])).length > 0;
      },
      async switchChain({ chainId }) {
        if (chainId !== forkChain.id)
          throw new Error("The test wallet uses the active Anvil fork.");
        config.emitter.emit("change", { chainId });
        return forkChain;
      },
      onAccountsChanged(next) {
        if (next.length)
          config.emitter.emit("change", {
            accounts: next.map((address) => getAddress(address)),
          });
        else config.emitter.emit("disconnect");
      },
      onChainChanged(next) {
        config.emitter.emit("change", { chainId: Number(next) });
      },
      onDisconnect() {
        config.emitter.emit("disconnect");
      },
    };
  });
}

const projectId =
  process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim() ?? "";
const publicChains = [base] as const;
const publicTransports = {
  [base.id]: http(undefined, { batch: RPC_BATCH }),
};
const adapter =
  (!anvilEnabled || combinedFork) && /^[0-9a-f]{32}$/i.test(projectId)
    ? new WagmiAdapter({
        projectId,
        networks: [...publicChains],
        transports: publicTransports,
        batch: { multicall: READ_MULTICALL },
        ssr: true,
      })
    : undefined;

const appKitOptions: AppKitOptions | undefined = adapter
  ? {
      adapters: [adapter],
      projectId,
      // Use the full wallet picker with connection-only project settings.
      basic: true,
      networks: [...publicChains],
      defaultNetwork: base,
      chainImages: {
        [base.id]: networkIcons.base,
      },
      metadata: {
        name: "Midnight",
        description: "Fixed-rate lending on Morpho Midnight",
        url: window.location.origin,
        icons: [
          new URL("/brand/morpho-symbol-light.svg", window.location.origin)
            .href,
        ],
      },
      allWallets: "SHOW",
      coinbasePreference: "eoaOnly",
      themeMode:
        document.documentElement.dataset.theme === "dark" ? "dark" : "light",
      features: {
        analytics: false,
        email: false,
        socials: false,
        swaps: false,
        onramp: false,
        receive: false,
        send: false,
        pay: false,
        connectMethodsOrder: ["wallet"],
      },
      universalProviderConfigOverride: {
        methods: {
          eip155: [
            "eth_accounts",
            "eth_requestAccounts",
            "eth_sendTransaction",
            "eth_signTypedData_v4",
            "wallet_switchEthereumChain",
          ],
        },
      },
    }
  : undefined;

export const walletModal = appKitOptions
  ? createAppKit(appKitOptions)
  : undefined;

if (walletModal) {
  // AppKit relays wallet icon errors across its shadow roots as onLoadError.
  const walletFallback = "/brand/wallet-fallback.svg";
  const walletIconContainers =
    "wui-wallet-switch, wui-active-profile-wallet-item, wui-inactive-profile-wallet-item";
  document.addEventListener("onLoadError", (event) => {
    const path = event.composedPath();
    const imageHost = path[0];
    if (
      !(imageHost instanceof HTMLElement) ||
      imageHost.localName !== "wui-image" ||
      !path.some(
        (element) =>
          element instanceof HTMLElement &&
          element.matches(walletIconContainers),
      )
    ) {
      return;
    }

    const image = imageHost.shadowRoot?.querySelector("img");
    if (image && image.getAttribute("src") !== walletFallback) {
      image.src = walletFallback;
    }
  });
}

export const forkWagmiConfig = anvilEnabled
  ? createConfig({
      chains: [forkChain, ...publicChains],
      connectors: combinedFork ? [anvilWallet()] : [anvilWallet(), injected()],
      multiInjectedProviderDiscovery: !combinedFork,
      ...(combinedFork
        ? { storage: createStorage({ key: "midnight-anvil" }) }
        : {}),
      batch: { multicall: READ_MULTICALL },
      ssr: true,
      transports: {
        ...publicTransports,
        [localChain.id]: http(
          forkChain === localChain ? "/api/dev/rpc" : undefined,
          { batch: RPC_BATCH },
        ),
        [localBase.id]: http(
          forkChain === localBase ? "/api/dev/rpc" : undefined,
          { batch: RPC_BATCH },
        ),
      },
    })
  : undefined;

export const wagmiConfig =
  adapter?.wagmiConfig ??
  (combinedFork ? undefined : forkWagmiConfig) ??
  createConfig({
    chains: publicChains,
    connectors: [injected()],
    batch: { multicall: READ_MULTICALL },
    ssr: true,
    transports: publicTransports,
  });

export function isCombinedForkRoute(chainId: string | null) {
  return combinedFork && (chainId === String(localChain.id) || chainId === "1");
}

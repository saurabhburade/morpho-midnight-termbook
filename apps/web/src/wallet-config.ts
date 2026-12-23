import { anvilAccountKey, preferredAnvilAccounts } from "./anvil-accounts";
import { connectorsForWallets, type Wallet } from "@rainbow-me/rainbowkit";
import { injectedWallet } from "@rainbow-me/rainbowkit/wallets";
import {
  type Address,
  type EIP1193Provider,
  defineChain,
  getAddress,
} from "viem";
import { base, mainnet } from "viem/chains";
import { createConfig, createConnector, http } from "wagmi";
import { request } from "./market";
import {
  READ_MULTICALL,
  RPC_BATCH,
  RPC_READ_METHODS,
} from "../../../packages/sdk/src/rpc-batch.ts";

export const anvilEnabled =
  import.meta.env.DEV && import.meta.env.VITE_ANVIL_WALLET === "1";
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
  import.meta.env.VITE_FORK_NETWORK === "base" ? localBase : localChain;
const sessionKey = "midnight-anvil-connected";
const anvilIcon = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="#242424"/><path fill="#fff" d="M7 17h34v4l-9 2-4 5v3h7v4H15v-4h7v-3l-6-4-9-3z"/></svg>')}`;

export function anvilWallet(): Wallet {
  return {
    id: "midnight-anvil",
    name: "Anvil Test Wallet",
    iconUrl: anvilIcon,
    iconBackground: "#242424",
    installed: true,
    createConnector: (details) =>
      createConnector((config) => {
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
              throw Object.assign(
                new Error(result.error.message),
                result.error,
              );
            return result.result;
          }) as EIP1193Provider["request"],
        };
        const accounts = async () =>
          preferredAnvilAccounts(
            await rpc.request({ method: "eth_accounts" }),
            localStorage.getItem(anvilAccountKey(forkChain.id)),
          );
        return {
          ...details,
          id: "midnight-anvil",
          name: "Anvil Test Wallet",
          type: "anvil",
          async connect<withCapabilities extends boolean = false>(options?: {
            chainId?: number;
            isReconnecting?: boolean;
            withCapabilities?: withCapabilities | boolean;
          }) {
            if (
              options?.chainId !== undefined &&
              options.chainId !== forkChain.id
            )
              throw new Error(
                "The test wallet connects to the active Anvil fork.",
              );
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
      }),
  };
}

const connectors = connectorsForWallets(
  [
    ...(anvilEnabled
      ? [{ groupName: "Local development", wallets: [anvilWallet] }]
      : []),
    { groupName: "Browser wallets", wallets: [injectedWallet] },
  ],
  { appName: "Midnight", projectId: "" },
);

export const wagmiConfig = createConfig({
  chains: [localChain, localBase, mainnet, base],
  connectors,
  batch: { multicall: READ_MULTICALL },
  ssr: true,
  transports: {
    [localChain.id]: http(
      anvilEnabled && forkChain === localChain ? "/api/dev/rpc" : undefined,
      { batch: RPC_BATCH },
    ),
    [localBase.id]: http(
      anvilEnabled && forkChain === localBase ? "/api/dev/rpc" : undefined,
      { batch: RPC_BATCH },
    ),
    [mainnet.id]: http(undefined, { batch: RPC_BATCH }),
    [base.id]: http(undefined, { batch: RPC_BATCH }),
  },
});

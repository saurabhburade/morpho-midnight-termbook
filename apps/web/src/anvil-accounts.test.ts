import { expect, test, vi } from "vitest";
import { createConfig, createConnector, http } from "wagmi";
import { connect, getAccount, getWalletClient } from "wagmi/actions";
import { mock } from "wagmi/connectors";
import { defineChain, type Address } from "viem";
import {
  anvilAccountKey,
  preferredAnvilAccounts,
  switchAnvilAccount,
} from "./anvil-accounts";

const first: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const second: Address = "0x976EA74026E726554dB657fA54763abd0C3a0aa9";
const local = defineChain({
  id: 31337,
  name: "Local",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:1"] } },
});

test("switch updates Wagmi's active account and signing client, and survives reconnect ordering", async () => {
  let saved: string | null = null;
  const storage = {
    setItem: vi.fn((_key: string, value: string) => {
      saved = value;
    }),
  };
  const connectorFactory = createConnector((config) => ({
    ...mock({ accounts: [first, second] })(config),
    id: "midnight-anvil",
    type: "anvil",
    getAccounts: async () => preferredAnvilAccounts([first, second], saved),
    onAccountsChanged: (accounts) =>
      config.emitter.emit("change", {
        accounts: accounts.map((a) => a as Address),
      }),
  }));
  const config = createConfig({
    chains: [local],
    connectors: [connectorFactory],
    transports: { [local.id]: http() },
  });
  const connector = config.connectors[0];
  if (!connector) throw new Error("Missing test connector");
  await connect(config, { connector });
  expect(getAccount(config).address).toBe(first);
  await switchAnvilAccount(connector, second, storage);
  expect(getAccount(config).address).toBe(second);
  expect((await getWalletClient(config)).account.address).toBe(second);
  expect(storage.setItem).toHaveBeenCalledWith(anvilAccountKey(31337), second);
  expect(await connector.getAccounts()).toEqual([second, first]);
});

test("rejects other connectors, real chains and locked accounts without emitting account changes", async () => {
  const change = vi.fn();
  const storage = { setItem: vi.fn() };
  const connector = {
    id: "midnight-anvil",
    type: "anvil",
    getChainId: async () => 31337,
    getAccounts: async () => [first],
    onAccountsChanged: change,
  };
  await expect(
    switchAnvilAccount({ ...connector, id: "injected" }, first, storage),
  ).rejects.toThrow("local Anvil");
  await expect(
    switchAnvilAccount(
      { ...connector, getChainId: async () => 1 },
      first,
      storage,
    ),
  ).rejects.toThrow("local Anvil");
  await expect(switchAnvilAccount(connector, second, storage)).rejects.toThrow(
    "not unlocked",
  );
  expect(change).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
});

test("missing or unavailable persisted selection falls back to current unlocked accounts", () => {
  expect(preferredAnvilAccounts([first, second], "invalid")).toEqual([
    first,
    second,
  ]);
  expect(preferredAnvilAccounts([first, second], second.toLowerCase())).toEqual(
    [second, first],
  );
  expect(preferredAnvilAccounts([], second)).toEqual([]);
});

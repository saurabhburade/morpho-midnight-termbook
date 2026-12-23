import { getAddress, type Address } from "viem";

export const anvilAccountKey = (chainId: number) =>
  `midnight-anvil-account:${chainId}`;
export function preferredAnvilAccounts(
  accounts: readonly Address[],
  preferred: string | null,
) {
  const normalized = accounts.map((address) => getAddress(address));
  const selected = normalized.find(
    (address) => address.toLowerCase() === preferred?.toLowerCase(),
  );
  return selected
    ? [selected, ...normalized.filter((address) => address !== selected)]
    : normalized;
}

type TestConnector = {
  id: string;
  type: string;
  getChainId: () => Promise<number>;
  getAccounts: () => Promise<readonly Address[]>;
  onAccountsChanged: (accounts: string[]) => void;
};

/** Select only an already-unlocked account, then notify Wagmi's connection state. */
export async function switchAnvilAccount(
  connector: TestConnector,
  address: Address,
  storage: Pick<Storage, "setItem">,
) {
  const chainId = await connector.getChainId();
  if (
    connector.id !== "midnight-anvil" ||
    connector.type !== "anvil" ||
    ![31337, 31338].includes(chainId)
  )
    throw new Error(
      "Account switching is only available for the local Anvil test wallet.",
    );
  const accounts = await connector.getAccounts();
  if (
    !accounts.some((account) => account.toLowerCase() === address.toLowerCase())
  )
    throw new Error("This account is not unlocked on the local fork.");
  const ordered = preferredAnvilAccounts(accounts, address);
  storage.setItem(anvilAccountKey(chainId), getAddress(address));
  connector.onAccountsChanged(ordered);
}

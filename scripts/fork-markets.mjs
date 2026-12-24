import { getAddress, erc20Abi, encodeFunctionData, toHex } from "viem";
import { fixedHex } from "../packages/sdk/src/index.ts";

// All books were verified at startup against one product on this fork.
export function forkResolver({ books, pin }) {
  return async function resolve(payload) {
    if (payload.chainId !== pin.chainId)
      throw new Error("Market is on a different fork.");
    const trade = fixedHex(payload.tradingMarketId, 32);
    for (const [id, { deployment }] of books)
      if (deployment.tradingMarketId === trade) return { id };
    throw new Error(
      "No verified Midnight mapping for that Blue market on this fork.",
    );
  };
}

// Only touch a test wallet's own balance slot, verified first by an eth_call
// override. Never debit protocol pools or other holders on the fork.
export async function fundToken(client, test, address, account, amount) {
  const call = {
    address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
  };
  const before = await client.readContract(call);
  if (before >= amount) return;
  const { accessList } = await client.createAccessList({
    account,
    to: address,
    data: encodeFunctionData(call),
  });
  const keys =
    accessList.find((entry) => getAddress(entry.address) === address)
      ?.storageKeys ?? [];
  const { accessList: other } = await client.createAccessList({
    account,
    to: address,
    data: encodeFunctionData({ ...call, args: [address] }),
  });
  const shared = new Set(
    other.find((entry) => getAddress(entry.address) === address)?.storageKeys,
  );
  const value = toHex(amount, { size: 32 });
  for (const slot of keys) {
    if (shared.has(slot)) continue;
    const current = await client.getStorageAt({ address, slot });
    if (BigInt(current ?? 0) !== before) continue;
    const balance = await client
      .readContract({
        ...call,
        stateOverride: [{ address, stateDiff: [{ slot, value }] }],
      })
      .catch(() => null);
    if (balance !== amount) continue;
    await test.setStorageAt({ address, index: slot, value });
    if ((await client.readContract(call)) === amount) return;
    await test.setStorageAt({ address, index: slot, value: current });
    break;
  }
  throw new Error("This token does not support direct Anvil balance funding.");
}

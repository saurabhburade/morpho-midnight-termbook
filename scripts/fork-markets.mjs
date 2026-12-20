import { join } from "node:path";
import {
  getAddress,
  zeroAddress,
  erc20Abi,
  encodeFunctionData,
  toHex,
} from "viem";
import {
  midnightAbi,
  marketId,
  productAbi,
  readDeployment,
} from "../packages/sdk/src/index.ts";
import { Book } from "../apps/orderbook/src/book.ts";
import { QuoteStore } from "../apps/orderbook/src/store.ts";

// The public catalog supplies candidates only. The pinned fork must already
// contain the template, including the requested loan and collateral addresses.
export async function findTemplate(client, pin, loan, collateral) {
  if (loan === collateral)
    throw new Error("Choose distinct loan and collateral tokens.");
  const url = new URL("https://api.morpho.org/v0/midnight/markets");
  url.search = new URLSearchParams({
    chain_ids: String(pin.chainId),
    loan_assets: loan,
    collateral_assets: collateral,
    active_only: "true",
    listed: "true",
    sort_by: "total_units",
    sort_direction: "desc",
    limit: "100",
  });
  const signal = AbortSignal.timeout(20000);
  for (;;) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("Midnight catalog unavailable.");
    const page = await response.json();
    for (const row of page.data) {
      if (
        !row.listed ||
        row.chain_id !== pin.chainId ||
        getAddress(row.loan_token) !== loan ||
        !row.collaterals.some((c) => getAddress(c.token) === collateral)
      )
        continue;
      const market = await client
        .readContract({
          address: pin.core,
          abi: midnightAbi,
          functionName: "toMarket",
          args: [row.market_id],
        })
        .catch(() => null);
      if (
        market &&
        market.chainId === BigInt(pin.chainId) &&
        market.midnight === getAddress(pin.core) &&
        marketId(market) === row.market_id &&
        market.loanToken === loan &&
        market.enterGate === zeroAddress &&
        market.collateralParams.some((c) => c.token === collateral)
      )
        return row.market_id;
    }
    if (!page.cursor) break;
    url.searchParams.set("cursor", page.cursor);
  }
  throw new Error("No compatible listed Midnight template on this fork.");
}

export function forkResolver({
  books,
  client,
  pin,
  network,
  chainId,
  deployer,
  confirm,
  bytecode,
  dir,
  targets,
  products,
}) {
  // Serialize deployments from the same Anvil account to avoid nonce races.
  let queue = Promise.resolve();
  return function resolve(payload) {
    const job = queue.then(async () => {
      if (payload.chainId !== pin.chainId)
        throw new Error("Market is on a different fork.");
      const loan = getAddress(payload.loanToken);
      const collateral = getAddress(payload.collateralToken);
      for (const [id, { deployment: d }] of books)
        if (d.market.loanToken === loan && d.wrapped === collateral)
          return { id };
      const template = await findTemplate(client, pin, loan, collateral);
      const receipt = await confirm(
        await deployer.deployContract({
          chain: null,
          abi: productAbi,
          bytecode,
          args: [pin.core, template, collateral, pin.tenors, pin.blueFactory],
        }),
      );
      const product = getAddress(receipt.contractAddress);
      const deployment = await readDeployment(client, {
        network,
        chainId,
        product,
        template,
        wrappedCollateral: collateral,
      });
      const id = `anvil-${network}-${product.toLowerCase()}`;
      books.set(
        id,
        new Book(
          client,
          deployment,
          new QuoteStore(join(dir, id)),
          receipt.blockNumber,
        ),
      );
      products.add(product);
      for (const token of [loan, collateral, product])
        targets.add(token.toLowerCase());
      return { id };
    });
    queue = job.catch(() => {});
    return job;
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
